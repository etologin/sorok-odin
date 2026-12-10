"use strict";
const TableStickers = (() => {
  const A = RoomAccounts;
  const common = new Map([
    ["trump", ["♠", "Козырь!", "jade"]],
    ["nice", ["♦", "Хороший ход!", "gold"]],
    ["take", ["♣", "Забираю!", "mint"]],
    ["again", ["♥", "Реванш?", "rose"]]
  ]);
  const valid = id => common.has(id) || A.enabled && A.isStickerId(id);
  const label = id => common.get(id)?.[1] ?? "Стикер";
  const shared = [...common.keys()].map(id => ({id, name:label(id)}));

  function art(id, {lazy = false, playback = false} = {}) {
    if (common.has(id)) {
      const [symbol, title, color] = common.get(id);
      return `<span class="sticker-art sticker-card ${color}"><b aria-hidden="true">${symbol}</b><small>${title}</small></span>`;
    }
    const source = A.stickerUrl(id);
    if (!source) return "";
    if (playback) return `<img class="sticker-art" data-play-once="${source}?play=once&amp;v=2" alt="">`;
    return `<img class="sticker-art" src="${source}" crossorigin="anonymous" decoding="async" alt="" ${lazy ? 'loading="lazy"' : ""}>`;
  }

  async function playbackFile(response) {
    const file = await response.blob();
    const header = response.headers.get("X-Sticker-Duration-Ms");
    const durationMs = Number(header);
    if (header !== null && Number.isSafeInteger(durationMs) && durationMs >= 0) return {file, durationMs};
    // Bundled GIFs and older account servers supply only the original image bytes.
    const {prepareStickerPlayback} = await import("./accounts/sticker-playback.mjs?v=2");
    const prepared = prepareStickerPlayback(new Uint8Array(await file.arrayBuffer()), file.type.split(";")[0]);
    return {file:new Blob([prepared.bytes], {type:file.type}), durationMs:prepared.durationMs};
  }

  // A decoded image gets a paint before its display clock starts. Background tabs
  // suspend native animations, so only time spent in a visible tab counts.
  function displayFor(duration, signal) {
    return new Promise(resolve => {
      let remaining = duration, started, frame, timer;
      function pause() {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        if (started !== undefined) remaining -= performance.now() - started;
        started = undefined;
      }
      function finish() {
        pause();
        document.removeEventListener("visibilitychange", sync);
        signal.removeEventListener("abort", finish);
        resolve();
      }
      function tick() {
        remaining -= performance.now() - started;
        started = performance.now();
        if (remaining <= 0) finish();
        else timer = setTimeout(tick, Math.min(remaining, 2147483647));
      }
      function sync() {
        pause();
        if (document.hidden) return;
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            started = performance.now();
            tick();
          });
        });
      }
      if (signal.aborted) return resolve();
      signal.addEventListener("abort", finish, {once:true});
      document.addEventListener("visibilitychange", sync);
      sync();
    });
  }

  customElements.define("table-sticker", class extends HTMLElement {
    async connectedCallback() {
      // Wait for children and for synchronous table redraws to restore the original node.
      await Promise.resolve();
      const image = this.querySelector("img[data-play-once]");
      if (!this.isConnected || !image || this.request) return;
      const request = this.request = new AbortController();
      try {
        const response = await fetch(image.dataset.playOnce, {signal:request.signal});
        if (!response.ok) throw new Error("Не удалось загрузить стикер");
        const {file, durationMs} = await playbackFile(response);
        if (document.hidden) await displayFor(0, request.signal);
        if (request.signal.aborted) return;
        // Give each send a new timeline, including simultaneous sends of the same GIF.
        this.playbackUrl = URL.createObjectURL(file);
        image.src = this.playbackUrl;
        await image.decode();
        const minimum = Number(this.dataset.minDisplayMs ?? (durationMs > 0 ? 0 : 6000));
        await displayFor(Math.max(minimum, durationMs + 350), request.signal);
      } catch {
        if (!request.signal.aborted) image.alt = "Не удалось загрузить стикер";
      }
      if (!request.signal.aborted && this.isConnected) {
        this.dispatchEvent(new Event("sticker-playback-ended", {bubbles:true}));
      }
    }

    disconnectedCallback() {
      // A table redraw moves the same reaction back into the document in this turn.
      queueMicrotask(() => {
        if (this.isConnected) return;
        this.request?.abort();
        this.request = null;
        if (this.playbackUrl) URL.revokeObjectURL(this.playbackUrl);
        this.playbackUrl = null;
      });
    }
  });

  async function validate(file) {
    if (file.size > 10000000) throw new Error("Размер файла должен быть до 10 МБ.");
    const url = URL.createObjectURL(file), image = new Image();
    try {
      image.src = url;
      try {await image.decode();} catch {throw new Error("Не удалось открыть изображение. Выбери JPG, PNG, WebP или GIF.");}
      if (image.naturalWidth > 1024 || image.naturalHeight > 1024) {
        throw new Error("Размер изображения должен быть не больше 1024 × 1024.");
      }
    } finally {URL.revokeObjectURL(url);}
  }

  function open({present, signIn, changed, escape, pane}) {
    present(`<section id="stickerPicker"><h2>Стикеры</h2>
      <div class="actions sticker-tabs" role="group" aria-label="Наборы">
        <button id="commonStickers" class="quiet" type="button">Общий набор</button>
        ${A.enabled ? '<button id="myStickers" class="quiet" type="button">Мой набор</button>' : ""}
      </div><div class="sticker-content"></div></section>`);
    const root = document.getElementById("stickerPicker");
    const dialog = root.closest("dialog");
    const content = root.querySelector(".sticker-content");
    const sharedTab = root.querySelector("#commonStickers"), personalTab = root.querySelector("#myStickers");
    let items, loading = false, busy = false, message = "";

    function tile(id, name, personal = false) {
      return `<li><span class="sticker-preview">${art(id, {lazy:personal})}</span>${personal ? `<small title="${escape(name)}">${escape(name)}</small>
        <button type="button" class="quiet sticker-remove" data-remove-sticker="${id}" aria-label="Удалить ${escape(name)}" ${busy ? "disabled" : ""}>Удалить</button>` : ""}</li>`;
    }
    function paint() {
      if (!root.isConnected || !dialog.open) return;
      sharedTab.setAttribute("aria-pressed", String(pane === "common"));
      personalTab?.setAttribute("aria-pressed", String(pane === "personal"));
      if (pane === "common") {
        content.innerHTML = `<ul class="sticker-grid">${[...common.keys()].map(id => tile(id, label(id))).join("")}</ul>`;
      } else if (!A.signedIn) {
        content.innerHTML = '<p class="muted">Войди в аккаунт, чтобы сохранять свой набор.</p><button type="button" class="secondary" id="stickerSignIn">Войти в аккаунт</button>';
        content.querySelector("#stickerSignIn").onclick = signIn;
        return;
      } else if (!items) {
        content.innerHTML = loading ? '<p role="status">Загружаем набор…</p>'
          : `<p class="notice" role="status">${escape(message)}</p><button type="button" class="secondary" id="retryStickers">Повторить</button>`;
        const retry = content.querySelector("#retryStickers");
        if (retry) retry.onclick = load;
        return;
      } else {
        const used = (items.reduce((total, item) => total + item.bytes, 0) / 1000000).toLocaleString("ru", {maximumFractionDigits:2});
        content.innerHTML = `<p class="muted">Сохранено ${items.length} из 12 · ${used} из 30 МБ</p>
          <ul class="sticker-grid">${items.map(item => tile(item.id, item.name, true)).join("")}</ul>
          <label class="secondary sticker-upload">Добавить файл
            <input id="stickerFile" type="file" accept="image/jpeg,image/png,image/gif,image/webp,.jpg,.jpeg,.png,.gif,.webp" ${busy ? "disabled" : ""}>
          </label><small>JPG, PNG, WebP и GIF · до 1024 × 1024 и 10 МБ на файл</small>`;
        content.querySelector("#stickerFile").onchange = event => {
          if (event.target.files.length) upload(event.target.files[0]);
        };
        content.querySelectorAll("[data-remove-sticker]").forEach(button => {
          button.onclick = () => remove(button.dataset.removeSticker);
        });
      }
      content.insertAdjacentHTML("beforeend", `<p class="notice sticker-status" role="status">${escape(message)}</p>`);
    }

    async function load() {
      if (loading || !A.signedIn) return;
      loading = true;
      paint();
      try {items = await A.stickers(); message = "";}
      catch (error) {message = error.message;}
      finally {loading = false; paint();}
    }
    async function upload(file) {
      if (busy) return;
      busy = true;
      message = "Сохраняем стикер…";
      paint();
      try {
        await validate(file);
        const item = await A.saveSticker(file);
        if (!items.some(sticker => sticker.id === item.id)) items = [item, ...items];
        changed();
        message = "Стикер сохранён в аккаунте.";
      } catch (error) {message = error.message;}
      finally {busy = false; paint();}
    }
    async function remove(id) {
      if (busy) return;
      busy = true;
      message = "";
      paint();
      try {
        await A.removeSticker(id);
        items = items.filter(item => item.id !== id);
        changed();
      } catch (error) {message = error.message;}
      finally {busy = false; paint();}
    }
    sharedTab.onclick = () => {pane = "common"; message = ""; paint();};
    if (personalTab) personalTab.onclick = () => {
      pane = "personal";
      message = "";
      if (!items && A.signedIn) load();
      else paint();
    };
    if (pane === "personal" && A.signedIn) load();
    else paint();
  }

  return {valid, label, art, shared, open};
})();
