"use strict";
const TableReactionPicker = (() => {
  const A = RoomAccounts, stickers = TableStickers;
  const storageKey = "41-quick-emojis";
  const categories = {
    "Smileys & Emotion":"Лица и эмоции", "People & Body":"Люди и жесты", "Animals & Nature":"Животные и природа",
    "Food & Drink":"Еда и напитки", "Travel & Places":"Транспорт и места", Activities:"Занятия",
    Objects:"Предметы", Symbols:"Символы", Flags:"Флаги", "Skin tones":"Оттенки кожи"
  };
  let catalog;

  function loadCatalog() {
    catalog ??= fetch("assets/emoji-catalog.json?v=1").then(response => {
      if (!response.ok) throw new Error("Не удалось загрузить каталог.");
      return response.json();
    }).catch(error => {catalog = null; throw error;});
    return catalog;
  }

  function create({escape, face, send, present, manageStickers}) {
    const defaults = [...RoomReactions.defaults];
    let quick = defaults, tab = "", emojisAvailable = true, personal;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (Array.isArray(saved) && saved.length === defaults.length && saved.every(entry =>
        Array.isArray(entry) && RoomReactions.valid(entry[0]) && typeof entry[1] === "string" && entry[1].length <= 180)) quick = saved;
    } catch {}

    const root = document.createElement("div");
    root.className = "reaction-picker";
    root.innerHTML = `<div class="reaction-tabs" role="group" aria-label="Реакции">
      <button type="button" class="quiet" data-reaction-tab="emoji" aria-controls="reactionChoices" aria-pressed="false">Эмоджи</button>
      <button type="button" class="quiet" data-reaction-tab="stickers" aria-controls="reactionChoices" aria-pressed="false">Стикеры</button></div>
      <div class="reaction-options" id="reactionChoices" hidden></div><p class="notice reaction-status" role="status"></p>`;
    const emojiTab = root.querySelector('[data-reaction-tab="emoji"]');
    const stickerTab = root.querySelector('[data-reaction-tab="stickers"]');
    const panel = root.querySelector("#reactionChoices"), status = root.querySelector(".reaction-status");

    const emojiButton = (text, label, attributes) => `<button type="button" class="quiet emoji-option" ${attributes}
      aria-label="${escape(label)}" title="${escape(label)}">${face(text)}</button>`;

    function personalStickers() {
      const login = A.profile?.login;
      if (!login) {personal = undefined; return undefined;}
      if (personal?.login === login) return personal;
      const entry = {login, items:[], loading:true};
      personal = entry;
      A.stickers().then(items => {entry.items = items;}, () => {entry.failed = true;}).finally(() => {
        entry.loading = false;
        if (personal === entry && tab === "stickers" && root.isConnected) paint();
      });
      return entry;
    }

    function paint() {
      const active = tab === "emoji" && !emojisAvailable ? "" : tab;
      emojiTab.hidden = !emojisAvailable;
      emojiTab.setAttribute("aria-pressed", String(active === "emoji"));
      stickerTab.setAttribute("aria-pressed", String(active === "stickers"));
      panel.hidden = !active;
      if (active === "emoji") {
        panel.innerHTML = `<div class="quick-emoji-grid">${quick.map(([text, label]) =>
          emojiButton(text, label, `data-reaction="${escape(text)}"`)).join("")}</div>
          <button type="button" class="quiet reaction-link" data-edit-emojis>Изменить набор</button>`;
      } else if (active === "stickers") {
        const own = personalStickers();
        panel.innerHTML = `<div class="table-sticker-grid">${[...stickers.shared, ...(own?.items ?? [])].map(({id, name}) =>
          `<button type="button" class="quiet" data-send-sticker="${escape(id)}" aria-label="Отправить ${escape(name)}"
            title="${escape(name)}">${stickers.art(id, {lazy:true})}</button>`).join("")}</div>
          ${A.enabled ? '<button type="button" class="quiet reaction-link" data-manage-stickers>Мой набор</button>' : ""}
          ${own?.loading ? '<small role="status">Загружаем личные стикеры…</small>' : ""}
          ${own?.failed ? '<small role="status">Личные стикеры не загрузились.</small><button type="button" class="quiet reaction-link" data-retry-stickers>Повторить</button>' : ""}`;
      } else panel.replaceChildren();
    }

    function refreshStickers() {
      personal = undefined;
      if (tab === "stickers" && root.isConnected) paint();
    }

    async function editEmojis() {
      present(`<section id="emojiEditor"><h2>Быстрые эмоджи</h2><p role="status">Загружаем каталог…</p></section>`);
      const editor = document.querySelector("#emojiEditor");
      const dialog = editor.closest("dialog");
      let groups;
      try {({groups} = await loadCatalog());}
      catch {
        if (editor.isConnected && dialog.open) {
          editor.innerHTML = `<h2>Быстрые эмоджи</h2><p role="status">Не удалось загрузить каталог.</p>
            <button type="button" class="quiet" data-retry>Повторить</button>`;
          editor.querySelector("[data-retry]").onclick = editEmojis;
        }
        return;
      }
      if (!editor.isConnected || !dialog.open) return;
      editor.innerHTML = `<h2>Быстрые эмоджи</h2>
        <div class="actions emoji-editor-actions">
          <button type="button" class="primary" data-save-emojis disabled>Сохранить</button>
          <button type="button" class="quiet" data-cancel-emojis>Отмена</button>
          <p class="notice" role="status" data-emoji-save-status></p>
        </div>
        <p class="muted">Выбери эмоджи в наборе, затем замену.</p>
        <div class="quick-emoji-grid" data-emoji-slots></div>
        <div class="emoji-filters"><input type="search" aria-label="Поиск эмоджи" placeholder="Поиск эмоджи">
          <select aria-label="Категория эмоджи">${Object.entries(categories).map(([id, title]) =>
            `<option value="${escape(id)}">${title}</option>`).join("")}</select></div>
        <div class="emoji-results" data-emoji-results></div>
        <button type="button" class="quiet reaction-link" data-reset-emojis>Вернуть стандартные</button>`;
      const slots = editor.querySelector("[data-emoji-slots]"), results = editor.querySelector("[data-emoji-results]");
      const search = editor.querySelector("input"), category = editor.querySelector("select");
      const saveButton = editor.querySelector("[data-save-emojis]"), saveStatus = editor.querySelector("[data-emoji-save-status]");
      const searchable = value => value.toLowerCase().replaceAll("ё", "е");
      const all = Object.values(groups).flat();
      let draft = quick, selected = 0, matches, visible;

      function paintSlots() {
        slots.innerHTML = draft.map(([text, label], index) => emojiButton(text, `Заменить ${label}`,
          `data-emoji-slot="${index}" aria-pressed="${selected === index}"`)).join("");
        saveButton.disabled = draft.every(([text], index) => text === quick[index][0]);
        saveStatus.textContent = "";
      }
      function showNext() {
        results.querySelector("[data-more-emojis]")?.remove();
        results.insertAdjacentHTML("beforeend", matches.slice(visible, visible + 96).map(([text, label], index) =>
          emojiButton(text, label, `data-emoji-choice="${visible + index}"`)).join(""));
        visible += 96;
        if (visible < matches.length) results.insertAdjacentHTML("beforeend",
          '<button type="button" class="quiet reaction-link" data-more-emojis>Показать ещё</button>');
        if (!matches.length) results.innerHTML = '<p class="muted">Эмоджи не найдены.</p>';
      }
      function filter() {
        const query = searchable(search.value.trim());
        const words = query.split(/\s+/);
        matches = query ? all.filter(entry => words.every(word => searchable(entry.join(" ")).includes(word))) : groups[category.value];
        visible = 0;
        results.replaceChildren();
        showNext();
        results.scrollTop = 0;
      }
      function save() {
        try {localStorage.setItem(storageKey, JSON.stringify(draft));}
        catch {
          saveStatus.textContent = "Не удалось сохранить набор на устройстве. Попробуй ещё раз.";
          return;
        }
        quick = draft;
        paint();
        status.textContent = "Набор сохранён.";
        dialog.close();
        root.querySelector("[data-edit-emojis]")?.focus({preventScroll:true});
      }
      editor.onclick = event => {
        const control = event.target.closest("button");
        if (!control) return;
        if (control.hasAttribute("data-emoji-slot")) {
          selected = Number(control.dataset.emojiSlot);
          for (const slot of slots.children) slot.setAttribute("aria-pressed", String(slot === control));
        } else if (control.hasAttribute("data-emoji-choice")) {
          const [text, label] = matches[Number(control.dataset.emojiChoice)];
          const next = [...draft], previous = draft.findIndex(([emoji]) => emoji === text);
          if (previous !== -1) next[previous] = next[selected];
          next[selected] = [text, label];
          draft = next;
          paintSlots();
        } else if (control.hasAttribute("data-more-emojis")) showNext();
        else if (control.hasAttribute("data-reset-emojis")) {draft = defaults; paintSlots();}
        else if (control === saveButton) save();
        else if (control.hasAttribute("data-cancel-emojis")) dialog.close();
      };
      search.oninput = filter;
      category.onchange = () => {search.value = ""; filter();};
      paintSlots();
      filter();
    }

    root.onclick = event => {
      const control = event.target.closest("button");
      if (!control) return;
      const {reactionTab, reaction, sendSticker} = control.dataset;
      if (reactionTab) {
        tab = tab === reactionTab ? "" : reactionTab;
        status.textContent = "";
        paint();
      } else if (reaction || sendSticker) {
        status.textContent = send(reaction ?? stickers.label(sendSticker), sendSticker) ? "" : "Не удалось отправить реакцию.";
      } else if (control.hasAttribute("data-edit-emojis")) editEmojis();
      else if (control.hasAttribute("data-manage-stickers")) manageStickers();
      else if (control.hasAttribute("data-retry-stickers")) refreshStickers();
    };
    paint();
    return {
      mount(slot, showEmojis) {
        if (!slot) return;
        slot.append(root);
        if (emojisAvailable !== showEmojis || (tab === "stickers" && personal?.login !== A.profile?.login)) {
          emojisAvailable = showEmojis;
          paint();
        }
      },
      refreshStickers,
      reset() {tab = ""; status.textContent = ""; paint();}
    };
  }
  return {create};
})();
