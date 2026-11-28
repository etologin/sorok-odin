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

  function art(id, lazy = false) {
    if (common.has(id)) {
      const [symbol, title, color] = common.get(id);
      return `<span class="sticker-art sticker-card ${color}"><b aria-hidden="true">${symbol}</b><small>${title}</small></span>`;
    }
    const url = A.stickerUrl(id);
    return url ? `<img class="sticker-art" src="${url}" crossorigin="anonymous" decoding="async" alt="" ${lazy ? 'loading="lazy"' : ""}>` : "";
  }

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

  function open({present, signIn, send, escape, pane}) {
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
      const image = art(id, personal);
      const preview = send ? `<button class="quiet sticker-preview" type="button" data-send-sticker="${id}" aria-label="Отправить ${escape(name)}">${image}</button>`
        : `<span class="sticker-preview">${image}</span>`;
      return `<li>${preview}${personal ? `<small title="${escape(name)}">${escape(name)}</small>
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
      content.querySelectorAll("[data-send-sticker]").forEach(button => {
        button.onclick = () => {
          if (send(button.dataset.sendSticker)) dialog.close();
          else content.querySelector(".sticker-status").textContent = "Не удалось отправить. Попробуй ещё раз.";
        };
      });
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

  return {valid, label, art, open};
})();
