"use strict";
(function main() {
  "use strict";
  const G = FortyOne, screen = document.querySelector("#screen"), dialog = document.querySelector("#modal");
  const $ = id => document.getElementById(id);
  const esc = str => String(str).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const button = (id, label, cls = "primary") => `<button class="${cls}" id="${id}">${label}</button>`;
  const on = (id, fn) => { if ($(id)) $(id).onclick = fn; };
  const bots = ["Алия", "Лев", "Мира", "Тимур"];
  const guestSeats = [2, 1, 3];
  const connections = new Map();
  let mode = "home", network, players, game, state, seat = 0;
  let room = "", nickname = "", revision = 0, timer, networkStatus = "", waitingForState = false;
  let seatTokens = [], chat = [], selectedCard = null;
  try { nickname = localStorage.getItem("41-name") || ""; } catch {}
  function showModal(content) {
    $("modalBody").innerHTML = content;
    if (!dialog.open) dialog.showModal();
  }
  on("closeModal", () => dialog.close());
  on("rules", () => showModal(`<h2>Правила игры</h2><ol>
    <li>Четверо играют парами. Напарник сидит напротив. У каждого свой счёт.</li>
    <li>Каждый получает 13 карт. Старшинство от двойки до туза. Сосед слева от раздающего смотрит всю руку, выбирает козырь, первым делает заявку и первым ходит. Очередь идёт по часовой стрелке.</li>
    <li>Заявка от 2 до 13 взяток. Стоимость заявок 2–6 равна числу взяток, 7–9 умножается на 2, 10–13 — на 3. При общей стоимости меньше 11 пересдаёт следующий игрок.</li>
    <li>Ходи в масть первой карты. Если такой масти нет, выбирай любую карту. Берёт старший козырь или старшая карта масти хода. Победитель взятки ходит следующим.</li>
    <li>Взял не меньше заявки — прибавь её стоимость, недобрал — вычти. Лишние взятки дополнительных очков не дают.</li>
    <li>Пара побеждает, когда у одного 41 очко или больше, а у напарника счёт выше нуля. При одновременной победе сравниваются суммы пар. Если равны, играется ещё одна раздача.</li></ol>`));
  function clean() {
    clearTimeout(timer?.id);
    timer = null;
    const old = network;
    network = null;
    for (const member of connections.values()) member.link.stop();
    connections.clear();
    old?.stop();
    game = null; state = null; room = ""; mode = "home"; seat = 0; revision = 0;
    seatTokens = []; chat = []; selectedCard = null; networkStatus = ""; waitingForState = false;
  }
  function home(message = "") {
    clean();
    screen.innerHTML = `<section class="home"><div class="homecopy">
      <div class="motif" aria-hidden="true">${G.suits.map(s => G.symbols[s]).join(" ")}</div><h1>Сорок <br>один</h1>
      <p>Парная карточная игра до 41 очка. Собери друзей за одним столом.</p>
      <div class="actions">${button("friends","Играть с друзьями")}${button("practice","Сыграть с ботами","secondary")}</div>
      </div><div class="art" aria-hidden="true"><div class="orbit"></div>${card("s13","hero-card back")}${card("h14","hero-card front")}</div></section>`;
    on("practice", () => {mode = "solo"; players = [nickname || "Игрок", null, null, null]; start();});
    on("friends", () => setup());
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
    const {angle, drop, playable} = position;
    return `<button type="button" aria-label="${label}" aria-pressed="false" class="${klass}" data-card="${c}"
      style="--fan-angle:${angle}deg;--fan-drop:${drop}px" ${playable ? "" : "disabled"}>${inside}</button>`;
  }
  function renderHand(hand, playable, legal) {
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
        playable: playable && legal.includes(c)
      });
    });
    return `<div class="handhead"><h3 id="handLabel">Твои карты</h3>${playable ? button("playCard", "Сыграть") : ""}</div>
      <div class="hand" role="group" aria-labelledby="handLabel" style="--hand-gaps:${Math.max(gaps, 1)}">${cards.join("")}</div>`;
  }
  function selectCard(value) {
    selectedCard = value;
    screen.querySelectorAll("[data-card]:enabled").forEach(element => {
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
  function setup(message = "", code = validCode(invitation) ? invitation : "") {
    clean(); mode = "setup";
    screen.innerHTML = `<section class="panel"><h2>С друзьями</h2><label>Твоё имя<input id="name" maxlength="16" autocomplete="nickname" value="${esc(nickname)}" placeholder="Игрок"></label>
      ${button("create","Создать комнату")}<div class="divider"></div><label>Код комнаты<input id="code" maxlength="6" inputmode="numeric" pattern="[0-9]{6}" placeholder="6 цифр" value="${esc(code)}"></label>
      <div class="actions">${button("join","Войти по коду","secondary")}${button("watch","Смотреть","quiet")}</div>
      <p class="notice" role="status" id="netMsg">${esc(message)}</p></section>`;
    on("create", () => connect(true));
    on("join", () => connect(false));
    on("watch", () => connect(false, true));
    $("code").onkeydown = e => {if (e.key === "Enter") connect(false);};
  }
  function connect(host, spectator = false) {
    const code = $("code").value.trim();
    if (!host && !validCode(code)) {$("netMsg").textContent = "Введи шесть цифр кода."; return;}
    nickname = $("name").value.trim().slice(0,16) || "Игрок";
    try {localStorage.setItem("41-name", nickname);} catch {}
    const previous = readSession();
    const returning = !host && previous?.mode === "guest" && previous.room === code;
    room = host ? String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000) : code;
    const identity = host ? null : {name:nickname, token:returning ? previous.identity.token : crypto.randomUUID(), spectator};
    startNetwork(host, identity, returning);
  }
  function startNetwork(host, identity, returning = false) {
    mode = host ? "host" : "guest";
    players = [nickname || "Игрок", null, null, null];
    const code = room;
    const fail = (message, closed = false) => {
      if (closed) forgetSession();
      setup(message, code);
    };
    function status(message) {
      if (!host && (state || $("roomcode"))) waitingForState = true;
      networkStatus = message;
      if (state) render();
      else if ($("roomcode")) lobby();
      else $("netMsg").textContent = message;
    }
    screen.innerHTML = `<section class="panel"><h2>Подключение…</h2><p role="status" id="netMsg">${returning ? "Возвращаемся за стол…" : "Связываемся со столом."}</p>${button("cancel","Отмена","secondary")}</section>`;
    on("cancel", () => {forgetSession(); setup("", code);});
    try {
      network = host ? RoomNetwork.host(code, {
        ready() {networkStatus = ""; broadcast();}, accept, status, fail
      }, returning) : RoomNetwork.guest(code, identity, {
        update(message) {
          seat = message.seat;
          players = message.players;
          revision = message.revision;
          state = message.state;
          chat = message.chat;
          networkStatus = ""; waitingForState = false;
          identity.spectator = seat === null;
          saveSession({mode:"guest", room:code, identity});
          if (state) render();
          else lobby();
          updateChat();
        }, status, fail
      }, returning);
    } catch {
      fail("Не удалось запустить сетевую игру. Открой сайт в браузере.");
    }
  }
  function findSeat(token) {
    return guestSeats.find(i => seatTokens[i] === token && players[i] === null)
      ?? guestSeats.find(i => vacantSeat(i, game) && !seatTokens[i])
      ?? guestSeats.find(i => vacantSeat(i, game))
      ?? null;
  }
  function vacantSeat(i, table) {
    return players[i] === null && !table?.pause?.players[i];
  }
  function claim(member, token) {
    member.seat = findSeat(token);
    if (member.seat === null) return;
    seatTokens[member.seat] = token;
    players[member.seat] = member.name;
    if (game?.pause) game.pause.players[member.seat] = member.name;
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
    const member = {name:typeof name === "string" && name.trim().slice(0, 16) || "Игрок", seat:previous?.seat ?? null, lastChat:previous?.lastChat || 0};
    if (member.seat !== null) players[member.seat] = member.name;
    else if (!connection.metadata?.spectator) claim(member, token);
    function disconnect(leaving = false) {
      if (connections.get(token) !== member) return;
      connections.delete(token);
      const {seat} = member;
      if (seat !== null) {
        players[seat] = null;
        if (leaving) {
          seatTokens[seat] = null;
          if (game?.pause) game.pause.players[seat] = null;
        }
      }
      if (leaving) member.link.stop();
      broadcast();
    }
    member.link = RoomNetwork.watch(connection, message => {
      if (connections.get(token) !== member) return;
      if (message.kind === "leave") disconnect(true);
      else if (message.kind === "chat" && Date.now() - member.lastChat >= 1000 && addChat(member.name, message.text)) {
        member.lastChat = Date.now();
      } else if (message.kind === "take-seat" && member.seat === null) {
        claim(member, token);
        broadcast();
      } else if (message.kind === "pause-game" && member.seat !== null && typeof message.paused === "boolean") {
        setPaused(member.seat, message.paused);
      } else if (message.kind === "action" && member.seat !== null && game && message.revision === revision) {
        applyAction(member.seat, message.action);
      }
    }, disconnect);
    connections.set(token, member);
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
    return networkStatus ? `<p class="notice" role="status">${esc(networkStatus)}</p>` : "";
  }
  function updateChat() {
    const feed = $("chatFeed");
    if (!feed) return;
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 35;
    feed.innerHTML = chat.length ? chat.map(({name,text}) =>
      `<li><strong>${esc(name)}</strong> ${esc(text)}</li>`).join("") : "<li>Пока сообщений нет.</li>";
    if (atBottom) feed.scrollTop = feed.scrollHeight;
  }
  function addChat(name, text) {
    if (typeof text !== "string" || !text.trim()) return false;
    chat = [...chat.slice(-39), {name, text:text.trim().slice(0, 240)}];
    broadcast();
    return true;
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
      if (mode === "host") addChat(players[0], message);
      input.value = "";
      $("chatError").textContent = "";
    };
  }
  function roomButtons() {
    if (!room) return "";
    return button("chat", "Чат", "quiet") + button("invite", "Пригласить", "quiet");
  }
  function takeSeatButton() {
    return seat === null && guestSeats.some(i => vacantSeat(i, state))
      ? button("takeSeat", "Занять место") : "";
  }
  function wireRoomButtons() {
    on("chat", openChat);
    on("invite", invite);
    on("takeSeat", () => {if (!waitingForState) network.send({kind:"take-seat"});});
  }
  function displayName(i) {return players[i] || state?.pause?.players[i] || bots[i];}
  function lobby() {
    screen.innerHTML = `<section class="panel"><h2>Комната</h2><div><p class="muted">Код для друзей</p><span id="roomcode" class="roomcode">${room}</span></div>
      <ul class="members">${players.map((name, i) => `<li><strong>${esc(name || bots[i])}</strong><small>${!name ? "Бот" : i === seat ? "Ты" : "За столом"}</small></li>`).join("")}</ul>
      <p class="muted">${mode === "host" ? "Свободные места займут боты. Друзья смогут присоединиться после начала." : "Ждём, когда ведущий начнёт партию."}</p>
      ${statusMarkup()}${mode === "host" ? button("start","Начать партию") : takeSeatButton()}
      <div class="actions">${roomButtons()}${button("leave","Выйти из комнаты","quiet")}</div></section>`;
    on("start", start); on("leave", leave);
    wireRoomButtons();
  }
  function start() {if (mode === "guest") return; game = G.deal(null); gameChanged();}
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
    return player === 0 || player === pause.seat;
  }
  function setPaused(player, paused) {
    if (!game || !players[player] || Boolean(game.pause) === paused) return;
    if (!paused && !mayResume(player, game.pause)) return;
    game.pause = paused ? {seat:player, name:players[player], players:[...players]} : null;
    gameChanged();
  }
  function requestPause(paused) {
    if (waitingForState || seat === null) return;
    if (mode === "guest") network.send({kind:"pause-game", paused});
    else setPaused(seat, paused);
  }
  function broadcast() {
    if (mode === "host") saveSession({mode:"host", room, game, seatTokens, revision, chat, name:players[0]});
    if (mode === "solo") saveSession({mode:"solo", game, revision, name:players[0]});
    for (const member of connections.values()) {
      member.link.send({kind:"room", seat:member.seat, players:[...players], revision, chat,
        state:game ? G.view(game,member.seat) : null});
    }
    updateChat();
    if (!game) {lobby(); return;}
    state = G.view(game,0); render();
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
        G.collect(game);
        gameChanged();
      } else applyAction(game.turn, G.bot(game));
    }, collect ? 1300 : 620);
    timer = {id, game:scheduled, revision:scheduledRevision, bot};
  }
  function action(type,value) {
    if (state?.pause) return;
    if (mode === "guest") {
      if (!waitingForState && seat !== null) network.send({kind:"action", revision, action:{type,value}});
      return;
    }
    applyAction(seat, {type,value});
  }
  function scoreTable() {
    return `<table class="scores"><thead><tr><th>Игрок</th><th>Заявка</th><th>Взятки</th><th>Очки</th></tr></thead><tbody>${players.map((_,i) =>
      `<tr><td>${esc(displayName(i))}${i === seat ? " · ты" : ""}</td><td>${state.bids[i] ?? "—"}</td><td>${state.tricks[i]}</td><td>${state.scores[i]}${state.delta.length ? ` (${state.delta[i] > 0 ? "+" : ""}${state.delta[i]})` : ""}</td></tr>`).join("")}</tbody></table>`;
  }
  function controls() {
    const g = state, mine = g.turn === seat && !waitingForState;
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
      title = mine ? "Сколько взяток возьмёшь?" : `${displayName(g.turn)} делает заявку`;
      if (mine) choices = Array.from({length:12},(_,i) => `<button class="chip" data-bid="${i+2}">${i+2}</button>`).join("");
    } else if (g.phase === "play") {
      title = mine ? "Твой ход" : `Ходит ${displayName(g.turn)}`;
      if (mine) detail = g.trick.length ? `Масть хода — ${G.suitNames[G.suit(g.trick[0].card)].toLowerCase()}` : "Выбирай любую карту";
    } else if (g.phase === "trick") title = `Взятку ${mine ? "берёшь ты" : "берёт " + displayName(g.turn)}`;
    else {
      title = g.phase === "redeal" ? "Пересдача" : g.phase === "over" ? (g.winningTeam === seat % 2 ? "Ваша пара победила!" : "Победила пара соперников") : "Раздача окончена";
      detail = g.phase === "redeal" ? "Общая стоимость заявок меньше 11." : "Результаты игроков в таблице счёта.";
      if (mode !== "guest") choices = button("advance", g.phase === "over" ? "Новая партия" : "Следующая раздача");
      else detail += " Продолжает ведущий.";
    }
    return `<div><h3 role="status">${esc(title)}</h3>${detail ? `<p>${esc(detail)}</p>` : ""}</div><div class="choices">${choices}${waitingForState ? "" : takeSeatButton()}</div>`;
  }
  function render() {
    const g = state, relative = i => (i - (seat ?? 0) + 4) % 4;
    const playable = !g.pause && g.phase === "play" && g.turn === seat && !waitingForState;
    const legal = G.legal(g.hand,g.trick);
    const trump = g.trump ? `${G.symbols[g.trump]} ${G.suitNames[g.trump]} · ${esc(g.trumpBy || displayName((g.dealer + 1) % 4))}` : "не выбран";
    const hand = seat === null ? "" : renderHand(g.hand, playable, legal);
    const pauseButton = seat !== null && "pause" in g && !g.pause && !waitingForState
      ? button("pauseGame", "Перекур", "quiet") : "";
    screen.innerHTML = `<section><div class="gamebar"><div><h2>Раздача ${g.number}</h2><small>${room ? "Комната " + room : "Игра с ботами"}${seat === null ? " · Зритель" : ""}</small></div><div class="actions">${roomButtons()}${button("score","Счёт","quiet")}${pauseButton}</div></div>
      ${statusMarkup()}<div class="trump">Козырь <strong>${trump}</strong></div>
      <div class="felt">${players.map((_,i) => {
        const bot = vacantSeat(i, g);
        const away = players[i] === null && !bot;
        const role = seat === null ? (bot ? "Бот" : "Игрок") : i === seat ? "Твоя рука"
          : (relative(i) === 2 ? "Напарник" : "Соперник") + (bot ? " · бот" : "");
        return `<div class="seat s${relative(i)} ${i === g.turn && !g.pause ? "active" : ""}"><span class="stack" aria-hidden="true">▧▧▧</span><strong>${esc(i === seat ? "Ты" : displayName(i))}</strong><small>${role}${away ? " · отошёл" : ""}</small><small>Заявка ${g.bids[i] ?? "—"} · Взято ${g.tricks[i]}</small></div>`;
      }).join("")}
      <div class="middle">${g.trick.map(p => card(p.card,`trickcard t${relative(p.seat)}`)).join("")}</div></div>
      <div class="controls${g.pause ? " paused" : ""}">${controls()}</div>${["result","over"].includes(g.phase) ? scoreTable() : ""}${hand}</section>`;
    on("score", () => showModal(`<h2>Счёт партии</h2>${scoreTable()}`));
    on("pauseGame", () => requestPause(true));
    on("resumeGame", () => requestPause(false));
    on("advance", () => {
      if (game.pause) return;
      game = G.deal(game.phase === "over" ? null : game);
      gameChanged();
    });
    wireRoomButtons();
    screen.querySelectorAll("[data-suit]").forEach(b => b.onclick = () => action("trump",b.dataset.suit));
    screen.querySelectorAll("[data-bid]").forEach(b => b.onclick = () => action("bid", Number(b.dataset.bid)));
    selectCard(playable && legal.includes(selectedCard) ? selectedCard : null);
    on("playCard", playSelectedCard);
    screen.querySelectorAll("[data-card]:enabled").forEach(b => b.onclick = () => {
      const value = b.dataset.card;
      if (value === selectedCard) playSelectedCard();
      else selectCard(value);
    });
  }
  const previous = readSession();
  if (previous?.mode === "solo" && previous.game && !validCode(invitation)) {
    mode = "solo";
    game = previous.game;
    players = [previous.name, null, null, null];
    revision = previous.revision;
    broadcast();
  } else if (previous && validCode(previous.room) && (!validCode(invitation) || previous.room === invitation)) {
    room = previous.room;
    if (previous.mode === "host") {
      game = previous.game;
      seatTokens = previous.seatTokens;
      revision = previous.revision;
      chat = previous.chat;
      nickname = previous.name;
      startNetwork(true, null, true);
    } else if (previous.mode === "guest" && validToken(previous.identity?.token)) {
      startNetwork(false, previous.identity, true);
    } else if (validCode(invitation)) setup();
    else home();
  } else if (validCode(invitation)) setup();
  else home();
})();
