"use strict";
(function main() {
  "use strict";
  const G = FortyOne, screen = document.querySelector("#screen"), dialog = document.querySelector("#modal");
  const A = RoomAccounts;
  const $ = id => document.getElementById(id);
  const esc = str => String(str).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const button = (id, label, cls = "primary") => `<button class="${cls}" id="${id}">${label}</button>`;
  const on = (id, fn) => { if ($(id)) $(id).onclick = fn; };
  const bots = ["Алия", "Лев", "Мира", "Тимур"];
  const seats = [0, 1, 2, 3];
  const reactions = ["👍", "🔥", "😄", "👏", "😮", "🤝"];
  const avatarIcons = {
    fox:["🦊","Лиса"], panda:["🐼","Панда"], owl:["🦉","Сова"], frog:["🐸","Лягушка"],
    tiger:["🐯","Тигр"], bear:["🐻","Медведь"], octopus:["🐙","Осьминог"], cat:["🐱","Кот"]
  };
  const botAvatars = ["panda", "owl", "frog", "octopus"];
  const avatarId = id => typeof id === "string" && Object.hasOwn(avatarIcons, id) ? id : "fox";
  const photoLengthLimit = 6144;
  const isPhotoAvatar = value => typeof value === "string" && value.length <= photoLengthLimit
    && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value);
  const connections = new Map();
  let mode = "home", network, players, game, state, seat = 0;
  let room = "", nickname = "", revision = 0, timer, networkStatus = "", waitingForState = false;
  let seatTokens = [], chat = [], selectedCard = null, selectedDecision = null, hostSeat = 0, seating = "random", speechTimer;
  let profileAvatar = "fox", seatAvatars = [];
  let voiceRoster = [];
  let ranked, rankStarting = false, rankStartId, rankStartError = "";
  let ticketRequest, guestTicket, ticketLogin, ticketSent;
  let publicTable, directoryTimer;
  const voice = RoomVoice.create({
    id: () => network?.id,
    call: (id, stream) => network?.call(id, stream)
  }, paintVoice);
  try {
    nickname = localStorage.getItem("41-name") || "";
    const savedAvatar = localStorage.getItem("41-avatar");
    profileAvatar = isPhotoAvatar(savedAvatar) ? savedAvatar : avatarId(savedAvatar);
  } catch {}
  function showModal(content) {
    $("modalBody").innerHTML = content;
    if (!dialog.open) dialog.showModal();
  }
  on("closeModal", () => dialog.close());
  function openLeaders() {
    showModal('<h2>Рейтинг</h2><div id="leaderboard" role="status">Загружаем…</div>');
    const content = $("leaderboard");
    A.leaders().then(players => {
      if (!players.length) {content.textContent = "Здесь появятся игроки после первой рейтинговой партии."; return;}
      content.innerHTML = `<table class="scores leaderboard"><thead><tr><th>Место</th><th>Игрок</th><th>Рейтинг</th><th>Победы</th></tr></thead>
        <tbody>${players.map((player, i) => `<tr${player.login === A.profile?.login ? ' class="my-rating"' : ""}><td>${i+1}</td>
        <td>${esc(player.login)}</td><td>${player.rating}</td><td>${player.wins}</td></tr>`).join("")}</tbody></table>`;
    }).catch(error => {content.textContent = error.message;});
  }
  function paintAccount() {
    const control = $("account");
    control.hidden = !A.enabled;
    control.setAttribute("aria-label", A.profile ? "Аккаунт " + A.profile.login : "Аккаунт");
    paintRankLobby();
  }
  function accountChanged() {
    paintAccount();
    if (mode === "guest") shareTicket();
    if (ranked) {
      state = null;
      connectRanked(ranked.id, ranked.watch, true);
    }
  }
  function openAccount(register = false) {
    const profile = A.profile;
    if (profile) {
      const playing = ranked && seat !== null && state?.phase !== "over";
      showModal(`<h2>${esc(profile.login)}</h2><dl class="account-stats">
        <div><dt>Рейтинг</dt><dd>${profile.rating}</dd></div><div><dt>Победы</dt><dd>${profile.wins}</dd></div>
        <div><dt>Поражения</dt><dd>${profile.losses}</dd></div>${profile.place ? `<div><dt>Место</dt><dd>${profile.place}</dd></div>` : ""}</dl>
        <div class="actions">${button("profileLeaders", "Рейтинг игроков", "secondary")}
          ${playing ? "" : button("signOut", "Выйти из аккаунта", "quiet")}</div><p class="notice" id="accountError" role="status"></p>`);
      on("profileLeaders", openLeaders);
      on("signOut", async () => {
        const status = $("accountError");
        $("signOut").disabled = true;
        try {await A.signOut(); accountChanged(); if (status.isConnected) openAccount();}
        catch (error) {status.textContent = error.message; if ($("signOut")) $("signOut").disabled = false;}
      });
      return;
    }
    showModal(`<h2>${register ? "Создать аккаунт" : "Войти в аккаунт"}</h2>
      <form id="accountForm" class="account-form">
        <label>Логин<input name="login" autocomplete="username" autocapitalize="none" spellcheck="false" required minlength="3" maxlength="16"></label>
        <label>Пароль<input name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" required minlength="6" maxlength="128"></label>
        <p id="accountError" class="notice" role="status"></p>
        <div class="actions"><button class="primary" type="submit">${register ? "Создать аккаунт" : "Войти"}</button>
        <button class="quiet" id="changeAuth" type="button">${register ? "Уже есть аккаунт" : "Регистрация"}</button></div>
      </form>`);
    const form = $("accountForm"), change = $("changeAuth");
    change.onclick = () => {
      const login = form.elements.login.value;
      openAccount(!register);
      $("accountForm").elements.login.value = login;
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const status = $("accountError"), submit = form.querySelector('button[type="submit"]');
      submit.disabled = change.disabled = true;
      status.textContent = "";
      try {
        await A.signIn(form.elements.login.value, form.elements.password.value, register);
        form.reset();
        accountChanged();
        if (form.isConnected && dialog.open) openAccount();
      } catch (error) {
        status.textContent = error.message;
        submit.disabled = change.disabled = false;
      }
    };
  }
  on("account", () => {
    openAccount();
    const opened = $("modalBody").firstElementChild;
    if (A.signedIn) A.refresh().then(() => {
      paintAccount();
      if (dialog.open && $("modalBody").firstElementChild === opened) openAccount();
    }).catch(() => {});
  });
  on("rules", () => showModal(`<h2>Правила игры</h2><ol>
    <li>Четверо играют парами. Напарник сидит напротив. У каждого свой счёт.</li>
    <li>Каждый получает 13 карт. Старшинство от двойки до туза. Сосед слева от раздающего смотрит всю руку, выбирает козырь, первым делает ставку и первым ходит. Очередь идёт по часовой стрелке.</li>
    <li>Ставка от 2 до 13 взяток. Стоимость ставок 2–6 равна числу взяток, 7–9 умножается на 2, 10–13 — на 3. При общей стоимости меньше 11 пересдаёт следующий игрок.</li>
    <li>При личном счёте от 30 очков нужно заявить хотя бы 3 взятки, от 40 — 4, от 50 — 5 и так далее, до 13.</li>
    <li>Ходи в масть первой карты. Если такой масти нет, выбирай любую карту. Берёт старший козырь или старшая карта масти хода. Победитель взятки ходит следующим.</li>
    <li>Взял не меньше ставки — прибавь её стоимость, недобрал — вычти. Лишние взятки дополнительных очков не дают.</li>
    <li>Пара побеждает, когда у одного 41 очко или больше, а у напарника счёт выше нуля. При одновременной победе сравниваются суммы пар. Если равны, играется ещё одна раздача.</li></ol>`));
  function clean() {
    clearInterval(directoryTimer);
    closePublicTable();
    clearTimeout(timer?.id);
    clearTimeout(speechTimer);
    GameSound.reset();
    voice.stop();
    timer = null;
    const old = network;
    network = null;
    for (const member of connections.values()) member.link.stop();
    connections.clear();
    old?.stop();
    game = null; state = null; room = ""; mode = "home"; seat = 0; revision = 0;
    seatTokens = []; chat = []; selectedCard = null; selectedDecision = null; networkStatus = ""; waitingForState = false;
    hostSeat = 0; seating = "random"; seatAvatars = []; voiceRoster = [];
    stopRanked();
    rankStarting = false; rankStartId = null; rankStartError = "";
    ticketRequest = guestTicket = ticketLogin = ticketSent = null;
  }
  function home(message = "") {
    clean();
    screen.innerHTML = `<section class="home"><div class="homecopy">
      <div class="motif" aria-hidden="true">${G.suits.map(s => G.symbols[s]).join(" ")}</div><h1>Сорок <br>один</h1>
      <p>Парная карточная игра до 41 очка. Собери друзей за одним столом.</p>
      <div class="actions">${button("friends","Играть с друзьями")}${button("practice","Сыграть с ботами","secondary")}${A.enabled ? button("leaders","Рейтинг игроков","quiet") : ""}</div>
      </div><div class="art" aria-hidden="true"><div class="orbit"></div>${card("s13","hero-card back")}${card("h14","hero-card front")}</div></section>`;
    on("practice", () => {mode = "solo"; players = [nickname || "Игрок", null, null, null]; seatAvatars[0] = profileAvatar; start();});
    on("friends", () => setup());
    on("leaders", openLeaders);
    if (message) showModal(`<h2>Комната закрыта</h2><p>${esc(message)}</p>`);
  }
  function leave() {
    if (mode === "home") return;
    if (mode === "setup") {home(); return;}
    showModal(`<h2>Выйти из игры?</h2><p>${mode === "host" ? "Комната закроется для всех игроков." : "Текущая партия на этом устройстве завершится."}</p><br>${button("exitGame","Выйти","secondary")}`);
    on("exitGame", () => {
      dialog.close();
      const exit = () => {forgetSession(); home();};
      if (mode === "host") {
        for (const member of connections.values()) member.link.send({kind:"closed", reason:"Ведущий закрыл комнату."});
        setTimeout(exit, 250);
      } else if (mode === "guest" && network?.send({kind:"leave"})) setTimeout(exit, 250);
      else exit();
    });
  }
  on("brand", e => {e.preventDefault(); leave();});
  function card(c, cls, position = null) {
    const s = G.suit(c), f = G.face(c), symbol = G.symbols[s];
    const klass = `playing ${s === "h" || s === "d" ? "red" : ""} ${cls}`;
    const label = `${({J:"Валет",Q:"Дама",K:"Король",A:"Туз"}[f] || f)}, ${G.suitNames[s]}`;
    const corner = `<span class="card-rank">${f}</span><i>${symbol}</i>`;
    const inside = `<span class="corner" aria-hidden="true">${corner}</span><span class="pip" aria-hidden="true">${symbol}</span><span class="corner flip" aria-hidden="true">${corner}</span>`;
    if (!position) return `<span class="${klass}" role="img" aria-label="${label}">${inside}</span>`;
    const {angle, drop, selectable} = position;
    return `<button type="button" aria-label="${label}" aria-pressed="false" class="${klass}" data-card="${c}"
      style="--fan-angle:${angle}deg;--fan-drop:${drop}px" ${selectable ? "" : "disabled"}>${inside}</button>`;
  }
  function renderHand(hand, {selectable, playable, legal}) {
    if (!hand.length) return "";
    const gaps = hand.length - 1;
    const spread = Math.min(gaps * 3, 24);
    const depth = Math.min(gaps * 2, 16);
    const cards = hand.map((c, i) => {
      const offset = gaps ? i * 2 / gaps - 1 : 0;
      const dim = playable && !legal.includes(c) ? "unplayable" : "";
      return card(c, dim, {
        angle: offset * spread / 2,
        drop: offset ** 2 * depth,
        selectable: selectable && (!playable || legal.includes(c))
      });
    });
    const handAction = playable ? button("playCard", "Сыграть")
      : selectable ? "<small>Можно выбрать заранее</small>" : "";
    return `<div class="handhead"><h3 id="handLabel">Твои карты</h3>${handAction}</div>
      <div class="hand" role="group" aria-labelledby="handLabel" style="--hand-gaps:${Math.max(gaps, 1)}">${cards.join("")}</div>`;
  }
  function selectCard(value) {
    selectedCard = value;
    screen.querySelectorAll("[data-card]").forEach(element => {
      element.setAttribute("aria-pressed", String(element.dataset.card === value));
    });
    const play = $("playCard");
    if (!play) return;
    play.disabled = !value;
    play.textContent = value ? `Сыграть ${G.face(value)}${G.symbols[G.suit(value)]}` : "Сыграть";
  }
  function playSelectedCard() {
    const value = selectedCard;
    if (!value) return;
    selectCard(null);
    action("play", value);
  }
  function canSelectBid(table) {
    return table.phase === "bid" && seat !== null && table.bids[seat] === null;
  }
  function wireDecision(table) {
    const phase = table.phase;
    const ownTurn = table.turn === seat;
    if (selectedDecision?.phase !== phase || !(phase === "bid" ? canSelectBid(table) : ownTurn)) selectedDecision = null;
    const confirm = $("confirmDecision");
    if (!confirm) return;
    const trump = phase === "trump";
    const options = [...screen.querySelectorAll(trump ? "[data-suit]" : "[data-bid]")];
    const valueOf = option => trump ? option.dataset.suit : Number(option.dataset.bid);
    function paint() {
      const value = selectedDecision?.value;
      for (const option of options) option.setAttribute("aria-pressed", String(valueOf(option) === value));
      confirm.disabled = !ownTurn || value === undefined;
      if (value === undefined) confirm.textContent = trump ? "Подтвердить козырь" : "Подтвердить ставку";
      else confirm.textContent = trump ? `Подтвердить ${G.symbols[value]} ${G.suitNames[value]}` : `Подтвердить ставку ${value}`;
    }
    for (const option of options) option.onclick = () => {
      const value = valueOf(option);
      selectedDecision = phase === "bid" && selectedDecision?.value === value ? null : {phase, value};
      paint();
    };
    confirm.onclick = () => {
      const value = selectedDecision?.value;
      if (!ownTurn || value === undefined) return;
      selectedDecision = null;
      paint();
      action(phase, value);
    };
    paint();
  }
  const sessionKey = "41-room-v2";
  const invitation = new URLSearchParams(location.search).get("room") || "";
  const validCode = code => /^\d{6}$/.test(code);
  const validToken = token => typeof token === "string" && /^[a-f0-9-]{36}$/.test(token);
  function saveSession(data) {
    try {sessionStorage.setItem(sessionKey, JSON.stringify(data));} catch {}
  }
  function readSession() {
    try {return JSON.parse(sessionStorage.getItem(sessionKey));} catch {return null;}
  }
  function forgetSession() {
    try {sessionStorage.removeItem(sessionKey);} catch {}
  }
  function avatarMarkup(id) {
    if (isPhotoAvatar(id)) return `<img class="avatar avatar-photo" src="${id}" alt="">`;
    const key = avatarId(id);
    return `<span class="avatar avatar-${key}" aria-hidden="true">${avatarIcons[key][0]}</span>`;
  }
  function avatarForSeat(i) {
    return avatarMarkup(ranked || players[i] || state?.pause?.players[i] ? seatAvatars[i] : botAvatars[i]);
  }
  async function makeAvatarPhoto(file) {
    if (file.size > 20 * 1024 * 1024) throw new Error("Выбери фото до 20 МБ.");
    if (file.type === "image/svg+xml") throw new Error("Выбери фотографию в JPG, PNG или другом растровом формате.");
    const url = URL.createObjectURL(file);
    const image = new Image();
    try {
      image.src = url;
      try {await image.decode();} catch {throw new Error("Не удалось открыть фото. Попробуй JPG или PNG.");}
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 72;
      const context = canvas.getContext("2d");
      context.fillStyle = "#173c31";
      context.fillRect(0, 0, 72, 72);
      context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 72, 72);
      for (const quality of [.80, .64, .45]) {
        const photo = canvas.toDataURL("image/jpeg", quality);
        if (isPhotoAvatar(photo)) return photo;
      }
      throw new Error("Не удалось подготовить фото. Попробуй другое изображение.");
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  function setupAvatarPicker() {
    const choices = screen.querySelectorAll("[data-avatar]");
    const input = $("avatarFile"), preview = $("avatarPreview"), caption = $("avatarCaption"), status = $("avatarStatus");
    let request = 0;
    function update() {
      choices.forEach(item => item.setAttribute("aria-pressed", String(item.dataset.avatar === profileAvatar)));
      preview.innerHTML = isPhotoAvatar(profileAvatar) ? avatarMarkup(profileAvatar) : '<span class="avatar photo-placeholder" aria-hidden="true">+</span>';
      caption.textContent = isPhotoAvatar(profileAvatar) ? "Сменить фото" : "Загрузить своё фото";
    }
    function select(value) {
      profileAvatar = value;
      try {localStorage.setItem("41-avatar", value);} catch {}
      update();
    }
    choices.forEach(control => {control.onclick = () => {
      request++;
      status.textContent = "";
      select(control.dataset.avatar);
    };});
    input.onchange = async () => {
      const file = input.files[0];
      input.value = "";
      if (!file) return;
      const selected = ++request;
      const current = () => $("avatarFile") === input && selected === request;
      status.textContent = "Подготавливаем фото…";
      try {
        const photo = await makeAvatarPhoto(file);
        if (current()) {
          select(photo);
          status.textContent = "Фото выбрано.";
        }
      } catch (error) {
        if (current()) status.textContent = error.message;
      }
    };
    update();
  }
  function setup(message = "", code = validCode(invitation) ? invitation : "") {
    clean(); mode = "setup";
    screen.innerHTML = `<section class="panel tables-panel"><h2>${A.enabled ? "Столы" : "С друзьями"}</h2><label>Твоё имя<input id="name" maxlength="16" autocomplete="nickname" value="${esc(nickname)}" placeholder="Игрок"></label>
      <fieldset class="avatar-picker"><legend>Аватарка</legend>${Object.entries(avatarIcons).map(([id,[,label]]) =>
        `<button type="button" data-avatar="${id}" aria-label="${label}">${avatarMarkup(id)}</button>`).join("")}
        <div class="avatar-upload">
          <label class="photo-picker"><input id="avatarFile" type="file" accept="image/*" aria-describedby="avatarStatus">
            <span id="avatarPreview"></span><span id="avatarCaption"></span></label>
          <p id="avatarStatus" class="muted" role="status"></p>
        </div></fieldset>
      ${button("create", A.enabled ? "Открыть стол" : "Создать комнату")}
      <p class="notice" role="status" id="netMsg">${esc(message)}</p><div class="divider"></div>
      ${A.enabled ? `<div class="gamebar"><h3>Открытые столы</h3>${button("reloadTables", "Обновить", "quiet")}</div>
        <div id="tableList" aria-live="polite"><p class="muted">Загружаем столы…</p></div>`
        : `<label>Код комнаты<input id="code" maxlength="6" inputmode="numeric" pattern="[0-9]{6}" placeholder="6 цифр" value="${esc(code)}"></label>
          <div class="actions">${button("join","Войти по коду","secondary")}${button("watch","Смотреть","quiet")}</div>`}</section>`;
    on("create", () => connect(true));
    on("join", () => connect(false));
    on("watch", () => connect(false, true));
    setupAvatarPicker();
    if ($("code")) $("code").onkeydown = e => {if (e.key === "Enter") connect(false);};
    if (A.enabled) {
      const list = $("tableList");
      let pending = false;
      async function refresh(force = false) {
        if (pending || !list.isConnected || document.hidden && !force) return;
        pending = true;
        try {
          const tables = await A.tables();
          if (!list.isConnected) return;
          const signature = JSON.stringify([A.signedIn, tables]);
          if (list.dataset.tables === signature) return;
          list.dataset.tables = signature;
          list.innerHTML = tables.length ? `<ul class="members public-tables">${tables.map(table => {
            const label = {lobby:"Набор игроков", playing:"Партия идёт", ranked:"Рейтинговая партия"}[table.phase];
            const join = table.phase === "ranked" ? A.signedIn : table.seated < 4;
            return `<li><div><strong>Стол ${esc(table.host)}</strong><small>${label} · ${table.seated}/4</small></div>
              <div class="actions">${join ? `<button class="secondary" data-join="${esc(table.room)}">${table.phase === "ranked" ? "Войти" : "Сесть"}</button>` : ""}
              <button class="quiet" data-watch="${esc(table.room)}">Смотреть</button></div></li>`;
          }).join("")}</ul>` : '<p class="muted">Открытых столов пока нет.</p>';
        } catch (error) {
          delete list.dataset.tables;
          list.textContent = error.message;
        } finally {pending = false;}
      }
      list.onclick = event => {
        const target = event.target.closest("button[data-join], button[data-watch]");
        if (target) connect(false, Boolean(target.dataset.watch), target.dataset.join || target.dataset.watch);
      };
      on("reloadTables", () => refresh(true));
      directoryTimer = setInterval(refresh, 5000);
      refresh(true);
    }
  }
  function connect(host, spectator = false, selectedRoom = "") {
    const code = selectedRoom || $("code")?.value.trim() || "";
    if (!host && !validCode(code)) {$("netMsg").textContent = "Введи шесть цифр кода."; return;}
    nickname = $("name").value.trim().slice(0,16) || "Игрок";
    try {localStorage.setItem("41-name", nickname);} catch {}
    const previous = readSession();
    const returning = !host && previous?.mode === "guest" && previous.room === code;
    clearInterval(directoryTimer);
    room = host ? String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000) : code;
    const identity = host ? null : {name:nickname, token:returning ? previous.identity.token : crypto.randomUUID(),
      spectator, watchOnly:spectator, avatar:avatarId(profileAvatar)};
    startNetwork(host, identity, returning);
  }
  function startNetwork(host, identity, returning = false) {
    mode = host ? "host" : "guest";
    players = Array(4).fill(null);
    if (host) {
      seat = hostSeat;
      players[hostSeat] = nickname || "Игрок";
      seatAvatars[hostSeat] = profileAvatar;
      if (A.enabled && !publicTable) {
        const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
        publicTable = {room, key};
      }
    } else {
      identity.voice = false;
      identity.avatar = avatarId(profileAvatar);
    }
    const code = room;
    const roomPhotos = [];
    let photoSentTo = null;
    const fail = (message, closed = false) => {
      if (closed) forgetSession();
      setup(message, code);
    };
    function status(message) {
      if (!host && !ranked && (state || $("roomcode"))) waitingForState = true;
      networkStatus = message;
      if (state) render();
      else if ($("roomcode")) lobby();
      else if ($("netMsg")) $("netMsg").textContent = message;
    }
    screen.innerHTML = `<section class="panel"><h2>Подключение…</h2><p role="status" id="netMsg">${returning ? "Возвращаемся за стол…" : "Связываемся со столом."}</p>${button("cancel","Отмена","secondary")}</section>`;
    on("cancel", () => {forgetSession(); setup("", code);});
    try {
      network = host ? RoomNetwork.host(code, {
        ready() {
          networkStatus = "";
          if (publicTable && !publicTable.timer) {
            publicTable.timer = setInterval(() => publishTable(true), 25000);
            document.addEventListener("visibilitychange", wakePublicTable);
            window.addEventListener("online", wakePublicTable);
          }
          broadcast();
          if (ranked) syncRanked(ranked);
        }, accept, status, fail, call:voice.receive
      }, returning) : RoomNetwork.guest(code, identity, {
        update(message) {
          const avatars = (message.avatars || []).map((avatar, i) => avatar === "photo" ? roomPhotos[i] : avatar);
          const matchId = A.enabled && typeof message.rankedId === "string" ? message.rankedId : null;
          const repaint = waitingForState || revision !== message.revision || seat !== message.seat
            || seating !== message.seating || hostSeat !== message.hostSeat
            || seats.some(i => seatAvatars[i] !== avatars[i])
            || players.some((name, i) => name !== message.players[i])
            || !state || !message.state;
          if (!matchId && seat !== message.seat) {
            selectedCard = null;
            selectedDecision = null;
          }
          if (!matchId) seat = message.seat;
          hostSeat = message.hostSeat ?? 0;
          seating = message.seating ?? "random";
          players = message.players;
          seatAvatars = avatars;
          revision = message.revision;
          voiceRoster = message.voice || [];
          chat = message.chat;
          networkStatus = ""; waitingForState = false;
          identity.spectator = message.seat === null;
          if (message.seat !== null) identity.watchOnly = false;
          saveSession({mode:"guest", room:code, identity});
          if (matchId) {
            const entering = ranked?.id !== matchId;
            connectRanked(matchId, identity.watchOnly === true);
            if (!entering && state) {
              if (repaint) render();
              else {updateSpeech(); refreshVoice();}
            }
          } else {
            stopRanked();
            state = message.state;
            if (state && repaint) render();
            else if (state) {updateSpeech(); refreshVoice();}
            else lobby();
          }
          updateChat();
          shareTicket();
          if (isPhotoAvatar(profileAvatar) && network.id && network.id !== photoSentTo
            && network.send({kind:"avatar-photo", image:profileAvatar})) photoSentTo = network.id;
        },
        photo(index, image) {
          if (seats.includes(index) && isPhotoAvatar(image)) roomPhotos[index] = image;
        },
        status, fail, call:voice.receive
      }, returning);
    } catch {
      fail("Не удалось запустить сетевую игру. Открой сайт в браузере.");
    }
  }
  function wakePublicTable() {
    if (!document.hidden) publishTable(true);
  }
  function publishTable(force = false) {
    const entry = publicTable;
    if (!entry?.timer || !players || entry.pending) return;
    const table = {room:entry.room, key:entry.key, host:players[hostSeat],
      seated:players.filter(Boolean).length, phase:ranked ? "ranked" : game ? "playing" : "lobby"};
    const signature = JSON.stringify(table);
    if (entry.signature === signature && !force) return;
    entry.pending = A.publishTable(table).then(() => {entry.signature = signature;}).catch(() => {})
      .finally(() => {entry.pending = null; if (publicTable === entry && entry.signature === signature) publishTable();});
  }
  function closePublicTable() {
    const entry = publicTable;
    publicTable = null;
    if (!entry?.timer) return;
    clearInterval(entry.timer);
    document.removeEventListener("visibilitychange", wakePublicTable);
    window.removeEventListener("online", wakePublicTable);
    Promise.resolve(entry.pending).then(() => A.closeTable(entry.room, entry.key)).catch(() => {});
  }
  const validTicket = ticket => typeof ticket === "string" && /^[0-9a-f]{64}$/.test(ticket);
  function shareTicket() {
    if (!A.enabled || mode !== "guest" || !network?.id) return;
    const login = A.profile?.login;
    if (ticketLogin !== login) {
      guestTicket = ticketSent = ticketRequest = null;
      ticketLogin = login;
      if (!login) network.ratingTicket(null);
    }
    if (!login) return;
    const link = network, currentRoom = room;
    if (guestTicket) {
      if (ticketSent !== link.id && link.ratingTicket(guestTicket)) ticketSent = link.id;
      return;
    }
    if (ticketRequest) return;
    const pending = A.ticket(currentRoom);
    ticketRequest = pending;
    pending.then(ticket => {
      if (ticketRequest !== pending || network !== link || A.profile?.login !== login) return;
      ticketRequest = null;
      guestTicket = ticket;
      shareTicket();
    }).catch(() => {if (ticketRequest === pending) ticketRequest = null;});
  }
  function checkRankSeat(member, token) {
    if (!ranked || !validTicket(member.ticket) || member.seat !== null || member.watchOnly) return;
    const match = ranked, ticket = member.ticket;
    A.seat(match.id, ticket).then(target => {
      if (connections.get(token) !== member || ranked !== match || member.ticket !== ticket || member.seat !== null
          || !seats.includes(target) || players[target] !== null) return;
      assignSeat(member, token, target);
      broadcast();
    }).catch(() => {});
  }
  function rankTickets() {
    const tickets = Array(4).fill(null);
    for (const member of connections.values()) {
      if (member.seat !== null) tickets[member.seat] = member.ticket;
    }
    return tickets;
  }
  function paintRankLobby() {
    const panel = $("rankLobby");
    if (!panel) return;
    const tickets = mode === "host" ? rankTickets() : [];
    const ready = A.profile && seats.every(i => players[i] && (i === hostSeat || tickets[i]));
    const status = !A.profile ? "Войди в аккаунт, чтобы сыграть на рейтинг."
      : mode === "guest" ? "Рейтинговую партию начинает ведущий, когда все четверо вошли в аккаунты."
      : ready ? "Победа даёт 25 очков рейтинга, поражение снимает 25."
      : "Для рейтинговой партии нужны четыре игрока с аккаунтами.";
    panel.innerHTML = `<p class="muted">${status}</p>
      ${mode === "host" ? `<button id="startRanked" class="secondary" ${!ready || rankStarting ? "disabled" : ""}>
        ${rankStarting ? "Запускаем…" : "Начать рейтинговую партию"}</button>` : ""}
      ${rankStartError ? `<p class="notice" role="status">${esc(rankStartError)}</p>` : ""}`;
    if ($("start")) $("start").disabled = rankStarting;
    if ($("seating")) $("seating").disabled = rankStarting;
    on("startRanked", startRanked);
  }
  async function startRanked() {
    if (mode !== "host" || game || ranked || rankStarting || !A.profile) return;
    const tickets = rankTickets();
    if (!seats.every(i => players[i] && (i === hostSeat || tickets[i]))) return;
    const signature = JSON.stringify([hostSeat, seating, tickets]);
    if (rankStartId?.signature !== signature) {
      rankStartId = {signature, id:crypto.randomUUID(), order:seating === "random" ? G.shuffle(seats) : seats};
    }
    const plan = rankStartId, link = network;
    rankStarting = true;
    rankStartError = "";
    paintRankLobby();
    try {
      const {id} = await A.createMatch({id:plan.id, room, hostSeat:plan.order.indexOf(hostSeat), tickets:plan.order.map(i => tickets[i])});
      if (network !== link || mode !== "host") return;
      applySeatOrder(plan.order);
      rankStarting = false;
      rankStartId = null;
      connectRanked(id, false);
      gameChanged();
    } catch (error) {
      if (network !== link || mode !== "host") return;
      rankStarting = false;
      rankStartError = error.message;
      paintRankLobby();
    }
  }
  function stopRanked() {
    if (!ranked) return;
    clearInterval(ranked.timer);
    document.removeEventListener("visibilitychange", wakeRanked);
    window.removeEventListener("online", wakeRanked);
    ranked = null;
  }
  function wakeRanked() {
    if (!document.hidden && ranked) syncRanked(ranked);
  }
  function connectRanked(id, watch, force = false) {
    if (!force && ranked?.id === id && ranked.watch === watch) return;
    stopRanked();
    state = null;
    selectedCard = selectedDecision = null;
    const match = {id, watch, version:-1, error:""};
    ranked = match;
    match.timer = setInterval(wakeRanked, 1100);
    document.addEventListener("visibilitychange", wakeRanked);
    window.addEventListener("online", wakeRanked);
    paintRanked();
    syncRanked(match);
  }
  function paintRanked() {
    if (state) {render(); return;}
    screen.innerHTML = `<section class="panel"><h2>Рейтинговая партия</h2>
      <p role="status">${esc(ranked.error || "Загружаем стол…")}</p>${button("leave", "Выйти из комнаты", "quiet")}</section>`;
    on("leave", leave);
  }
  function applyRanked(match, result) {
    if (ranked !== match || match.version > result.version) return;
    const changed = match.version !== result.version || match.error || !state;
    match.error = "";
    if (!changed) return;
    if (seat !== result.seat) selectedCard = selectedDecision = null;
    seat = result.seat;
    hostSeat = result.hostSeat;
    match.names = result.players;
    match.version = result.version;
    state = result.state;
    paintRanked();
    if (state.phase === "over") {
      clearInterval(match.timer);
      if (A.signedIn) A.refresh().then(paintAccount).catch(() => {});
    }
  }
  function rankError(match, error) {
    if (ranked !== match || match.error === error.message) return;
    match.error = error.message;
    paintRanked();
    if (error.status === 401 && A.signedIn) {
      A.refresh().then(() => {if (!A.signedIn && ranked === match) accountChanged();}).catch(() => {});
    }
  }
  async function syncRanked(match) {
    if (match.reading || state?.phase === "over") return;
    match.reading = true;
    const version = match.version;
    try {applyRanked(match, await A.match(match.id, match.watch));}
    catch (error) {if (match.version === version) rankError(match, error);}
    finally {match.reading = false;}
  }
  async function rankedMove(type, value) {
    const match = ranked;
    if (!match || match.sending || seat === null || !state) return;
    match.sending = true;
    const version = match.version;
    try {applyRanked(match, await A.move(match.id, {type, value, version}));}
    catch (error) {if (match.version === version) rankError(match, error);}
    finally {match.sending = false;}
  }
  function findSeat(token) {
    return seats.find(i => seatTokens[i] === token && players[i] === null)
      ?? seats.find(i => vacantSeat(i, game) && !seatTokens[i])
      ?? seats.find(i => vacantSeat(i, game))
      ?? null;
  }
  function vacantSeat(i, table) {
    return players[i] === null && !table?.pause?.players[i];
  }
  function claim(member, token) {
    const target = ranked || rankStarting
      ? seats.find(i => seatTokens[i] === token && players[i] === null) ?? null : findSeat(token);
    assignSeat(member, token, target);
  }
  function assignSeat(member, token, target) {
    member.seat = target;
    if (member.seat === null) return;
    seatTokens[member.seat] = token;
    players[member.seat] = member.name;
    seatAvatars[member.seat] = member.avatar;
    if (game?.pause) game.pause.players[member.seat] = member.name;
  }
  function chooseSeat(target, member, token) {
    if (game || ranked || rankStarting || seating !== "choose" || !seats.includes(target) || !vacantSeat(target, null)) return;
    const previous = member ? member.seat : hostSeat;
    if (previous !== null) {
      players[previous] = null;
      seatTokens[previous] = null;
      seatAvatars[previous] = null;
    }
    if (member) {
      member.seat = target;
      players[target] = member.name;
      seatTokens[target] = token;
      seatAvatars[target] = member.avatar;
    } else {
      hostSeat = seat = target;
      players[target] = nickname || "Игрок";
      seatAvatars[target] = profileAvatar;
    }
    broadcast();
  }
  function accept(connection) {
    const token = connection.metadata?.token;
    if (!validToken(token)) {connection.close(); return;}
    const previous = connections.get(token);
    if (!previous && connections.size >= 24) {
      connection.send({kind:"reject", reason:"Комната заполнена."});
      setTimeout(() => connection.close(), 350);
      return;
    }
    previous?.link.stop();
    const name = connection.metadata?.name;
    const member = {name:typeof name === "string" && name.trim().slice(0, 16) || "Игрок", avatar:avatarId(connection.metadata?.avatar),
      seat:previous?.seat ?? null, lastChat:previous?.lastChat || 0, peerId:connection.peer, voice:connection.metadata?.voice === true,
      ticket:validTicket(connection.metadata?.ratingTicket) ? connection.metadata.ratingTicket : null,
      watchOnly:connection.metadata?.watchOnly === true};
    if (member.seat !== null) {
      players[member.seat] = member.name;
      seatAvatars[member.seat] = member.avatar;
    }
    else if (!connection.metadata?.spectator && (game || ranked || seating === "random" || seatTokens.includes(token))) claim(member, token);
    function disconnect(leaving = false) {
      if (connections.get(token) !== member) return;
      connections.delete(token);
      const {seat} = member;
      if (seat !== null) {
        players[seat] = null;
        if (leaving) {
          if (!ranked && !rankStarting) seatTokens[seat] = null;
          seatAvatars[seat] = null;
          if (game?.pause) game.pause.players[seat] = null;
        }
      }
      if (leaving) member.link.stop();
      broadcast();
    }
    member.link = RoomNetwork.watch(connection, message => {
      if (connections.get(token) !== member) return;
      if (message.kind === "leave") disconnect(true);
      else if (message.kind === "rating-ticket") {
        member.ticket = validTicket(message.ticket) ? message.ticket : null;
        paintRankLobby();
        checkRankSeat(member, token);
      }
      else if (message.kind === "avatar-photo" && isPhotoAvatar(message.image) && member.avatar !== message.image) {
        member.avatar = message.image;
        if (member.seat !== null) {
          seatAvatars[member.seat] = member.avatar;
          broadcast();
        }
      }
      else if (message.kind === "voice" && member.seat !== null && typeof message.joined === "boolean") {
        member.voice = message.joined;
        broadcast(false);
      }
      else if (message.kind === "chat" || message.kind === "reaction") {
        if (Date.now() - member.lastChat < 650) return;
        const reaction = message.kind === "reaction";
        if (reaction && (member.seat === null || !reactions.includes(message.text))) return;
        if (addChat(member.name, member.seat, message.text, reaction)) member.lastChat = Date.now();
      } else if (message.kind === "choose-seat") {
        chooseSeat(message.seat, member, token);
        sendRoom(member, message.request);
      } else if (message.kind === "take-seat") {
        if (!ranked && !rankStarting && member.seat === null) {
          claim(member, token);
          broadcast();
        }
        sendRoom(member, message.request);
      } else if (message.kind === "pause-game" && member.seat !== null && typeof message.paused === "boolean") {
        setPaused(member.seat, message.paused);
        sendRoom(member, message.request);
      } else if (message.kind === "sync" || message.kind === "action") {
        if (message.kind === "action" && member.seat !== null && game && message.revision === revision) {
          applyAction(member.seat, message.action);
        }
        sendRoom(member, message.request);
      }
    }, disconnect);
    connections.set(token, member);
    checkRankSeat(member, token);
    broadcast();
  }
  function invite() {
    const url = new URL(location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", room);
    showModal(`<h2>Пригласить друзей</h2><p>Код комнаты <strong>${room}</strong>. Друзья могут занять места ботов в любой момент.</p>
      <p><a id="inviteLink" href="${esc(url.href)}">${esc(url.href)}</a></p>${button("copyInvite","Скопировать ссылку","secondary")}`);
    on("copyInvite", async () => {
      try {
        await navigator.clipboard.writeText(url.href);
        if ($("copyInvite")) $("copyInvite").textContent = "Ссылка скопирована";
      } catch {window.getSelection()?.selectAllChildren($("inviteLink"));}
    });
  }
  function statusMarkup() {
    const message = ranked?.error || networkStatus;
    return message ? `<p class="notice" role="status">${esc(message)}</p>` : "";
  }
  function updateChat() {
    const feed = $("chatFeed");
    if (!feed) return;
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 35;
    feed.innerHTML = chat.length ? chat.map(({name,text}) =>
      `<li><strong>${esc(name)}</strong> ${esc(text)}</li>`).join("") : "<li>Пока сообщений нет.</li>";
    if (atBottom) feed.scrollTop = feed.scrollHeight;
  }
  function addChat(name, from, text, reaction = false) {
    if (typeof text !== "string" || !text.trim()) return false;
    chat = [...chat.slice(-39), {name, seat:from, text:text.trim().slice(0, 240), time:Date.now(), reaction}];
    broadcast(false);
    return true;
  }
  function updateSpeech() {
    clearTimeout(speechTimer);
    const layer = $("speech");
    if (!layer || !state) return;
    const now = Date.now(), latest = new Map();
    for (const entry of chat) {
      if (seats.includes(entry.seat) && entry.name === (players[entry.seat] || displayName(entry.seat)) && entry.time + 5000 > now) {
        latest.set(entry.seat, entry);
      }
    }
    layer.innerHTML = [...latest.values()].map(entry => {
      const position = (entry.seat - (seat ?? hostSeat) + 4) % 4;
      return `<div class="speech speech-${position}${entry.reaction ? " reaction" : ""}">${esc(entry.text)}</div>`;
    }).join("");
    if (latest.size) speechTimer = setTimeout(updateSpeech, Math.max(25, Math.min(...[...latest.values()].map(e => e.time + 5000 - now))));
  }
  function sendReaction(text) {
    if (seat === null || waitingForState) return;
    if (mode === "guest") network.send({kind:"reaction", text});
    else if (Date.now() - (chat.at(-1)?.seat === seat ? chat.at(-1).time : 0) > 650) addChat(players[seat], seat, text, true);
  }
  function openChat() {
    showModal(`<h2>Чат комнаты</h2><ul class="chat-feed" id="chatFeed" role="log"></ul>
      <form class="chat-form" id="chatForm"><input id="chatText" aria-label="Сообщение" maxlength="240" placeholder="Сообщение">
      <button class="secondary">Отправить</button><p id="chatError" class="notice" role="status"></p></form>`);
    updateChat();
    $("chatForm").onsubmit = event => {
      event.preventDefault();
      const input = $("chatText"), message = input.value.trim();
      if (!message) return;
      if (mode === "guest" && (waitingForState || !network.send({kind:"chat", text:message}))) {
        $("chatError").textContent = "Связь восстанавливается. Попробуй отправить чуть позже.";
        return;
      }
      if (mode === "host") addChat(players[hostSeat], hostSeat, message);
      input.value = "";
      $("chatError").textContent = "";
    };
  }
  function roomButtons() {
    if (!room) return "";
    return button("chat", "Чат", "quiet") + (A.enabled ? "" : button("invite", "Пригласить", "quiet"));
  }
  function voicePanel() {
    return room && seat !== null ? '<div id="voiceControls" class="voice-controls"></div>' : "";
  }
  function paintVoice() {
    const panel = $("voiceControls");
    if (!panel) return;
    const signature = JSON.stringify([voice.active, voice.microphoneOn, voice.forcedMute, voice.error]);
    if (panel.dataset.signature === signature) return;
    panel.dataset.signature = signature;
    panel.innerHTML = `<button id="voice" class="quiet" aria-label="${voice.active ? "Выйти из голосового чата" : "Голосовой чат"}"
      aria-pressed="${voice.active}">${voice.active ? "Выйти из голоса" : "Голос"}</button>
      ${voice.active ? `<button id="microphone" class="quiet" aria-pressed="${voice.microphoneOn}">${voice.microphoneOn ? "Микрофон вкл." : "Микрофон выкл."}</button>` : ""}
      ${voice.active && voice.forcedMute ? '<p class="voice-status" role="status">Микрофон на паузе до выбора козыря.</p>' : ""}
      ${voice.error ? `<p class="voice-status notice" role="status">${esc(voice.error)}</p>` : ""}`;
    on("voice", () => {
      if (waitingForState && !voice.active) return;
      const active = voice.active;
      voice.toggle();
      if (active === voice.active) return;
      if (mode === "host") broadcast(false);
      else if (mode === "guest") network.advertiseVoice(voice.active);
    });
    on("microphone", voice.toggleMicrophone);
  }
  function refreshVoice() {
    if (voice.active && seat === null) {
      voice.stop();
      network?.advertiseVoice?.(false);
    }
    const chooser = state?.phase === "trump" ? state.turn : null;
    voice.update(voiceRoster, seat, chooser, waitingForState);
    paintVoice();
  }
  function takeSeatButton() {
    return !ranked && seat === null && (state || seating === "random") && seats.some(i => vacantSeat(i, state))
      ? button("takeSeat", "Занять место") : "";
  }
  function wireRoomButtons() {
    on("chat", openChat);
    on("invite", invite);
    on("takeSeat", () => {if (!waitingForState) network.send({kind:"take-seat"});});
  }
  function displayName(i) {return ranked?.names?.[i] || players[i] || state?.pause?.players[i] || bots[i];}
  function lobby() {
    const seatingChoice = mode === "host" ? `<label>Рассадка<select id="seating">
      <option value="random" ${seating === "random" ? "selected" : ""}>Случайная</option>
      <option value="choose" ${seating === "choose" ? "selected" : ""}>Выбор мест</option></select></label>` : "";
    const seatChoices = players.map((name, i) => {
      const label = `Место ${i + 1}`;
      const desc = !name ? "Бот" : i === seat ? "Ты" : "За столом";
      const choose = seating === "choose" && !name && !waitingForState
        ? `<button data-seat-choice="${i}" class="quiet">Выбрать</button>` : "";
      return `<li><div class="member-profile">${avatarForSeat(i)}<div><small>${label}</small><strong>${esc(name || bots[i])}</strong></div></div>${choose || `<small>${desc}</small>`}</li>`;
    }).join("");
    screen.innerHTML = `<section class="panel"><h2 id="roomcode">${A.enabled ? "Стол " + esc(players[hostSeat] || "") : "Комната"}</h2>
      ${A.enabled ? "" : `<div><p class="muted">Код для друзей</p><span class="roomcode">${room}</span></div>`}
      ${seatingChoice}<p class="muted">${seating === "random" ? "Места распределятся при старте." : "Места 1 и 3 играют против 2 и 4."}</p>
      <ul class="members">${seatChoices}</ul>
      <p class="muted">${mode === "host" ? "Свободные места займут боты. Друзья смогут присоединиться после начала." : "Ждём, когда ведущий начнёт партию."}</p>
      ${statusMarkup()}${mode === "host" ? button("start","Начать партию") : takeSeatButton()}
      ${A.enabled ? '<div class="rank-lobby" id="rankLobby"></div>' : ""}
      <div class="actions">${roomButtons()}${button("leave","Выйти из комнаты","quiet")}</div>${voicePanel()}</section>`;
    on("start", start); on("leave", leave);
    if ($("seating")) $("seating").onchange = event => {seating = event.target.value; broadcast();};
    screen.querySelectorAll("[data-seat-choice]").forEach(control => {
      control.onclick = () => {
        const target = Number(control.dataset.seatChoice);
        if (mode === "host") chooseSeat(target);
        else if (!waitingForState) network.send({kind:"choose-seat", seat:target});
      };
    });
    wireRoomButtons();
    refreshVoice();
    paintRankLobby();
  }
  function applySeatOrder(source) {
    players = source.map(i => players[i]);
    seatTokens = source.map(i => seatTokens[i]);
    seatAvatars = source.map(i => seatAvatars[i]);
    for (const member of connections.values()) {
      if (member.seat !== null) member.seat = source.indexOf(member.seat);
    }
    hostSeat = seat = source.indexOf(hostSeat);
  }
  function start() {
    if (mode === "guest" || ranked || rankStarting) return;
    if (mode === "host" && seating === "random") applySeatOrder(G.shuffle(seats));
    game = G.deal(null);
    gameChanged();
  }
  function gameChanged() {
    revision++;
    broadcast();
  }
  function applyAction(player, action) {
    if (!G.act(game, player, action)) return;
    if (action.type === "trump") game.trumpBy = displayName(player);
    gameChanged();
  }
  function mayResume(player, pause) {
    return player === hostSeat || player === pause.seat;
  }
  function setPaused(player, paused) {
    if (!game || !players[player] || Boolean(game.pause) === paused) return;
    if (!paused && !mayResume(player, game.pause)) return;
    game.pause = paused ? {seat:player, name:players[player], players:[...players]} : null;
    gameChanged();
  }
  function requestPause(paused) {
    if (waitingForState || seat === null) return;
    if (ranked) rankedMove(paused ? "pause" : "resume");
    else if (mode === "guest") network.send({kind:"pause-game", paused});
    else setPaused(seat, paused);
  }
  function sendRoom(member, ack) {
    member.sentPhotos ??= [];
    const avatars = seatAvatars.map((avatar, i) => {
      if (!isPhotoAvatar(avatar)) {
        member.sentPhotos[i] = null;
        return avatar;
      }
      if (member.sentPhotos[i] !== avatar && member.link.send({kind:"avatar-photo", seat:i, image:avatar})) {
        member.sentPhotos[i] = avatar;
      }
      return "photo";
    });
    member.link.send({kind:"room", seat:member.seat, hostSeat, seating, players:[...players], avatars, revision, chat,
      state:game ? G.view(game, member.seat) : null, voice:member.seat === null ? [] : voiceRoster,
      rankedId:ranked?.id, resync:true, ack:Number.isSafeInteger(ack) ? ack : undefined});
  }
  function broadcast(paint = true) {
    if (mode === "host") {
      voiceRoster = [...connections.values()].filter(member => member.voice && member.seat !== null)
        .map(member => ({id:member.peerId, seat:member.seat}));
      if (voice.active && network?.id) voiceRoster.push({id:network.id, seat:hostSeat});
      saveSession({mode:"host", room, game, seatTokens, seatAvatars, revision, chat, hostSeat, seating,
        rankedId:ranked?.id, tableKey:publicTable?.key, name:players[hostSeat]});
      publishTable();
    }
    if (mode === "solo") saveSession({mode:"solo", game, revision, name:players[0]});
    for (const member of connections.values()) sendRoom(member);
    updateChat();
    if (!paint) {updateSpeech(); refreshVoice(); return;}
    if (ranked) {paintRanked(); return;}
    if (!game) {lobby(); return;}
    state = G.view(game,seat); render();
    scheduleTurn();
  }
  function scheduleTurn() {
    if (game.pause) {
      clearTimeout(timer?.id);
      timer = null;
      return;
    }
    const scheduled = game;
    const scheduledRevision = revision;
    if (timer?.game === scheduled && timer.revision === revision && timer.bot === (players[game.turn] === null)) return;
    clearTimeout(timer?.id);
    const bot = players[game.turn] === null;
    const collect = game.phase === "trick";
    if (!collect && !(bot && ["trump","bid","play"].includes(game.phase))) {timer = null; return;}
    const id = setTimeout(() => {
      timer = null;
      if (collect) {
        G.collect(game, seats.map(displayName));
        gameChanged();
      } else applyAction(game.turn, G.bot(game));
    }, collect ? 1300 : 620);
    timer = {id, game:scheduled, revision:scheduledRevision, bot};
  }
  function action(type,value) {
    if (state?.pause) return;
    if (ranked) {rankedMove(type, value); return;}
    if (mode === "guest") {
      if (!waitingForState && seat !== null) network.send({kind:"action", revision, action:{type,value}});
      return;
    }
    applyAction(seat, {type,value});
  }
  function scoreTable() {
    return `<table class="scores"><thead><tr><th>Игрок</th><th>Ставка</th><th>Взятки</th><th>Очки</th></tr></thead><tbody>${players.map((_,i) =>
      `<tr><td>${esc(displayName(i))}${i === seat ? " · ты" : ""}</td><td>${state.bids[i] ?? "—"}</td><td>${state.tricks[i]}</td><td>${state.scores[i]}${state.delta.length ? ` (${state.delta[i] > 0 ? "+" : ""}${state.delta[i]})` : ""}</td></tr>`).join("")}</tbody></table>`;
  }
  function scoreHistory() {
    const history = state.history || [];
    if (!history.length) return "<h3>История счёта</h3><p>Счёт появится после первой сыгранной раздачи.</p>";
    return `<h3>История счёта</h3>${[...history].reverse().map(round =>
      `<details class="score-round"><summary>Раздача ${round.number}</summary><table class="scores">
      <thead><tr><th>Игрок</th><th>Ставка</th><th>Взято</th><th>За раздачу</th><th>Итого</th></tr></thead><tbody>${seats.map(i =>
      `<tr><td>${esc(round.names?.[i] || displayName(i))}</td><td>${round.bids[i]}</td><td>${round.tricks[i]}</td>
      <td>${round.delta[i] > 0 ? "+" : ""}${round.delta[i]}</td><td>${round.scores[i]}</td></tr>`).join("")}</tbody></table></details>`).join("")}`;
  }
  function playingPhase(table) {
    return !table.pause && ["trump", "bid", "play"].includes(table.phase);
  }
  function trumpBadge(table) {
    const s = table.trump;
    const player = s ? table.trumpBy || displayName((table.dealer + 1) % 4) : "";
    return `<div class="trump trump-badge${s ? " chosen" : ""}${s === "h" || s === "d" ? " red" : ""}">
      ${s ? `<span class="trump-symbol" aria-hidden="true">${G.symbols[s]}</span>` : ""}
      <div class="trump-copy"><span>Козырь</span><strong>${s ? G.suitNames[s] : "Выбирают"}</strong>
      ${player ? `<small title="${esc(player)}">${esc(player)}</small>` : ""}</div></div>`;
  }
  function controls() {
    const g = state, mine = g.turn === seat && !waitingForState;
    const selectingBid = canSelectBid(g) && !waitingForState;
    if (g.pause) {
      const canResume = !waitingForState && mayResume(seat, g.pause);
      const details = canResume ? "Карты и ход сохранены. Можно свернуть вкладку." : `Паузу включил игрок ${esc(g.pause.name)}.`;
      return `<div><h3 role="status">Перекур</h3><p>${details}</p></div>
        <div class="choices">${canResume ? button("resumeGame", "Продолжить") : ""}${waitingForState ? "" : takeSeatButton()}</div>`;
    }
    let title, detail = "", choices = "";
    if (g.phase === "trump") {
      title = mine ? "Выбери козырь" : `${displayName(g.turn)} выбирает козырь`;
      if (mine) choices = G.suits.map(s => `<button class="chip" data-suit="${s}"><b>${G.symbols[s]}</b>${G.suitNames[s]}</button>`).join("");
    } else if (g.phase === "bid") {
      title = mine ? "Сделай ставку" : `${displayName(g.turn)} делает ставку`;
      if (selectingBid) {
        const minimum = G.minBid(g.scores[seat]);
        detail = mine ? `Минимальная ставка — ${minimum}` : "Можно выбрать свою ставку заранее.";
        choices = Array.from({length:14-minimum},(_,i) => `<button class="chip" data-bid="${i+minimum}">${i+minimum}</button>`).join("");
      }
    } else if (g.phase === "play") {
      title = mine ? "Твой ход" : `Ходит ${displayName(g.turn)}`;
      if (mine) detail = g.trick.length ? `Масть хода — ${G.suitNames[G.suit(g.trick[0].card)].toLowerCase()}` : "Выбирай любую карту";
    } else if (g.phase === "trick") title = `Взятку ${mine ? "берёшь ты" : "берёт " + displayName(g.turn)}`;
    else {
      title = g.phase === "redeal" ? "Пересдача" : g.phase === "over" ? (g.winningTeam === seat % 2 ? "Ваша пара победила!" : "Победила пара соперников") : "Раздача окончена";
      detail = g.phase === "redeal" ? "Общая стоимость ставок меньше 11." : "Результаты игроков в таблице счёта.";
      if (ranked) {
        if (g.phase === "over") {
          title = seat === null ? `Победили ${displayName(g.winningTeam)} и ${displayName(g.winningTeam + 2)}` : title;
          detail = "Рейтинг обновлён.";
          if (mode === "host") choices = button("advance", "Вернуться в комнату");
        } else if (seat !== null) choices = button("advance", "Следующая раздача");
      } else if (mode !== "guest") choices = button("advance", g.phase === "over" ? "Новая партия" : "Следующая раздача");
      else detail += " Продолжает ведущий.";
    }
    if (selectingBid || (mine && g.phase === "trump")) {
      const label = g.phase === "trump" ? "Козырная масть" : "Размер ставки";
      choices = `<div class="decision-panel"><div class="choices" role="group" aria-label="${label}">${choices}</div>
        <button type="button" class="primary" id="confirmDecision" disabled></button></div>`;
    }
    return `<div><h3 role="status">${esc(title)}</h3>${detail ? `<p>${esc(detail)}</p>` : ""}</div><div class="choices">${choices}${waitingForState ? "" : takeSeatButton()}</div>`;
  }
  function render() {
    const g = state, relative = i => (i - (seat ?? hostSeat) + 4) % 4;
    const inPlay = g.phase === "play" || g.phase === "trick";
    const selectable = inPlay && !g.pause && !waitingForState;
    const playable = selectable && g.phase === "play" && g.turn === seat;
    const legal = playable ? G.legal(g.hand, g.trick) : g.hand;
    if (!inPlay || !legal.includes(selectedCard)) selectedCard = null;
    GameSound.update(g, seat, playingPhase(g) && !waitingForState && g.turn === seat);
    const hand = seat === null ? "" : renderHand(g.hand, {selectable, playable, legal});
    const pauseButton = seat !== null && "pause" in g && g.phase !== "over" && !g.pause && !waitingForState
      ? button("pauseGame", "Перекур", "quiet") : "";
    screen.innerHTML = `<section><div class="gamebar"><div><h2>Раздача ${g.number}</h2><small>${ranked ? "Рейтинговая партия" : room ? "Стол" : "Игра с ботами"}${seat === null ? " · Зритель" : ""}</small></div><div class="actions">${roomButtons()}${button("score","Счёт","quiet")}${pauseButton}</div></div>
      ${statusMarkup()}
      <div class="felt">${trumpBadge(g)}${players.map((_,i) => {
        const bot = !ranked && vacantSeat(i, g);
        const away = players[i] === null && !bot;
        const role = seat === null ? (bot ? "Бот" : "Игрок") : i === seat ? "Твоя рука"
          : (relative(i) === 2 ? "Напарник" : "Соперник") + (bot ? " · бот" : "");
        const acting = i === g.turn && playingPhase(g);
        return `<div class="seat s${relative(i)}${acting ? " active" : ""}"${acting ? ' aria-current="true"' : ""}>
          <div class="seat-person">${avatarForSeat(i)}<strong>${esc(i === seat ? "Ты" : displayName(i))}</strong></div>
          <small>${role}${away ? " · отошёл" : ""}</small><small>Ставка ${g.bids[i] ?? "—"} · Взято ${g.tricks[i]}</small>
          ${acting ? `<span class="turn-badge">${i === seat ? "Твой ход" : "Ходит"}</span>` : ""}</div>`;
      }).join("")}
      <div class="middle">${g.trick.map(p => card(p.card,`trickcard t${relative(p.seat)}`)).join("")}</div>
      <div id="speech" class="speech-layer" aria-hidden="true"></div></div>
      ${room && seat !== null ? `<div class="game-social"><div class="quick-reactions" role="group" aria-label="Быстрые эмоции">
        ${reactions.map(text => `<button data-reaction="${text}" class="quiet">${text}</button>`).join("")}</div>${voicePanel()}</div>` : ""}
      <div class="controls${g.pause ? " paused" : ""}">${controls()}</div>${["result","over"].includes(g.phase) ? scoreTable() : ""}${hand}</section>`;
    on("score", () => showModal(`<h2>Счёт партии</h2>${scoreTable()}<div class="score-history">${scoreHistory()}</div>
      ${mode === "guest" && room ? button("syncGame", "Обновить стол", "quiet") : ""}`));
    on("syncGame", () => {dialog.close(); network.send({kind:"sync"});});
    on("pauseGame", () => requestPause(true));
    on("resumeGame", () => requestPause(false));
    on("advance", () => {
      if (ranked) {
        if (state.phase !== "over") {rankedMove("advance"); return;}
        if (mode === "host") {
          stopRanked();
          state = null;
          gameChanged();
        }
        return;
      }
      if (game.pause) return;
      if (game.phase === "over") {start(); return;}
      game = G.deal(game);
      gameChanged();
    });
    wireRoomButtons();
    updateSpeech();
    refreshVoice();
    screen.querySelectorAll("[data-reaction]").forEach(control => control.onclick = () => sendReaction(control.dataset.reaction));
    wireDecision(g);
    selectCard(selectedCard);
    on("playCard", playSelectedCard);
    screen.querySelectorAll("[data-card]:enabled").forEach(b => b.onclick = () => {
      const value = b.dataset.card;
      selectCard(value === selectedCard ? null : value);
    });
  }
  const previous = readSession();
  if (previous?.mode === "solo" && previous.game && !validCode(invitation)) {
    mode = "solo";
    game = previous.game;
    players = [previous.name, null, null, null];
    seatAvatars[0] = profileAvatar;
    revision = previous.revision;
    broadcast();
  } else if (previous && validCode(previous.room) && (!validCode(invitation) || previous.room === invitation)) {
    room = previous.room;
    if (previous.mode === "host") {
      game = previous.game;
      seatTokens = previous.seatTokens;
      seatAvatars = previous.seatAvatars ?? [];
      revision = previous.revision;
      chat = previous.chat;
      hostSeat = previous.hostSeat ?? 0;
      seating = previous.seating ?? "random";
      nickname = previous.name;
      if (A.enabled && validTicket(previous.tableKey)) publicTable = {room, key:previous.tableKey};
      startNetwork(true, null, true);
      if (A.enabled && previous.rankedId) connectRanked(previous.rankedId, false);
    } else if (previous.mode === "guest" && validToken(previous.identity?.token)) {
      startNetwork(false, previous.identity, true);
    } else if (validCode(invitation)) setup();
    else home();
  } else if (validCode(invitation)) setup();
  else home();
  paintAccount();
  if (A.enabled && A.signedIn) A.refresh().then(() => {paintAccount(); shareTicket();}).catch(() => {});
})();
