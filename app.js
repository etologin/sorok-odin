"use strict";
(function main() {
  "use strict";
  const G = FortyOne, screen = document.querySelector("#screen"), dialog = document.querySelector("#modal");
  const $ = id => document.getElementById(id);
  const esc = str => String(str).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const button = (id, label, cls = "primary") => `<button class="${cls}" id="${id}">${label}</button>`;
  const on = (id, fn) => { if ($(id)) $(id).onclick = fn; };
  const bots = ["Алия", "Лев", "Мира", "Тимур"];
  let mode = "home", peer, hostLink, connections = new Map(), players, game, state, seat = 0;
  let room = "", nickname = "", revision = 0, timer, netTimer;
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
    clearTimeout(timer); clearTimeout(netTimer);
    const old = peer;
    peer = null; hostLink = null; connections.clear();
    if (old) old.destroy();
    game = null; state = null; room = ""; mode = "home"; seat = 0; revision = 0;
  }
  function home(message = "") {
    clean();
    screen.innerHTML = `<section class="home"><div class="homecopy">
      <div class="motif" aria-hidden="true">♠ ♥ ♣ ♦</div><h1>Сорок <br>один</h1>
      <p>Парная карточная игра до 41 очка. Собери друзей за одним столом.</p>
      <div class="actions">${button("friends","Играть с друзьями")}${button("practice","Сыграть с ботами","secondary")}</div>
      </div><div class="art" aria-hidden="true"><div class="orbit"></div>${card("s13","hero-card back")}${card("h14","hero-card front")}</div></section>`;
    on("practice", () => {mode = "solo"; players = [nickname || "Игрок", null, null, null]; start();});
    on("friends", () => setup());
    if (message) showModal(`<h2>Комната закрыта</h2><p>${esc(message)}</p>`);
  }
  function leave() {
    if (mode === "home") return;
    if (!game && !peer && mode !== "guest") {home(); return;}
    showModal(`<h2>Выйти из игры?</h2><p>${mode === "host" ? "Комната закроется для всех игроков." : "Текущая партия на этом устройстве завершится."}</p><br>${button("exitGame","Выйти","secondary")}`);
    on("exitGame", () => {dialog.close(); home();});
  }
  on("brand", e => {e.preventDefault(); leave();});
  function card(c, cls, playable = null) {
    const s = G.suit(c), f = G.face(c), symbol = G.symbols[s];
    const klass = `playing ${s === "h" || s === "d" ? "red" : ""} ${cls}`;
    const label = `${({"В":"Валет","Д":"Дама","К":"Король","Т":"Туз"}[f] || f)}, ${G.suitNames[s]}`;
    const inside = `<span class="corner">${f}<i>${symbol}</i></span><span class="pip">${symbol}</span><span class="corner flip">${f}<i>${symbol}</i></span>`;
    return playable === null ? `<span class="${klass}" role="img" aria-label="${label}">${inside}</span>` :
      `<button aria-label="${label}" class="${klass}" data-card="${c}" ${playable ? "" : "disabled"}>${inside}</button>`;
  }
  function setup(message = "", code = "") {
    clean(); mode = "setup";
    screen.innerHTML = `<section class="panel"><h2>С друзьями</h2><label>Твоё имя<input id="name" maxlength="16" autocomplete="nickname" value="${esc(nickname)}" placeholder="Игрок"></label>
      ${button("create","Создать комнату")}<div class="divider"></div><label>Код комнаты<input id="code" maxlength="6" inputmode="numeric" pattern="[0-9]{6}" placeholder="6 цифр" value="${esc(code)}"></label>
      ${button("join","Войти по коду","secondary")}<p class="notice" role="status" id="netMsg">${esc(message)}</p></section>`;
    on("create", () => connect(true));
    on("join", () => connect(false));
    $("code").onkeydown = e => {if (e.key === "Enter") connect(false);};
  }
  function connect(host) {
    const code = $("code").value.trim();
    if (!host && !/^\d{6}$/.test(code)) {$("netMsg").textContent = "Введи шесть цифр кода."; return;}
    nickname = $("name").value.trim().slice(0,16) || "Игрок";
    try {localStorage.setItem("41-name",nickname);} catch {}
    if (!window.Peer) {$("netMsg").textContent = "Не удалось загрузить модуль связи. Обнови страницу."; return;}
    room = host ? String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000) : code;
    mode = host ? "host" : "guest"; players = [nickname,null,null,null];
    const prefix = "sorok-odin-etologin-v1-";
    let p;
    try { p = new Peer(host ? prefix + room : undefined, {secure:true}); }
    catch { setup("Этот браузер не поддерживает подключение. Попробуй другой браузер.", code); return; }
    peer = p;
    const fail = msg => { if (peer === p) setup(msg, code); };
    screen.innerHTML = `<section class="panel"><h2>Подключение…</h2><p>Связываемся со столом.</p>${button("cancel","Отмена","secondary")}</section>`;
    on("cancel", () => setup());
    netTimer = setTimeout(() => fail("Время подключения истекло. Проверь сеть и код комнаты."), 22000);
    p.on("error", e => {
      if (peer !== p) return;
      if (host && (game || mode === "host" && $("roomcode")) && e.type === "peer-unavailable") return;
      fail(({"peer-unavailable":"Комната не найдена. Проверь код и попроси ведущего открыть стол.",
        "unavailable-id":"Этот код уже занят. Создай комнату ещё раз."})[e.type] || "Связь с комнатой прервалась. Проверь интернет и попробуй снова.");
    });
    p.on("connection", conn => {if (peer === p && host) accept(conn, p); else conn.close();});
    p.on("open", () => {
      if (peer !== p) return;
      if (host) {clearTimeout(netTimer); lobby(); return;}
      const conn = p.connect(prefix + room, {reliable:true, metadata:{name:nickname}});
      hostLink = conn;
      conn.on("data", msg => {
        if (peer !== p || !msg) return;
        if (msg.kind === "reject") {fail(msg.reason); return;}
        if (msg.kind !== "lobby" && msg.kind !== "game") return;
        clearTimeout(netTimer);
        seat = msg.seat; players = msg.players;
        if (msg.kind === "lobby") lobby();
        else { revision = msg.revision; state = msg.state; render(); }
      });
      conn.on("close", () => {if (peer === p) home("Ведущий покинул стол или соединение потеряно.");});
      conn.on("error", () => fail("Не удалось соединиться с ведущим. Попробуй другую сеть."));
    });
  }
  function accept(conn, p) {
    let assigned = -1;
    conn.on("open", () => {
      if (peer !== p) return;
      assigned = game ? -1 : [2,1,3].find(i => !connections.has(i)) ?? -1;
      if (assigned < 0) {
        conn.send({kind:"reject",reason: game ? "Партия уже началась." : "Все четыре места заняты."});
        setTimeout(() => conn.close(), 350); return;
      }
      connections.set(assigned,conn);
      players[assigned] = String(conn.metadata?.name || "Игрок").trim().slice(0,16) || "Игрок";
      broadcast();
    });
    conn.on("data", msg => {
      if (peer !== p || connections.get(assigned) !== conn || !game || msg?.revision !== revision) return;
      if (G.act(game, assigned, msg.action)) broadcast();
    });
    const disconnect = () => {
      if (peer !== p || connections.get(assigned) !== conn) return;
      connections.delete(assigned); players[assigned] = null;
      broadcast();
    };
    conn.on("close", disconnect); conn.on("error", disconnect);
  }
  function displayName(i) {return players[i] || bots[i];}
  function lobby() {
    screen.innerHTML = `<section class="panel"><h2>Комната</h2><div><p class="muted">Код для друзей</p><span id="roomcode" class="roomcode">${room}</span></div>
      <ul class="members">${players.map((name, i) => `<li><strong>${esc(name || bots[i])}</strong><small>${!name ? "Бот" : i === seat ? "Ты" : "За столом"}</small></li>`).join("")}</ul>
      <p class="muted">${mode === "host" ? "Начинай, когда друзья подключатся. Свободные места займут боты. Держи вкладку ведущего открытой." : "Ждём, когда ведущий начнёт партию."}</p>
      ${mode === "host" ? button("start","Начать партию") : ""}${button("leave","Выйти из комнаты","quiet")}</section>`;
    on("start", start); on("leave", leave);
  }
  function start() {if (mode === "guest") return; game = G.deal(null); broadcast();}
  function broadcast() {
    clearTimeout(timer); revision++;
    for (const [s, conn] of connections) {
      if (conn.open) conn.send({kind:game ? "game" : "lobby",seat:s,players:[...players],revision,state:game ? G.view(game,s) : null});
    }
    if (!game) {lobby(); return;}
    state = G.view(game,0); render();
    if (game.phase === "trick") timer = setTimeout(() => {G.collect(game); broadcast();}, 1300);
    else if (["trump","bid","play"].includes(game.phase) && players[game.turn] === null) {
      timer = setTimeout(() => {G.act(game,game.turn,G.bot(game)); broadcast();}, 620);
    }
  }
  function action(type,value) {
    if (mode === "guest") {if (hostLink?.open) hostLink.send({revision,action:{type,value}}); return;}
    if (G.act(game,seat,{type,value})) broadcast();
  }
  function scoreTable() {
    return `<table class="scores"><thead><tr><th>Игрок</th><th>Заявка</th><th>Взятки</th><th>Очки</th></tr></thead><tbody>${players.map((_,i) =>
      `<tr><td>${esc(displayName(i))}${i === seat ? " · ты" : ""}</td><td>${state.bids[i] ?? "—"}</td><td>${state.tricks[i]}</td><td>${state.scores[i]}${state.delta.length ? ` (${state.delta[i] > 0 ? "+" : ""}${state.delta[i]})` : ""}</td></tr>`).join("")}</tbody></table>`;
  }
  function controls() {
    const g = state, mine = g.turn === seat;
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
    return `<div><h3 role="status">${esc(title)}</h3>${detail ? `<p>${esc(detail)}</p>` : ""}</div><div class="choices">${choices}</div>`;
  }
  function render() {
    const g = state, relative = i => (i - seat + 4) % 4, playable = g.phase === "play" && g.turn === seat;
    const legal = G.legal(g.hand,g.trick);
    screen.innerHTML = `<section><div class="gamebar"><div><h2>Раздача ${g.number}</h2><small>${room ? "Комната " + room : "Игра с ботами"} · Козырь ${g.trump ? `${G.symbols[g.trump]} ${G.suitNames[g.trump]}` : "не выбран"}</small></div>${button("score","Счёт","quiet")}</div>
      <div class="felt">${players.map((_,i) => `<div class="seat s${relative(i)} ${i === g.turn ? "active" : ""}"><span class="stack" aria-hidden="true">▧▧▧</span><strong>${esc(i === seat ? "Ты" : displayName(i))}</strong><small>${i === seat ? "Твоя рука" : relative(i) === 2 ? "Напарник" : "Соперник"}${players[i] === null ? " · бот" : ""}</small><small>${g.tricks[i]} / ${g.bids[i] ?? "—"}</small></div>`).join("")}
      <div class="middle">${g.trick.map(p => card(p.card,`trickcard t${relative(p.seat)}`)).join("")}</div></div>
      <div class="controls">${controls()}</div>${["result","over"].includes(g.phase) ? scoreTable() : ""}
      <div class="handhead"><h3>Твои карты</h3><small>Взятки / заявка: ${g.tricks[seat]} / ${g.bids[seat] ?? "—"}</small></div>
      <div class="hand">${g.hand.map(c => card(c, playable && !legal.includes(c) ? "unplayable" : "",playable && legal.includes(c))).join("")}</div></section>`;
    on("score", () => showModal(`<h2>Счёт партии</h2>${scoreTable()}`));
    on("advance", () => {game = G.deal(game.phase === "over" ? null : game); broadcast();});
    screen.querySelectorAll("[data-suit]").forEach(b => b.onclick = () => action("trump",b.dataset.suit));
    screen.querySelectorAll("[data-bid]").forEach(b => b.onclick = () => action("bid", Number(b.dataset.bid)));
    screen.querySelectorAll("[data-card]:enabled").forEach(b => b.onclick = () => action("play",b.dataset.card));
  }
  home();
})();
