const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {webcrypto} = require("node:crypto");
const tick = () => new Promise(resolve => setImmediate(resolve));
const fixture = {endpoint:"https://fcm.googleapis.com/wp/mock",keys:{p256dh:"public-key",auth:"authentication-secret"}};
const publicKey = Buffer.alloc(65, 1).toString("base64url");
function runFile(file, ctx) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", file),"utf8"), ctx);
}
function storage() {
  const data = new Map();
  return {getItem:key => data.get(key) ?? null, setItem:(key,value) => data.set(key,value), removeItem:key => data.delete(key)};
}
function apkPage() {
  const sessionStorage = storage(), localStorage = storage(), navigations = [];
  const location = {href:"https://etologin.github.io/sorok-odin/",assign:url=>navigations.push(new URL(url))};
  const document = {querySelector:() => true}, window = {location, dispatchEvent(){return true;}};
  const ctx = {crypto:webcrypto,window,localStorage,sessionStorage,location,document,CustomEvent,navigator:{userAgent:"SorokOdinPush/1"}, URL,setTimeout,clearTimeout};
  runFile("android-notifications.js",ctx);
  sessionStorage.setItem("41-room-v2", JSON.stringify({room:"123456",identity:{token:"SECRET-ROOM-TOKEN"}}));
  return {apk:window.AndroidTablePush,navigations,ctx};
}
test("Android delegates only the VAPID public key and validates its one-use browser callback", async () => {
  const {apk,navigations,ctx} = apkPage(), enabled = apk.subscribe(publicKey);
  const launch = navigations[0], state = launch.searchParams.get("state");
  assert.equal(launch.protocol,"sorok-push:");
  assert.equal(launch.searchParams.get("key"),publicKey);
  assert(!launch.href.includes("123456") && !launch.href.includes("SECRET"));
  apk.complete("other-nonce",{subscription:fixture});
  assert.equal(apk.subscription(),null);
  apk.complete(state,{subscription:fixture});
  assert.deepEqual(JSON.parse(JSON.stringify(await enabled)),fixture);
  assert.equal(apk.readyRoom(),"123456");
  assert.equal(apk.subscription("rotated"),null);
  apk.acknowledge();
  assert.equal(apk.readyRoom(),undefined);
  assert(apk.openRoom("123456"));
  assert(!apk.openRoom("654321"));
  assert.equal(navigations.length,1);
  ctx.document.querySelector=()=>null;
  assert(apk.openRoom("654321"));
  assert.equal(navigations.at(-1).search,"?room=654321&notice=1");
  apk.forget();
  const cancelled=apk.subscribe(publicKey);
  apk.complete(navigations.at(-1).searchParams.get("state"),{});
  await assert.rejects(cancelled);
  assert.equal(apk.subscription(),null);
});
test("Android setup requests browser permission on tap and returns an explicit package intent", async () => {
  const {apk,navigations} = apkPage(), enabled = apk.subscribe(publicKey);
  const query = navigations[0].searchParams, controls = {}, seen = [];
  const reg = {active:{},pushManager:{getSubscription:async()=>null,subscribe:async options=>{
    seen.push(options);return {toJSON:()=>fixture};
  }}};
  const Notification = {permission:"default",requestPermission:async()=>{seen.push("permission");return "granted";}};
  runFile("android-push/setup.js",{window:{PushManager:{},Notification},navigator:{serviceWorker:{register:async()=>reg}},
    document:{querySelector:id=>controls[id]??=( {hidden:true})},location:{hash:"#"+query,pathname:"/sorok-odin/android-push/"},
    history:{replaceState(){}},Notification,URLSearchParams,atob,Uint8Array});
  await tick();
  assert.deepEqual(seen,[]);
  assert.equal(controls["#allow"].hidden,false);
  await controls["#allow"].onclick();
  assert.equal(seen[0],"permission");
  assert.equal(seen[1].userVisibleOnly,true);
  const result = controls["#back"].href;
  assert.match(result,/^intent:\/\/push-return#Intent;scheme=sorok41;package=io.github.etologin.sorokodin;/);
  const extras = Object.fromEntries([...result.matchAll(/;S\.(\w+)=([^;]+)/g)].map(m=>[m[1],decodeURIComponent(m[2])]));
  assert.equal(extras.state,query.get("state"));
  apk.complete(extras.state,{subscription:JSON.parse(extras.subscription)});
  assert.equal((await enabled).endpoint,fixture.endpoint);
});
test("recreated WebView resumes an explicitly requested subscription for the original table", async () => {
  const {apk,navigations,ctx}=apkPage();
  let timeout;
  const timerStore=ctx.localStorage;
  const setupWindow={...ctx,window:{...ctx.window},setTimeout:fn=>{timeout=fn;return 1;},clearTimeout(){}};
  runFile("android-notifications.js",setupWindow);
  const oldPage=setupWindow.window.AndroidTablePush, enable=oldPage.subscribe(publicKey);
  const nonce=navigations[0].searchParams.get("state");
  const restoredWindow={...ctx,localStorage:timerStore,window:{...ctx.window}};
  runFile("android-notifications.js",restoredWindow);
  const restored=restoredWindow.window.AndroidTablePush;
  restored.complete(nonce,{subscription:fixture});
  assert.equal(restored.readyRoom(),"123456");
  assert.equal(restored.subscription(publicKey).endpoint,fixture.endpoint);
  assert.equal(apk.subscription("different-key"),null);
  // The timeout cannot remove a fresh result delivered into another WebView.
  timeout();
  assert.equal(restored.readyRoom(),"123456");
  oldPage.forget();
  await assert.rejects(enable);
});
test("Android worker delivers each kind and routes fresh notifications to the right room", async () => {
  const scope = "https://etologin.github.io/sorok-odin/android-push/", handlers = {}, shown = [], urls = [];
  const registration = {scope,showNotification:async(title,options)=>shown.push({title,options})};
  const self = {registration,clients:{openWindow:async url=>urls.push(url)},addEventListener:(kind,fn)=>{handlers[kind]=fn;}};
  runFile("android-push/notification-worker.js",{self,URL});
  function push(kind, at) {
    let work;
    handlers.push({data:{json:()=>({kind,room:"101010",at,id:kind})},waitUntil:promise=>work=promise});
    return work;
  }
  await push("started",Date.now()-400000);
  await push("bad",Date.now());
  assert.equal(shown.length,0);
  for (const kind of ["full","resumed","started"]) await push(kind,Date.now());
  assert.equal(shown.length,3);
  assert.equal(shown[2].options.body,"Игра началась. Возвращайся за стол.");
  let work;
  handlers.notificationclick({notification:{close(){},data:shown[2].options.data},waitUntil:promise=>work=promise});
  await work;
  assert.equal(urls[0],scope+"#room=101010");
});
