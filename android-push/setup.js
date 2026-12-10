(() => {
  const args = new URLSearchParams(location.hash.slice(1)), room = args.get("room");
  const message = document.querySelector("#message"), allow = document.querySelector("#allow"), back = document.querySelector("#back");
  const intent = (action, extras) => "intent://" + action +
    "#Intent;scheme=sorok41;package=io.github.etologin.sorokodin;" +
    Object.entries(extras).map(([key,value]) => "S." + key + "=" + encodeURIComponent(value) + ";").join("") + "end";
  if (/^\d{6}$/.test(room)) {
    message.textContent = "Открыть стол " + room + " в приложении «Сорок один»?";
    back.textContent = "Открыть приложение";
    back.href = intent("table", {room}); back.hidden = false;
    return;
  }
  const state = args.get("state"), key = args.get("key");
  if (!/^[0-9a-f-]{36}$/.test(state) || !/^[A-Za-z0-9_-]{87}$/.test(key)) {
    message.textContent = "Открой настройку уведомлений за своим столом в приложении.";
    return;
  }
  history.replaceState(null, "", location.pathname);
  function finish(sub) {
    allow.hidden = true;
    const args = sub ? {state, subscription:JSON.stringify(sub.toJSON())} : {state};
    back.href = intent("push-return", args);
    back.hidden = false;
    if (sub) message.textContent = "Нажми «Вернуться в игру», чтобы сохранить уведомления для своего стола.";
  }
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    message.textContent = "Этот браузер не поддерживает push. Выбери браузер Android с поддержкой уведомлений и открой настройку снова.";
    finish(null); return;
  }
  const publicKey = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/") + "="), c => c.charCodeAt(0));
  async function registration() {
    const reg = await navigator.serviceWorker.register("./notification-worker.js", {scope:"./"});
    if (!reg.active) {
      const worker = reg.installing || reg.waiting;
      if (!worker) throw new Error("no worker");
      await new Promise((resolve,reject) => {
        const changed = () => {
          if (worker.state === "activated") {worker.removeEventListener("statechange",changed);resolve();}
          else if (worker.state === "redundant") {worker.removeEventListener("statechange",changed);reject(new Error("worker failed"));}
        };
        worker.addEventListener("statechange",changed); changed();
      });
    }
    return reg;
  }
  function failed() {
    message.textContent = Notification.permission === "denied"
      ? "Уведомления заблокированы. Разреши их в настройках этого сайта и уведомлениях браузера Android."
      : "Браузеру не удалось подключить push. Проверь соединение и попробуй включить уведомления ещё раз из игры.";
    finish(null);
  }
  registration().then(async reg => {
    let current = await reg.pushManager.getSubscription();
    if (current) {
      const bytes = current.options.applicationServerKey && new Uint8Array(current.options.applicationServerKey);
      if (bytes?.length === publicKey.length && bytes.every((b,i) => b === publicKey[i]) &&
          (!current.expirationTime || current.expirationTime > Date.now())) {finish(current);return;}
    }
    if (Notification.permission === "denied") {failed();return;}
    message.textContent = "Разреши этому браузеру присылать уведомления, когда игра свёрнута. Затем вернись в приложение.";
    allow.hidden = false;
    allow.onclick = async () => {
      allow.disabled = true;
      try {
        if (await Notification.requestPermission() !== "granted") {failed();return;}
        if (current) await current.unsubscribe();
        finish(await reg.pushManager.subscribe({userVisibleOnly:true, applicationServerKey:publicKey}));
      } catch {failed();}
    };
  }).catch(failed);
})();
