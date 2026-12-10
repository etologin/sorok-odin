const utf8 = new TextEncoder();
const curve = {name:"ECDH", namedCurve:"P-256"};
const subject = "https://etologin.github.io/sorok-odin/";

function from64(s) {
  return Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
}
function to64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function join(...fields) {
  const joined = new Uint8Array(fields.reduce((size, field) => size + field.byteLength, 0));
  let offset = 0;
  for (const field of fields) {
    joined.set(new Uint8Array(field), offset);
    offset += field.byteLength;
  }
  return joined;
}

function knownPushEndpoint(input) {
  if (typeof input !== "string" || input.length > 2048) return false;
  let url;
  try {url = new URL(input);} catch {return false;}
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || url.pathname === "/") return false;
  const host = url.hostname;
  return host === "fcm.googleapis.com" && /^\/(fcm\/send|wp)\//.test(url.pathname) ||
    host === "updates.push.services.mozilla.com" || host === "web.push.apple.com" ||
    host.endsWith(".notify.windows.com");
}

const reply = (message, status) => Response.json({error:message}, {status});
export function pushConfiguration(env) {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return reply("Уведомления пока не настроены на сервере.", 503);
  return {publicKey:env.VAPID_PUBLIC_KEY};
}

export async function registerTablePush(env, room, memberKey, body, roomTtl) {
  const db = env.DB;
  if (body.enabled === false) {
    if (!knownPushEndpoint(body.endpoint)) return reply("Проверь адрес подписки.", 400);
    await db.prepare("DELETE FROM table_push_subscriptions WHERE room=? AND member_key=? AND endpoint=?")
      .bind(room,memberKey,body.endpoint).run();
    return {ok:true};
  }
  const configuration = pushConfiguration(env);
  if (configuration instanceof Response) return configuration;
  const sub = body.subscription, endpoint = sub?.endpoint, keys = sub?.keys;
  if (body.enabled !== true || !knownPushEndpoint(endpoint) || typeof keys?.auth !== "string" ||
      !/^[A-Za-z0-9_-]{22}$/.test(keys.auth) || typeof keys?.p256dh !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(keys.p256dh)) {
    return reply("Браузер передал неподдерживаемую подписку.", 400);
  }
  try {await crypto.subtle.importKey("raw", from64(keys.p256dh), curve, false, []);}
  catch {return reply("Проверь ключ подписки.", 400);}
  const member = '$.members."' + memberKey + '"';
  // Check the live membership and move this installation to its selected room in one write.
  const result = await db.prepare(`INSERT INTO table_push_subscriptions (endpoint,room,owner_key,member_key,p256dh,auth,native)
    SELECT ?, room, json_extract(state,'$.owner'), ?, ?, ?, ? FROM server_rooms
    WHERE room=? AND updated_at>? AND json_type(state,?)='object' AND coalesce(json_extract(state,?),0)=0
      AND (SELECT count(*) FROM table_push_subscriptions WHERE room=? AND endpoint<>?)<32
      AND (SELECT count(*) FROM table_push_subscriptions WHERE room=? AND member_key=? AND endpoint<>?)<4
    ON CONFLICT(endpoint) DO UPDATE SET room=excluded.room, owner_key=excluded.owner_key,
      member_key=excluded.member_key, native=excluded.native
    WHERE auth=excluded.auth AND p256dh=excluded.p256dh`)
    .bind(endpoint,memberKey,keys.p256dh,keys.auth,Number(body.native === true),room,Date.now()-roomTtl,member,member+".left",
      room,endpoint,room,memberKey,endpoint).run();
  if (result.meta.changes) return {ok:true};
  const eligible = await db.prepare(`SELECT 1 AS seated_or_watching FROM server_rooms WHERE room=? AND updated_at>?
    AND json_type(state,?)='object' AND coalesce(json_extract(state,?),0)=0`)
    .bind(room,Date.now()-roomTtl,member,member+".left").first();
  return eligible ? reply("Подписка не сохранена. Проверь подписки устройств за этим столом.",409)
    : reply("Сначала войди за стол.",403);
}

async function hkdf(secret, salt, info, length) {
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info}, base, length * 8));
}
// RFC 8291 key derivation and a single RFC 8188 final aes128gcm record.
async function encryptedRecord(sub, payload) {
  const userBytes = from64(sub.p256dh), userKey = await crypto.subtle.importKey("raw", userBytes, curve, false, []);
  const local = await crypto.subtle.generateKey(curve, true, ["deriveBits"]);
  const serverBytes = await crypto.subtle.exportKey("raw", local.publicKey);
  const shared = await crypto.subtle.deriveBits({name:"ECDH",public:userKey}, local.privateKey, 256);
  const ikm = await hkdf(shared, from64(sub.auth), join(utf8.encode("WebPush: info\0"),userBytes,serverBytes), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await hkdf(ikm,salt,utf8.encode("Content-Encoding: aes128gcm\0"),16);
  const nonce = await hkdf(ikm,salt,utf8.encode("Content-Encoding: nonce\0"),12);
  const aes = await crypto.subtle.importKey("raw",key,"AES-GCM",false,["encrypt"]);
  const encrypted = await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce},aes,join(utf8.encode(JSON.stringify(payload)),Uint8Array.of(2)));
  return join(salt, Uint8Array.of(0,0,16,0,65), serverBytes, encrypted);
}

async function vapidAuthorization(env, aud) {
  const point = from64(env.VAPID_PUBLIC_KEY);
  const key = await crypto.subtle.importKey("jwk", {kty:"EC", crv:"P-256", d:env.VAPID_PRIVATE_KEY,
    x:to64(point.slice(1,33)), y:to64(point.slice(33,65))}, {name:"ECDSA",namedCurve:"P-256"}, false, ["sign"]);
  const jwt = to64(utf8.encode('{"typ":"JWT","alg":"ES256"}')) + "." +
    to64(utf8.encode(JSON.stringify({aud,exp:Math.floor(Date.now()/1000)+3600,sub:subject})));
  const signature = await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"}, key, utf8.encode(jwt));
  return "vapid t="+jwt+"."+to64(signature)+", k="+env.VAPID_PUBLIC_KEY;
}

export async function deliverTablePush(env, room, event, actor, state, fetchPush = fetch) {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return;
  if (!state) {
    const row = await env.DB.prepare("SELECT state FROM server_rooms WHERE room=?").bind(room).first();
    if (!row) return;
    state = JSON.parse(row.state);
  }
  if (event.match && state.match !== event.match) return;
  const {results} = await env.DB.prepare("SELECT * FROM table_push_subscriptions WHERE room=? AND owner_key=?")
    .bind(room,state.owner).all();
  const credentials = new Map();
  const payload = {room,kind:event.kind,id:event.id,at:event.at};
  let retries = 6;
  await Promise.all(results.map(async sub => {
    const member = state.members[sub.member_key];
    if (member?.left || sub.member_key === actor.key || (actor.account && member?.account === actor.account) ||
        (event.kind !== "started" && !state.seats.includes(sub.member_key))) return;
    // The Chrome service worker used by an APK cannot see its WebView. The WebView reports sleep on hide.
    if (sub.native && member && !member.sleep && Date.now()-member.seen < 40_000) return;
    if (!knownPushEndpoint(sub.endpoint)) return;
    const aud = new URL(sub.endpoint).origin;
    if (!credentials.has(aud)) credentials.set(aud,vapidAuthorization(env,aud));
    let stage = "encryption";
    try {
      const body = await encryptedRecord(sub, payload);
      stage = "signature";
      const authorization = await credentials.get(aud);
      const headers = {Authorization:authorization, TTL:"180", Urgency:"high", "Content-Encoding":"aes128gcm",
        "Content-Type":"application/octet-stream", Topic:room+"-"+event.kind};
      stage = "transport";
      // On this Worker's compatibility date, manual is the mode that prevents redirect hops.
      const send = () => fetchPush(sub.endpoint, {method:"POST",headers,body,redirect:"manual",signal:AbortSignal.timeout(8000)});
      let response = await send();
      if (retries > 0 && [429,502,503,504].includes(response.status)) {
        const delay = Number(response.headers.get("Retry-After") ?? 1);
        if (delay >= 0 && delay <= 3) {
          retries--;
          await new Promise(resolve => setTimeout(resolve,delay*1000));
          response = await send();
        }
      }
      if (response.status === 404 || response.status === 410) {
        stage = "subscription cleanup";
        await env.DB.prepare("DELETE FROM table_push_subscriptions WHERE endpoint=? AND auth=? AND member_key=? AND room=?")
          .bind(sub.endpoint,sub.auth,sub.member_key,room).run();
      } else if (!response.ok) console.warn("Table push service returned",response.status);
    } catch {console.warn("Table push delivery failed during",stage);}
  }));
}
