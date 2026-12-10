self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("push", event => {
  let data;
  try {data = event.data.json();} catch {return;}
  const messages = {full:"Все четыре игрока сели за стол.", resumed:"Перекур закончился. Игра продолжается.", started:"Игра началась. Возвращайся за стол."};
  if (!/^\d{6}$/.test(data?.room) || !Object.hasOwn(messages, data.kind) || !Number.isFinite(data.at) || Math.abs(Date.now() - data.at) > 300000) return;
  event.waitUntil(self.registration.showNotification("Сорок один · стол " + data.room, {
    body:messages[data.kind], icon:"../assets/game-icon-192.png", tag:"41-apk-" + data.room + "-" + String(data.id),
    data:{room:data.room}, timestamp:data.at
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const room = event.notification.data?.room;
  if (!/^\d{6}$/.test(room)) return;
  event.waitUntil(self.clients.openWindow(new URL("./#room=" + room, self.registration.scope).href));
});
