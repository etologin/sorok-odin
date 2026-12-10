"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const {readFileSync} = require("node:fs");
const {DatabaseSync} = require("node:sqlite");
const {createECDH, createHash, createPublicKey, verify, randomBytes, hkdfSync, createDecipheriv} = require("node:crypto");
const room = "112233";

function setup(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(require.resolve("../accounts/schema.sql"),"utf8"));
  t.after(() => sqlite.close());
  const db = {prepare(sql) {
    const statement = sqlite.prepare(sql);
    function bind(...args) {
      return {first:() => statement.get(...args), run:() => ({meta:statement.run(...args)}),
        all:() => ({results:statement.all(...args)})};
    }
    return {...bind(),bind};
  }, batch(statements) {
    sqlite.exec("BEGIN");
    try {const values=statements.map(s=>s.run()); sqlite.exec("COMMIT"); return values;}
    catch (e) {sqlite.exec("ROLLBACK"); throw e;}
  }};
  const vapid = createECDH("prime256v1");
  vapid.generateKeys();
  return {db,sqlite,env:{DB:db,GAME_ORIGIN:"https://example.org",VAPID_PUBLIC_KEY:vapid.getPublicKey().toString("base64url"),
    VAPID_PRIVATE_KEY:Buffer.from(vapid.getPrivateKey("hex").padStart(64,"0"),"hex").toString("base64url"),ROOM_LIMIT:{limit:async()=>({success:true})}}};
}
function subscription(id) {
  const key=createECDH("prime256v1"), point=key.generateKeys(), auth=randomBytes(16);
  return {key, auth, value:{endpoint:"https://fcm.googleapis.com/fcm/send/"+id,
    keys:{p256dh:point.toString("base64url"),auth:auth.toString("base64url")}}};
}

test("only committed seat and resume transitions emit messages; invites are seated, atomic and limited per sender", async t => {
  const {serveRoom}=await import("../accounts/rooms.mjs");
  const {db,sqlite}=setup(t), sends=[];
  let now=Date.now(); t.mock.method(Date,"now",()=>now);
  const go = (kind,key,other={},account=null) => serveRoom(db,room,{kind,...other},key,account,()=>{},(_r,event)=>sends.push(event));
  await go("create","host",{startWithBots:true});
  await go("join","spectator",{watch:true});
  assert.equal((await go("notify-start","spectator")).status,403);
  await go("join","a");await go("join","b");
  await go("sleep","host");
  assert.equal(sends.length,0);
  await Promise.all([go("join","c"),go("join","c")]);
  await go("sync","c");
  assert.deepEqual(sends.map(s=>s.kind),["full"]);
  await go("pause-game","host",{paused:true});
  await go("pause-game","a",{paused:false});
  await go("pause-game","host",{paused:false});
  await go("pause-game","host",{paused:false});
  assert.deepEqual(sends.map(s=>s.kind),["full","resumed"]);
  sqlite.prepare("INSERT INTO accounts(id,login,login_key,salt,password_hash) VALUES ('user','Player','player','','')").run();
  await go("account","b",{},{id:"user"});
  const responses=await Promise.all([go("notify-start","b"),go("notify-start","b")]);
  const ok=responses.find(r=>r.announcement), denied=responses.find(r=>r.status===429);
  assert.equal(ok.announcement.kind,"started");
  assert.equal((await denied.json()).retryAt,now+60_000);
  const spectator=await go("sync","spectator");
  assert.equal(spectator.announcement.id,ok.announcement.id);
  await go("leave","b");await go("join","b2",{},{id:"user"});
  assert.equal((await go("notify-start","b2")).status,429);
  now+=60_000; await go("notify-start","b2");
  assert.equal(sends.filter(s=>s.kind==="started").length,2);
});

test("Web Push registration, encryption, authenticated delivery, opt-out and expired endpoints", async t => {
  const {serveRoom}=await import("../accounts/rooms.mjs");
  const {registerTablePush,deliverTablePush}=await import("../accounts/table-push.mjs");
  const {db,sqlite,env}=setup(t);
  const go=(kind,key,extra={})=>serveRoom(db,room,{kind,...extra},key,null);
  await go("create","host");await go("join","guest");await go("join","viewer",{watch:true});
  const host=subscription("host"), guest=subscription("guest"), watcher=subscription("viewer");
  const reg=(key,sub,extra={})=>registerTablePush(env,room,key,{enabled:true,subscription:sub.value,...extra},60_000);
  assert.equal((await reg("stranger",guest)).status,403);
  for (const url of ["https://127.0.0.1/", "http://fcm.googleapis.com/fcm/send/a", "https://fcm.googleapis.com.example.org/fcm/send/a",
      "https://fcm.googleapis.com:444/fcm/send/a", "https://user@web.push.apple.com/a"]) {
    assert.equal((await reg("host",host,{subscription:{...host.value,endpoint:url}})).status,400);
  }
  assert.equal((await reg("host",host,{subscription:{...host.value,keys:{...host.value.keys,p256dh:"A".repeat(87)}}})).status,400);
  for (const [key,sub] of [["host",host],["guest",guest],["viewer",watcher]]) assert.deepEqual(await reg(key,sub),{ok:true});
  let sent = [];
  const read=()=>JSON.parse(sqlite.prepare("SELECT state FROM server_rooms WHERE room=?").get(room).state);
  const event={room,kind:"full",id:crypto.randomUUID(),at:Date.now()};
  let delivered;
  await deliverTablePush(env,room,event,{key:"host"},read(),async(url,options)=>{
    sent.push(url);
    delivered={url,options};
    return new Response(null,{status:201});
  });
  assert.deepEqual(sent,[guest.value.endpoint]);
  {
    const {url,options}=delivered;
    const encoded=Buffer.from(options.body), record=encoded.subarray(86), salt=encoded.subarray(0,16), server=encoded.subarray(21,86);
    assert.equal(encoded.readUInt32BE(16),4096);assert.equal(encoded[20],65);
    const info=Buffer.concat([Buffer.from("WebPush: info\0"),guest.key.getPublicKey(),server]);
    const hk=(s,k,i,n)=>Buffer.from(hkdfSync("sha256",k,s,i,n));
    const shared=guest.key.computeSecret(server), ikm=hk(guest.auth,shared,info,32);
    const dec=createDecipheriv("aes-128-gcm",hk(salt,ikm,"Content-Encoding: aes128gcm\0",16),hk(salt,ikm,"Content-Encoding: nonce\0",12));
    dec.setAuthTag(record.subarray(-16));
    const plaintext=Buffer.concat([dec.update(record.subarray(0,-16)),dec.final()]);
    assert.equal(plaintext.at(-1),2);
    assert.deepEqual(JSON.parse(plaintext.subarray(0,-1).toString()),event);
    const parts=/^vapid t=([^,]+), k=(.+)$/.exec(options.headers.Authorization);
    const [head,claim,signature]=parts[1].split("."), publicKey=Buffer.from(parts[2],"base64url");
    const key=createPublicKey({format:"jwk",key:{kty:"EC",crv:"P-256",x:publicKey.subarray(1,33).toString("base64url"),y:publicKey.subarray(33).toString("base64url")}});
    assert(verify("sha256",Buffer.from(head+"."+claim),{key,dsaEncoding:"ieee-p1363"},Buffer.from(signature,"base64url")));
    assert.equal(JSON.parse(Buffer.from(claim,"base64url")).aud,new URL(url).origin);
    assert.equal(options.redirect,"manual");
  }
  await reg("guest",guest,{native:true});sent=[];
  await deliverTablePush(env,room,{...event,kind:"started"},{key:"host"},read(),async(url)=>{sent.push(url);return new Response(null,{status:410});});
  assert.deepEqual(sent,[watcher.value.endpoint]); // foreground WebView gets the in-game announcement.
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM table_push_subscriptions").get().n,2);
  await go("sleep","guest");sent=[];
  await deliverTablePush(env,room,{...event,kind:"resumed"},{key:"host"},read(),async(url)=>{sent.push(url);return new Response(null,{status:201});});
  assert.deepEqual(sent,[guest.value.endpoint]);
  await registerTablePush(env,room,"host",{enabled:false,endpoint:guest.value.endpoint},60_000);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM table_push_subscriptions").get().n,2);
  await go("leave","guest");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM table_push_subscriptions").get().n,1);
  await go("close","host");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM table_push_subscriptions").get().n,0);
});

test("ranked resume through the account API notifies the seats once after authorization and version check", async t => {
  const {default:worker}=await import("../accounts/worker.mjs"), {serveRoom}=await import("../accounts/rooms.mjs");
  const {registerTablePush}=await import("../accounts/table-push.mjs");
  const {db,sqlite,env}=setup(t), id=crypto.randomUUID(), sessions=[], roster=["a","b","c","d"];
  const game=require("../game.js").startDice();
  game.pause={seat:1,name:"B"};
  for (let i=0; i<4; i++) {
    sqlite.prepare("INSERT INTO accounts(id,login,login_key,salt,password_hash) VALUES (?,?,?,'','')").run(roster[i],roster[i],roster[i]);
    const token=randomBytes(32).toString("hex");sessions.push(token);
    sqlite.prepare("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES (?,?,?)")
      .run(createHash("sha256").update(token).digest("hex"),roster[i],Date.now()+100_000);
    await serveRoom(db,room,{kind:i?"join":"create"},"seat"+i,{id:roster[i]});
    if (i<2) await registerTablePush(env,room,"seat"+i,{subscription:subscription("ranked"+i).value,enabled:true},60_000);
  }
  sqlite.prepare("UPDATE server_rooms SET state=json_set(state,'$.match',?) WHERE room=?").run(id,room);
  sqlite.prepare("INSERT INTO ranked_matches(id,room,host_seat,roster,names,game) VALUES (?,?,0,?,?,?)")
    .run(id,room,JSON.stringify(roster),JSON.stringify(roster),JSON.stringify(game));
  const sent=[], jobs=[];
  t.mock.method(globalThis,"fetch",async url=>{sent.push(url);return new Response(null,{status:201});});
  const post=async (player,version)=>{
    const response=await worker.fetch(new Request("https://worker.invalid/matches/"+id,{method:"POST",
      headers:{Origin:env.GAME_ORIGIN,Authorization:"Bearer "+sessions[player],"Content-Type":"application/json"},
      body:JSON.stringify({version,type:"resume"})}),env,{waitUntil:job=>jobs.push(job)});
    assert.equal(response.status,200);
    await Promise.all(jobs);
  };
  await post(2,0); // neither the host nor the person who requested the break
  await post(0,99);assert.deepEqual(sent,[]);
  await post(0,0);await post(0,0);await post(1,1);
  assert.deepEqual(sent,["https://fcm.googleapis.com/fcm/send/ranked1"]);
});
