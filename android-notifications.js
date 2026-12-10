/* The APK receives Web Push through the user's browser and keeps the room token in the game. */
(() => {
  if (!/\bSorokOdinPush\/1\b/.test(navigator.userAgent)) return;
  const savedKey = "41-apk-push", requestKey = "41-apk-push-request", setupTTL = 10 * 60 * 1000;
  let waiting;
  function read(key) {
    try {return JSON.parse(localStorage.getItem(key));} catch {return null;}
  }
  function subscription(publicKey) {
    const record = read(savedKey), saved = record?.subscription;
    return (!publicKey || record?.key === publicKey) && saved?.endpoint?.startsWith("https://") && saved.keys?.auth && saved.keys?.p256dh &&
      (!saved.expirationTime || saved.expirationTime > Date.now()) ? saved : null;
  }
  function currentSession() {
    try {return JSON.parse(sessionStorage.getItem("41-room-v2")) || read("41-native-room-v1");} catch {return null;}
  }
  function forget() {
    localStorage.removeItem(savedKey);
    localStorage.removeItem(requestKey);
    if (waiting) {clearTimeout(waiting.timeout);waiting.reject(new Error("Настройка уведомлений отменена."));}
    waiting = null;
  }
  function subscribe(publicKey) {
    if (subscription(publicKey)) return Promise.resolve(subscription(publicKey));
    if (waiting) return waiting.promise;
    const state = crypto.randomUUID();
    localStorage.setItem(requestKey, JSON.stringify({state, key:publicKey, room:currentSession()?.room, at:Date.now()}));
    let accept, reject;
    const promise = new Promise((yes, no) => {accept = yes; reject = no;});
    waiting = {state, promise, accept, reject, timeout:setTimeout(() => complete(state, {}), setupTTL)};
    window.location.assign("sorok-push://subscribe?state=" + state + "&key=" + encodeURIComponent(publicKey));
    return promise;
  }
  function complete(state, result) {
    const pending = read(requestKey);
    if (!pending || state !== pending.state) return true;
    localStorage.removeItem(requestKey);
    if (waiting?.state === state) clearTimeout(waiting.timeout);
    const next = Date.now() - pending.at <= setupTTL && result?.subscription;
    if (next?.endpoint?.startsWith("https://") && next.keys?.auth && next.keys?.p256dh) {
      localStorage.setItem(savedKey, JSON.stringify({key:pending.key, subscription:next, ready:pending.room}));
      if (waiting?.state === state) waiting.accept(next);
      window.dispatchEvent(new CustomEvent("41-native-push-ready", {detail:{room:pending.room}}));
    } else if (waiting?.state === state) {
      waiting.reject(new Error("Настройка уведомлений не завершена. Их можно включить снова."));
    }
    waiting = null;
    return true;
  }
  function openRoom(room) {
    if (!/^\d{6}$/.test(room)) return false;
    const saved = currentSession();
    if (saved?.room === room && document.querySelector("#roomcode,.game-screen")) return true;
    if (document.querySelector("#roomcode,.game-screen")) return false;
    const url = new URL("./", location.href);
    url.searchParams.set("room", room);
    url.searchParams.set("notice", "1");
    location.assign(url);
    return true;
  }
  function acknowledge() {
    const record = read(savedKey);
    if (record?.ready) {delete record.ready;localStorage.setItem(savedKey, JSON.stringify(record));}
  }
  window.AndroidTablePush = {subscribe, subscription, forget, complete, openRoom, readyRoom:() => read(savedKey)?.ready, acknowledge};
})();
