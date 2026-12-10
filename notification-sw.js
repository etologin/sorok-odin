"use strict";

const root = new URL(self.registration.scope);
const storageKey = new URL(".push-binding", root).href;
const cacheName = "41-push-binding-v1";
const messages = {
  full:"Все четыре игрока сели за стол.",
  resumed:"Перекур закончился. Игра продолжается.",
  started:"Игра началась. Возвращайся за стол."
};
const validRoom = room => typeof room === "string" && /^\d{6}$/.test(room);
function gameClient(client) {
  const url = new URL(client.url);
  return url.origin === root.origin && (url.pathname === root.pathname || url.pathname === root.pathname + "index.html");
}
function roomOf(client) {
  const channel = new MessageChannel();
  return new Promise(resolve => {
    function answer(room) {clearTimeout(timer); channel.port1.close(); resolve(room);}
    const timer = setTimeout(() => answer(new URL(client.url).searchParams.get("room")), 450);
    channel.port1.onmessage = e => answer(e.data?.room);
    try {client.postMessage({type:"41-room"}, [channel.port2]);}
    catch {answer(null);}
  });
}
async function findRoom(room, visibleOnly) {
  const clients = (await self.clients.matchAll({type:"window", includeUncontrolled:true}))
    .filter(c => gameClient(c) && (!visibleOnly || c.visibilityState === "visible"));
  const rooms = await Promise.all(clients.map(roomOf));
  return clients[rooms.indexOf(room)];
}
async function savedBinding() {
  const response = await (await caches.open(cacheName)).match(storageKey);
  return response ? response.json() : null;
}
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("push", event => {
  let notice;
  try {notice = event.data?.json();} catch {return;}
  if (!validRoom(notice?.room) || !Object.hasOwn(messages, notice.kind) ||
      Number.isFinite(notice.at) && Date.now() - notice.at > 5 * 60_000) return;
  event.waitUntil((async () => {
    const saved = await savedBinding();
    if (saved?.room !== notice.room) return;
    const visible = await findRoom(notice.room, true);
    const tag = `table-${notice.room}-${notice.kind}`;
    const shown = await self.registration.getNotifications({tag});
    if (shown.some(n => notice.id && n.data?.id === notice.id)) return;
    await self.registration.showNotification("Сорок один", {
      body:messages[notice.kind], icon:new URL("assets/game-icon-192.png", root).href, tag, silent:Boolean(visible),
      data:{room:notice.room, id:notice.id}
    });
    // Always fulfil the browser's visible-push requirement. Dismiss the quiet alert
    // if this same table is already on screen (another visible table does not qualify).
    if (visible) for (const n of await self.registration.getNotifications({tag})) n.close();
  })());
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const room = event.notification.data?.room;
  if (!validRoom(room)) return;
  event.waitUntil((async () => {
    const current = await findRoom(room, false);
    if (current) {
      try {await current.focus(); return;} catch {}
    }
    const target = new URL(root);
    target.searchParams.set("room", room);
    target.searchParams.set("notice", "1");
    await self.clients.openWindow(target.href);
  })());
});
self.addEventListener("pushsubscriptionchange", event => {
  event.waitUntil((async () => {
    const config = await savedBinding();
    if (!config || event.oldSubscription && event.oldSubscription.endpoint !== config.endpoint) return;
    const key = Uint8Array.from(atob(config.publicKey.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    try {
      const subscription = event.newSubscription || await self.registration.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:key});
      for (const service of config.services) {
        const response = await fetch(service + "/rooms/" + config.room + "/notifications", {
          method:"POST", credentials:"omit", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({token:config.token, enabled:true, subscription:subscription.toJSON()})
        }).catch(() => null);
        if (response?.ok) {
          config.endpoint = subscription.endpoint;
          await (await caches.open(cacheName)).put(storageKey, new Response(JSON.stringify(config)));
          return;
        }
        if (response && response.status < 500) break;
      }
    } finally {
      for (const client of await self.clients.matchAll({type:"window"}))
        if (gameClient(client)) client.postMessage({type:"41-push-refresh"});
    }
  })());
});
