"use strict";

const TableNotifications = (() => {
  const pref = "41-table-notifications", cacheName = "41-push-binding-v1";
  const storageKey = new URL("./.push-binding", location.href).href;
  const scriptUrl = new URL("./notification-sw.js", location.href).href;
  const native = /\bSorokOdinPush\/1\b/.test(navigator.userAgent) && window.AndroidTablePush;
  let target, active, queue = Promise.resolve(), keyRequest, workerRequest, busy = 0, error = "", optedIn = false;
  let displaced = false, providerRequest, removingSubscription;
  try {optedIn = localStorage.getItem(pref) === "1";} catch {}

  function unavailable() {
    if (native) return "";
    if (window.isSecureContext && navigator.serviceWorker && window.PushManager && window.Notification && window.caches) {
      return Notification.permission === "denied" ? "Уведомления заблокированы. Разреши их в настройках сайта." : "";
    }
    if (/iP(ad|hone|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1))
      return "Добавь игру на экран «Домой» через меню «Поделиться» и открой её с иконки.";
    if (/SorokOdinAndroid\//.test(navigator.userAgent)) return "Обнови APK, чтобы включить push-уведомления.";
    return "Этот браузер не поддерживает push-уведомления игры.";
  }
  function status() {
    const reason = unavailable();
    const enabled = Boolean(target && active?.target === target && optedIn && !reason);
    return {enabled, busy:busy > 0, available:Boolean(target && (!reason || enabled)),
      message:busy ? "Настраиваем уведомления…" : error || reason};
  }
  function changed() {window.dispatchEvent(new Event("table-notifications-changed"));}
  function remember(value) {
    optedIn = value;
    try {localStorage.setItem(pref, value ? "1" : "0");} catch {}
  }
  function key() {
    return keyRequest ??= RoomAccounts.notificationKey().then(result => {
      if (!/^[\w-]{87}$/.test(result?.publicKey)) throw new Error("Сервер уведомлений пока недоступен.");
      return result.publicKey;
    }).catch(e => {keyRequest = null; throw e;});
  }
  function worker() {
    return workerRequest ??= navigator.serviceWorker.register(scriptUrl, {scope:"./"}).then(() =>
      navigator.serviceWorker.ready).catch(e => {workerRequest = null; throw e;});
  }
  function bytes(key) {
    return Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
  }
  function waitForProvider(promise, ms = 30000) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Сервис push долго отвечает. Проверь соединение и попробуй ещё раз.")), ms);
    })]).finally(() => clearTimeout(timer));
  }
  async function getBrowserSubscription(publicKey) {
    if (removingSubscription) await removingSubscription;
    const reg = await worker(), applicationServerKey = bytes(publicKey);
    let sub = await reg.pushManager.getSubscription();
    const oldKey = sub?.options?.applicationServerKey;
    if (oldKey && new Uint8Array(oldKey).some((v, i) => v !== applicationServerKey[i])) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey});
    return sub.toJSON();
  }
  function browserSubscription(publicKey) {
    // PushManager.subscribe() has no AbortSignal. Keep one provider call across a timeout
    // and retry, so late completion can be reused without binding an abandoned seat.
    providerRequest ??= getBrowserSubscription(publicKey).finally(() => {providerRequest = null;});
    return waitForProvider(providerRequest);
  }
  function perform(task) {
    busy++;
    changed();
    queue = queue.then(task).catch(e => {
      error = unavailable() || (e.name === "NotAllowedError" ? "Разреши уведомления, чтобы получать события стола."
        : e.message || "Не удалось настроить уведомления. Попробуй ещё раз.");
    }).finally(() => {busy--; changed();});
    return queue;
  }
  async function clearBinding(old) {
    if (native || !window.caches) return false;
    const cache = await caches.open(cacheName), saved = await cache.match(storageKey);
    if (saved) {
      const config = await saved.json();
      if (config.room === old.target.room && config.token === old.target.token && config.endpoint === old.endpoint)
        return cache.delete(storageKey);
    }
    return false;
  }
  async function detach(old, disable = false) {
    if (!old) return;
    try {
      await RoomAccounts.roomNotifications(old.target.room, {token:old.target.token, enabled:false, endpoint:old.endpoint});
    } catch (e) {
      if (e.status !== 403 && e.status !== 404) throw e;
    }
    const owned = await clearBinding(old);
    if (disable && owned) {
      removingSubscription = worker().then(reg => reg.pushManager.getSubscription()).then(sub => {
        if (sub?.endpoint === old.endpoint) return sub.unsubscribe();
      }).catch(() => {}).finally(() => {removingSubscription = null;});
      // The server binding has already been removed, even if the OS is offline.
      await waitForProvider(removingSubscription, 5000).catch(() => {});
    }
  }
  async function attach(at, permission, explicit) {
    if (!at || target !== at) return;
    if (permission && await permission !== "granted") throw new Error("Разреши уведомления, чтобы получать события стола.");
    const publicKey = await key();
    if (target !== at || !explicit && !optedIn) return;
    let sub;
    if (native) {
      sub = explicit ? await native.subscribe(publicKey) : native.subscription(publicKey);
      if (!sub) {remember(false); return;}
    } else {
      if (Notification.permission !== "granted") {remember(false); return;}
      sub = await browserSubscription(publicKey);
    }
    if (target !== at || !explicit && !optedIn) return;
    await RoomAccounts.roomNotifications(at.room, {token:at.token, enabled:true, subscription:sub, ...(native ? {native:true} : {})});
    const binding = {target:at, endpoint:sub.endpoint};
    if (target !== at) {await detach(binding); return;}
    if (!native) {
      const services = ["accounts-endpoint","accounts-reserve"].map(k => document.querySelector('meta[name="' + k + '"]')?.content.trim()).filter(Boolean);
      // The worker can renew an expired subscription while all game tabs are closed.
      try {
        const cache = await caches.open(cacheName);
        await cache.put(storageKey, new Response(JSON.stringify({...at, endpoint:sub.endpoint, publicKey, services})));
      } catch (e) {
        await RoomAccounts.roomNotifications(at.room, {token:at.token, enabled:false, endpoint:sub.endpoint}).catch(() => {});
        throw e;
      }
    }
    if (target !== at) {await detach(binding); return;}
    active = binding;
    displaced = false;
    remember(true);
    if (native) native.acknowledge?.();
    error = "";
  }
  function bind(room, token) {
    if (!/^\d{6}$/.test(room) || !token || target?.room === room && target.token === token) return;
    const old = active;
    target = {room, token};
    active = null;
    displaced = false;
    error = "";
    const at = target;
    if (native && native.readyRoom?.() === room && native.subscription()) remember(true);
    if (!unavailable()) {
      if (native) key().catch(() => {});
      else worker().catch(() => {});
    }
    if (optedIn && !unavailable()) perform(() => attach(at, null, false));
    else if (old) perform(() => detach(old));
    else changed();
  }
  function unbind() {
    if (!target) return;
    const old = active;
    target = active = null;
    error = "";
    if (old) return perform(() => detach(old));
    changed();
  }
  function toggle() {
    if (busy || !target) return queue;
    const at = target, old = active;
    error = "";
    if (old && optedIn) return perform(async () => {
      await detach(old, true);
      if (target !== at) return;
      if (native) native.forget();
      active = null;
      remember(false);
    });
    if (unavailable()) {changed(); return queue;}
    // Permission must be requested directly from the user's click, before waiting for network I/O.
    const permission = !native && Notification.permission !== "granted" ? Notification.requestPermission() : null;
    return perform(() => attach(at, permission, true));
  }
  function retry() {
    if (target && optedIn && !displaced && !busy && !unavailable() && !document.hidden) {
      const at = target;
      if (!active) perform(() => attach(at, null, false));
    }
  }
  window.addEventListener("online", retry);
  window.addEventListener("pageshow", retry);
  window.addEventListener("41-native-push-ready", event => {
    if (native && target && event.detail?.room === target.room && native.subscription() && !busy) {
      remember(true);
      retry();
    }
  });
  async function foreground() {
    if (document.hidden || !target) return;
    retry();
    if (!native && active && !busy && !unavailable()) {
      const before = active, reg = await worker();
      for (const n of await reg.getNotifications()) if (n.data?.room === before.target.room) n.close();
      const cache = await caches.open(cacheName), entry = await cache.match(storageKey);
      const saved = entry && await entry.json();
      if (active !== before || busy || target !== before.target) return;
      if (saved && (saved.room !== target.room || saved.token !== target.token)) {
        // A different table on this device subscribed more recently; leave its binding alone.
        active = null;
        displaced = true;
        changed();
      } else if (!saved || (await reg.pushManager.getSubscription())?.endpoint !== before.endpoint) {
        if (before === active && !busy && optedIn) perform(() => attach(before.target, null, false));
      }
    }
  }
  document.addEventListener("visibilitychange", () => foreground().catch(() => {}));
  window.addEventListener("focus", () => foreground().catch(() => {}));
  navigator.serviceWorker?.addEventListener("message", event => {
    if (event.source?.scriptURL !== scriptUrl) return;
    if (event.data?.type === "41-room" && event.ports[0]) event.ports[0].postMessage({room:target?.room || null});
    if (event.data?.type === "41-push-refresh" && target && optedIn && !busy && !unavailable()) {
      const at = target;
      perform(() => attach(at, null, false));
    }
  });
  return {bind, unbind, status, toggle};
})();
