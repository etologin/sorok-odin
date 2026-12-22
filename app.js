"use strict";
(function main() {
  "use strict";
  const G = FortyOne, screen = document.querySelector("#screen"), dialog = document.querySelector("#modal");
  const A = RoomAccounts;
  const $ = id => document.getElementById(id);
  const viewport = $("gameViewport");
  const trickDisplay = TrickDisplay.create(G, () => {
    if (!screen.querySelector(".game-screen")) return;
    if (state) render();
    else lobby();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) trickDisplay.suspend();
    else trickDisplay.painted();
  });
  const esc = str => String(str).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const button = (id, label, cls = "primary") => `<button class="${cls}" id="${id}">${label}</button>`;
  const on = (id, fn) => { if ($(id)) $(id).onclick = fn; };
  const bots = ["Алия", "Лев", "Мира", "Тимур"];
  const seats = [0, 1, 2, 3];
  const seatReconnectGrace = 50000;
  const diceFaces = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
  const reactions = RoomReactions;
  const reactionSlots = "[data-avatar-reaction], #spectatorReaction";
  const reactionQueues = new Map(), seenReactions = new Set();
  let reactionSessionStart;
  const reactionPicker = TableReactionPicker.create({escape:esc, face:reactionFace, send:sendReaction,
    present:showModal, manageStickers:() => openStickers("personal")});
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
  let seatTokens = [], chat = [], chatClock, selectedCard = null, selectedDecision = null, hostSeat = 0, seating = "random", speechTimer;
  let skipConfirmation = false, selectionRound, automaticTurn;
  let profileAvatar = "fox", seatAvatars = [];
  let voiceRoster = [], watchers = [], seatNames = [], awayUntil = [];
  let botsEnabled = true, reseating = false, seatSwap = null, cardPreview = null, effectTimer, seatExpiryTimer;
  let matchClockTimer, legacyFirstSeen;
  let ranked, rankStarting = false, rankStartId, rankStartError = "";
  let ticketRequest, guestTicket, ticketLogin, ticketSent;
  let ticketAccepted, roomAccountTimer, profileRequest, nextProfileCheck = 0;
  let nextTicketCheck = 0, refreshTicketAt = 0, accountSeats = [];
  let publicTable, directoryTimer;
  let tournamentView, tournamentId;
  let serverInfo;
  let notificationRoom, noticeTimer, announcementTimer, lastAnnouncement, notifyStartAt = 0, sendingCall = false;
  let resultsView, refreshingProfile = false, profileRefreshQueued = false;
  const managesTable = () => serverInfo ? serverInfo.manages : mode === "host";
  const playerName = () => A.profile?.name || nickname || A.profile?.login || "Игрок";
  const playerAvatar = () => A.profile?.avatar || profileAvatar;
  const voice = RoomVoice.create({
    id: () => network?.id,
    call: (id, stream) => network?.call(id, stream)
  }, voiceChanged, paintSpeaking);
  try {
    nickname = localStorage.getItem("41-name") || "";
    skipConfirmation = localStorage.getItem("41-skip-confirmation") === "1";
    const savedAvatar = localStorage.getItem("41-avatar");
    profileAvatar = isPhotoAvatar(savedAvatar) ? savedAvatar : avatarId(savedAvatar);
  } catch {}
  function showModal(content) {
    resultsView = null;
    $("modalBody").innerHTML = content;
    if (!dialog.open) dialog.showModal();
  }
  on("closeModal", () => dialog.close());
  const resultsControls = `<div class="actions">${button("refreshResults", "Обновить", "quiet")}</div>
    <p id="resultsStatus" class="notice" role="status"></p>`;
  function watchResults(scope, load, paint) {
    const control = $("refreshResults"), status = $("resultsStatus");
    let queued = false;
    const visible = () => dialog.open && control.isConnected;
    async function refresh() {
      if (!visible()) return;
      if (control.disabled) {queued = true; return;}
      control.disabled = true;
      status.textContent = "Обновляем…";
      try {
        const result = await load();
        if (visible()) {paint(result); status.textContent = "";}
      } catch (error) {if (visible()) status.textContent = error.message;}
      finally {
        control.disabled = false;
        if (queued) {queued = false; refresh();}
      }
    }
    control.onclick = refresh;
    resultsView = {scope, refresh};
    refresh();
  }
  function openLeaders(tournament = false) {
    const eloRules = `<details class="stats-rules"><summary>Как начисляются очки</summary>
      <p>Сравниваются средние рейтинги двух пар перед начислением. При равных рейтингах каждый победитель получает 25 очков. За каждые 40 очков разницы победа над более сильной парой приносит на очко больше, над более слабой — на очко меньше.</p>
      <p>Например, при средних рейтингах 1000 и 1400 победа первой пары приносит каждому по 35 очков, победа второй — по 15. С каждого соперника снимается столько же. Изменение округляется до ближайшего целого, минимум за победу — 1 очко. Личный рейтинг может опуститься до нуля.</p></details>`;
    showModal(`<h2>${tournament ? "Турнирный рейтинг" : "Рейтинг Эло"}</h2>${tournament ? "" : eloRules}${resultsControls}<div id="leaderboard"></div>`);
    const content = $("leaderboard");
    watchResults(tournament ? "tournament" : "rating", tournament ? A.tournamentLeaders : A.leaders, players => {
      if (!players.length) {
        content.textContent = tournament ? "Здесь появятся игроки после первого турнира с распределением мест."
          : "Здесь появятся игроки после первой рейтинговой партии.";
        return;
      }
      content.innerHTML = `<table class="scores leaderboard"><thead><tr><th>Место</th><th>Игрок</th><th>${tournament ? "Очки" : "Эло"}</th><th>${tournament ? "Титулы" : "Победы"}</th></tr></thead>
        <tbody>${players.map((player, i) => `<tr${player.login === A.profile?.login ? ' class="my-rating"' : ""}><td>${i+1}</td>
        <td>${esc(player.name || player.login)}</td><td>${player.rating}</td><td>${player.wins}</td></tr>`).join("")}</tbody></table>`;
    });
  }
  function openMatchHistory({playerId, name, back = openAccount} = {}) {
    const own = !playerId;
    showModal(`<button id="historyBack" class="quiet" type="button">${own ? "← В аккаунт" : "← В профиль"}</button>
      <h2 class="match-history-title">${own ? "Мои рейтинговые партии" : "Рейтинговые партии"}</h2>
      ${own ? "" : `<p class="muted">${esc(name)}</p>`}
      <ol id="matchHistory" class="match-history"></ol>
      <p id="historyStatus" class="notice" role="status"></p>
      <button id="moreMatches" class="secondary" type="button" hidden>Показать ещё</button>`);
    const list = $("matchHistory"), status = $("historyStatus"), more = $("moreMatches");
    const login = A.profile?.login;
    const clock = new Intl.DateTimeFormat("ru-RU", {dateStyle:"medium", timeStyle:"short"});
    const day = new Intl.DateTimeFormat("ru-RU", {dateStyle:"medium", timeZone:"UTC"});
    let after = null;
    on("historyBack", () => back());
    function row(match) {
      const fullTime = Number.isFinite(match.playedAt);
      const date = fullTime ? new Date(match.playedAt) : new Date(match.playedOn + "T00:00:00Z");
      const when = Number.isFinite(date.getTime())
        ? `<time datetime="${fullTime ? date.toISOString() : date.toISOString().slice(0,10)}">${(fullTime ? clock : day).format(date)}</time>`
        : '<small>Дата не сохранена</small>';
      const rating = Number.isFinite(match.delta)
        ? `<span>Рейтинг <strong class="rating-change" data-direction="${Math.sign(match.delta)}">${signedRating(match.delta)}</strong></span>`
        : '<small>Изменение рейтинга не сохранено</small>';
      const winners = '<span class="history-winners">Победители</span>';
      return `<li class="match-history-item"><div class="history-heading"><strong class="match-outcome">${match.won ? "Победа" : "Поражение"}</strong>${when}</div>
        <dl><div><dt>${own ? "Твоя пара" : "Пара игрока"} ${match.won ? winners : ""}</dt><dd>${own ? "Ты" : esc(name)} и ${esc(match.partner)}</dd></div>
        <div><dt>Соперники ${match.won ? "" : winners}</dt><dd>${match.opponents.map(esc).join(" и ")}</dd></div></dl>
        <div class="history-rating">${rating}</div></li>`;
    }
    const visible = () => list.isConnected && dialog.open && (!own || A.profile?.login === login);
    async function load() {
      if (more.disabled) return;
      more.disabled = true;
      status.textContent = "Загружаем партии…";
      try {
        const page = await A.matchHistory(after, playerId);
        if (!visible()) return;
        list.insertAdjacentHTML("beforeend", page.matches.map(row).join(""));
        after = page.next;
        more.hidden = !after;
        more.textContent = "Показать ещё";
        status.textContent = list.childElementCount ? "" : own ? "У тебя пока нет завершённых рейтинговых партий."
          : "У игрока пока нет завершённых рейтинговых партий.";
      } catch (error) {
        if (!visible()) return;
        status.textContent = error.message;
        more.textContent = "Повторить";
        more.hidden = false;
      } finally {more.disabled = false;}
    }
    more.onclick = load;
    load();
  }
  function openStatistics(login) {
    showModal(`<h2>Статистика игроков</h2><div class="stats-nav" role="group" aria-label="Вид статистики">
      <button id="showPlayers" class="secondary" aria-pressed="true">Игроки</button>
      <button id="showPairs" class="secondary" aria-pressed="false">Связки</button></div>
      ${resultsControls}<div id="playerStats"></div><div id="pairStats" hidden></div>`);
    const panel = $("playerStats");
    const pairPanel = $("pairStats");
    function selectView(pairs) {
      panel.hidden = pairs;
      pairPanel.hidden = !pairs;
      $("showPlayers").setAttribute("aria-pressed", String(!pairs));
      $("showPairs").setAttribute("aria-pressed", String(pairs));
    }
    on("showPlayers", () => selectView(false));
    on("showPairs", () => selectView(true));
    const points = new Intl.NumberFormat("ru-RU", {maximumFractionDigits:1});
    const format = value => value === null ? "—" : points.format(value);
    const titles = {rat:"Крысиный король", sniper:"Слепой снайпер", curry:"Стэф Карри", cuts:"Мозгоёб",
      champion:"Чемпион", loser:"Лузер", gambler:"Везунчик-лудоман", veteran:"Ветеран", jeweler:"Сашенька ювелир",
      first11:"Сын маминой подруги", first12:"Рандом клатч", first13:"Бог рандома"};
    const cutPercent = new Intl.NumberFormat("ru-RU", {style:"percent", maximumFractionDigits:1});
    const rate = value => Number.isFinite(value) ? cutPercent.format(value) : "—";
    function paintPairs(pairs) {
      if (!pairs.length) {
        pairPanel.textContent = "Связки появятся после первой завершённой рейтинговой партии.";
        return;
      }
      const filter = $("pairMember")?.value;
      const members = new Map(pairs.flatMap(pair => pair.players.map(p => [p.login, p.name])));
      const options = [...members].sort((a, b) => a[1].localeCompare(b[1], "ru"));
      pairPanel.innerHTML = `<label class="stats-picker">Участник связки
        <select id="pairMember"><option value="">Все игроки</option>${options.map(([login, name]) =>
          `<option value="${esc(login)}">${esc(name)}</option>`).join("")}</select></label>
        <table class="scores pair-stats"><caption>Завершённые рейтинговые партии</caption>
          <thead><tr><th scope="col">Пара</th><th scope="col">Игры</th><th scope="col">Победы</th><th scope="col">% побед</th></tr></thead>
          <tbody></tbody></table>`;
      const member = $("pairMember"), body = pairPanel.querySelector("tbody");
      if (members.has(filter)) member.value = filter;
      function rows() {
        const matches = member.value ? pairs.filter(pair => pair.players.some(p => p.login === member.value)) : pairs;
        body.innerHTML = matches.map(pair => `<tr><th scope="row">${pair.players.map(p => esc(p.name)).join(" + ")}</th>
          <td>${points.format(pair.games)}</td><td>${points.format(pair.wins)}</td><td>${rate(pair.winRate)}</td></tr>`).join("");
      }
      member.onchange = rows;
      rows();
    }
    watchResults("statistics", A.statistics, ({players, rules, pairs = []}) => {
      paintPairs(pairs);
      if (!players.length) {
        panel.textContent = "Статистика появится после первой рейтинговой раздачи.";
        return;
      }
      const selected = $("statsPlayer")?.value ?? login ?? A.profile?.login;
      if (login && !players.some(player => player.login === login)) {
        panel.textContent = "Статистика этого игрока появится после первой рейтинговой раздачи.";
        return;
      }
      const expanded = panel.querySelector(".stats-rules")?.open;
      const awardsOpen = panel.querySelector(".stats-awards")?.open;
      const awards = Object.entries(titles).flatMap(([id, title]) => players.filter(player => player.titles.includes(id))
        .map(player => `<tr><th scope="row">${title}</th><td>${esc(player.name)}</td></tr>`)).join("");
      panel.innerHTML = `<p class="muted stats-scope">Рейтинговые раздачи и турниры</p><label class="stats-picker">Игрок
        <select id="statsPlayer">${players.map(player => `<option value="${esc(player.login)}">${esc(player.name)}</option>`).join("")}</select></label>
        <div id="statsSummary" aria-live="polite"></div>
        <details class="stats-awards"${awardsOpen ? " open" : ""}><summary>Таблица званий</summary>
          ${awards ? `<table class="scores"><thead><tr><th>Звание</th><th>Игрок</th></tr></thead><tbody>${awards}</tbody></table>` : '<p>Званий пока нет.</p>'}
        </details>
        <details class="stats-rules"${expanded ? " open" : ""}><summary>Как считаются звания</summary>
          <p>Для званий по процентам нужно от ${rules.percentGames ?? 10} завершённых рейтинговых игр. При равенстве сравнительное звание ждёт единоличного лидера.</p>
          <p>Звания за средние ставки и взятки считаются от ${rules.minimumRounds} раздач.</p>
          <ul>
            <li><strong>${titles.rat}</strong> в среднем берёт минимум на ${format(rules.ratGap)} взятку больше своей ставки.</li>
            <li><strong>${titles.sniper}</strong> при чужом козыре ставит в среднем минимум на ${format(rules.sniperGap)} выше, чем при своём. Нужно хотя бы по ${rules.minimumTrumpRounds} раздачи со своим и чужим козырем.</li>
            <li><strong>${titles.curry}</strong> держит самую высокую среднюю ставку среди игроков с достаточным числом раздач. При равенстве звание ждёт единоличного лидера.</li>
            <li>Для звания <strong>${titles.cuts}</strong> нужны ${rules.percentGames} завершённых рейтинговых партий с записью срезов в каждой сыгранной раздаче. Звание получает игрок с самым высоким процентом срезов по этим партиям. Один срез — это ход, которым ты перебил ведущую карту соперника. Процент равен числу срезов, делённому на число твоих ходов при лидирующем сопернике.</li>
            <li><strong>${titles.champion}</strong> и <strong>${titles.loser}</strong> получают лидеры по проценту побед и поражений соответственно.</li>
            <li><strong>${titles.gambler}</strong> выполнил больше всех ставок от 7 взяток.</li>
            <li><strong>${titles.veteran}</strong> сыграл больше всех раздач в рейтинговых играх.</li>
            <li><strong>${titles.jeweler}</strong> выполнил самый высокий процент своих ставок.</li>
            <li><strong>${titles.first11}</strong>, <strong>${titles.first12}</strong> и <strong>${titles.first13}</strong> получают первые игроки, взявшие свои ставки в 11, 12 и 13 взяток соответственно.</li>
          </ul>
        </details>`;
      const select = $("statsPlayer");
      if (players.some(player => player.login === selected)) select.value = selected;
      const item = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
      const paint = () => {
        const player = players[select.selectedIndex];
        $("statsSummary").innerHTML = `${player.titles.length ? `<ul class="stats-titles" aria-label="Звания">${player.titles.map(title => `<li>${titles[title]}</li>`).join("")}</ul>` : ""}
          <dl class="stats-values">
            ${item("Средняя ставка", format(player.bid))}
            ${item("Средние взятки", format(player.tricks))}
            ${item("Выполнение ставки", rate(player.metBid))}
            ${item("Раздачи", points.format(player.rounds))}
            ${item("Срезы по всем записям", `${Number.isFinite(player.cutRate) ? `${cutPercent.format(player.cutRate)} · ${points.format(player.cuts)} из ${points.format(player.cutChances)}` : "—"}
              <small class="cut-coverage">Раздач с записью — ${points.format(player.cutRounds ?? 0)}${player.rounds >= player.cutRounds ? ` из ${points.format(player.rounds)}` : ""}${Number.isInteger(player.cutGames) ? `<br>Партий с записью — ${points.format(player.cutGames)}` : ""}</small>`)}
            ${Number.isInteger(player.titleCutGames) ? item("Срезы для звания", `${Number.isFinite(player.titleCutRate) ? `${rate(player.titleCutRate)} · ${points.format(player.titleCuts)} из ${points.format(player.titleCutChances)}` : "—"}
              <small class="cut-coverage">Полных рейтинговых партий — ${points.format(player.titleCutGames)}${player.titleCutGames < rules.percentGames ? ` из ${rules.percentGames} для допуска` : ""}</small>`) : ""}
            ${item("Рейтинговые игры", points.format(player.games ?? 0))}
            ${item("Победы", rate(player.winRate))}
            ${item("Поражения", rate(player.lossRate))}
            ${item("Выполненные ставки 7+", points.format(player.highBids ?? 0))}
            ${item("Рейтинговые раздачи", points.format(player.rankedRounds ?? 0))}
            ${item(`Ставка при своём козыре · ${player.ownRounds}`, format(player.ownBid))}
            ${item(`Ставка при чужом козыре · ${player.otherRounds}`, format(player.otherBid))}
          </dl>`;
      };
      select.onchange = paint;
      paint();
    });
  }
  function accountResults(profile) {
    return `<div><dt>Рейтинг Эло</dt><dd>${profile.rating}</dd></div><div><dt>Победы</dt><dd>${profile.wins}</dd></div>
      <div><dt>Поражения</dt><dd>${profile.losses}</dd></div>${profile.place ? `<div><dt>Место</dt><dd>${profile.place}</dd></div>` : ""}`;
  }
  function openSeatProfile(i) {
    if (i === seat && A.profile) {
      openAccount();
      refreshAccountOverview();
      return;
    }
    const id = (serverInfo?.playerIds ?? ranked?.playerIds)?.[i];
    openPlayerProfile(id, displayName(i), seatAvatars[i]);
  }
  function openPlayerProfile(id, name, avatar) {
    const title = (name, avatar) => `<div class="account-player">${avatarMarkup(avatar)}<h2>${esc(name)}</h2></div>`;
    const heading = title(name, avatar);
    if (!id) {
      showModal(`${heading}<p class="muted">Игрок за столом</p>`);
      return;
    }
    showModal(`<div id="seatProfileDetails">${heading}</div>${resultsControls}`);
    watchResults("profile", () => A.playerProfile(id), profile => {
      const name = profile.name || profile.login;
      $("seatProfileDetails").innerHTML = `${title(name, profile.avatar)}
        <dl class="account-stats">${accountResults(profile)}</dl>
        <div class="actions">${button("seatProfileMatches","История партий","secondary")}
          ${button("seatProfileStats","Статистика и звания","secondary")}</div>`;
      on("seatProfileMatches", () => openMatchHistory({playerId:id, name, back:() => openPlayerProfile(id, name, profile.avatar)}));
      on("seatProfileStats", () => openStatistics(profile.login));
    });
  }
  screen.addEventListener("click", event => {
    const control = event.target.closest("[data-seat-profile]");
    if (control) openSeatProfile(Number(control.dataset.seatProfile));
  });
  function paintAccount() {
    const control = $("account");
    control.hidden = !A.enabled;
    control.setAttribute("aria-label", A.profile ? "Аккаунт " + playerName() : "Аккаунт");
    const overview = $("accountResults");
    if (overview && A.profile) overview.innerHTML = accountResults(A.profile);
    paintRankLobby();
  }
  function accountChanged() {
    paintAccount();
    paintTableProfile();
    reactionPicker.refreshStickers();
    tournamentView?.refresh();
    if (network?.cloud) network.send({kind:"account"});
    if (mode === "guest") shareTicket();
    if (mode === "host" && network?.id) broadcast(false);
    if (ranked) {
      state = null;
      connectRanked(ranked.id, ranked.watch, true);
    }
  }
  function openAccount(register = false, notice = "") {
    const profile = A.profile;
    if (profile) {
      const playing = ranked && seat !== null && state?.phase !== "over";
      showModal(`<div class="account-player">${avatarMarkup(playerAvatar())}<div><h2>${esc(playerName())}</h2>
        <small>Логин · ${esc(profile.login)}</small></div></div><dl id="accountResults" class="account-stats">${accountResults(profile)}</dl>
        <div class="actions">${button("profileSettings", "Изменить имя и аватарку", "secondary")}
          ${button("profileLeaders", "Рейтинг игроков", "secondary")}
          ${button("profileMatches", "История партий", "secondary")}
          ${button("profileStatistics", "Статистика игроков", "secondary")}
          ${button("profileStickers", "Мой набор стикеров", "secondary")}
          ${button("refreshProfileStats", "Обновить", "quiet")}
          ${playing ? "" : button("signOut", "Выйти из аккаунта", "quiet")}</div><p class="notice" id="accountError" role="status">${esc(notice)}</p>`);
      on("profileSettings", openProfileSettings);
      on("profileLeaders", () => openLeaders());
      on("profileMatches", () => openMatchHistory());
      on("profileStatistics", () => openStatistics());
      on("profileStickers", () => openStickers("personal"));
      on("refreshProfileStats", refreshAccountOverview);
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
  function openProfileSettings() {
    showModal(`<h2>Настройки профиля</h2><form id="profileForm" class="account-form">
      <label>Игровое имя<input name="name" autocomplete="nickname" required maxlength="16" value="${esc(playerName())}"></label>
      ${avatarPicker("accountAvatar")}
      <p id="profileStatus" class="notice" role="status"></p>
      <div class="actions"><button type="submit" class="primary">Сохранить</button>
        <button type="button" class="quiet" id="cancelProfile">Назад</button></div></form>`);
    const form = $("profileForm"), status = $("profileStatus"), cancel = $("cancelProfile");
    const submit = form.querySelector('[type="submit"]'), picker = form.querySelector("fieldset");
    let avatar = playerAvatar();
    setupAvatarPicker(form, "accountAvatar", avatar, value => {avatar = value;}, pending => {submit.disabled = pending;});
    cancel.onclick = () => openAccount();
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = cancel.disabled = picker.disabled = true;
      const name = form.elements.name;
      name.readOnly = true;
      status.textContent = "Сохраняем профиль…";
      try {
        await A.saveProfile(name.value, avatar);
        paintAccount();
        paintTableProfile();
        if (network?.cloud) network.send({kind:"account"});
        else if (mode === "tournament" && seat !== null && state) {
          seatAvatars[seat] = playerAvatar();
          render();
        }
        if (form.isConnected && dialog.open) openAccount(false, "Профиль сохранён.");
      } catch (error) {
        status.textContent = error.message;
        submit.disabled = cancel.disabled = picker.disabled = name.readOnly = false;
      }
    };
  }
  async function refreshAccountOverview() {
    if (!A.signedIn) return;
    if (refreshingProfile) {profileRefreshQueued = true; return;}
    refreshingProfile = true;
    const opened = $("modalBody").firstElementChild;
    const profile = A.profile;
    const status = $("accountError"), control = $("refreshProfileStats");
    const visible = () => status?.isConnected && dialog.open && $("modalBody").firstElementChild === opened;
    if (control) control.disabled = true;
    if (visible()) status.textContent = "Обновляем…";
    try {
      await A.refresh();
      const loginChanged = profile?.login !== A.profile?.login;
      const appearanceChanged = profile?.name !== A.profile?.name || profile?.avatar !== A.profile?.avatar;
      if (loginChanged) accountChanged();
      else {
        paintAccount();
        if (appearanceChanged) paintTableProfile();
      }
      if (visible()) {
        if (loginChanged || appearanceChanged) openAccount();
        else status.textContent = "";
      }
    } catch (error) {if (visible()) status.textContent = error.message;}
    finally {
      if (control) control.disabled = false;
      refreshingProfile = false;
      if (profileRefreshQueued) {profileRefreshQueued = false; refreshAccountOverview();}
    }
  }
  on("account", () => {openAccount(); refreshAccountOverview();});
  on("rules", () => showModal(`<h2>Правила игры</h2><ol>
    <li>Четверо играют парами. Напарник сидит напротив. У каждого свой счёт.</li>
    <li>Каждый получает 13 карт. Старшинство от двойки до туза. Сосед слева от раздающего смотрит всю руку, выбирает козырь, первым делает ставку и первым ходит. Очередь идёт по часовой стрелке.</li>
    <li>Ставка от 2 до 13 взяток. Стоимость ставок 2–6 равна числу взяток, 7–9 умножается на 2, 10–13 — на 3. При общей стоимости меньше 11 пересдаёт следующий игрок.</li>
    <li>При личном счёте от 30 очков нужно заявить хотя бы 3 взятки, от 40 — 4, от 50 — 5 и так далее, до 13.</li>
    <li>Ходи в масть первой карты. Если такой масти нет, выбирай любую карту. Берёт старший козырь или старшая карта масти хода. Победитель взятки ходит следующим.</li>
    <li>Взял не меньше ставки — прибавь её стоимость, недобрал — вычти. Лишние взятки дополнительных очков не дают.</li>
    <li>Если все выполнили ставки, оставшиеся карты открываются и раздача заканчивается со словом «По домам». Когда оставшиеся взятки уже не меняют победившую пару, партия тоже заканчивается досрочно.</li>
    <li>Пара побеждает, когда у одного 41 очко или больше, а у напарника счёт выше нуля. При одновременной победе сравниваются суммы пар. Если равны, играется ещё одна раздача.</li></ol>`));
  function clean() {
    clearTimeout(noticeTimer);
    clearTimeout(announcementTimer);
    $("tableAnnouncement").hidden = true;
    notificationRoom = lastAnnouncement = null;
    notifyStartAt = 0;
    sendingCall = false;
    trickDisplay.reset();
    if (dialog.open && $("seatPicker")) dialog.close();
    clearTimeout(matchClockTimer);
    legacyFirstSeen = undefined;
    tournamentView?.close();
    reactionPicker.reset();
    tournamentView = null;
    tournamentId = null;
    $("gameViewport").scrollTop = 0;
    clearInterval(directoryTimer);
    clearInterval(roomAccountTimer);
    window.removeEventListener("online", wakeRoomAccount);
    document.removeEventListener("visibilitychange", wakeRoomAccount);
    closePublicTable();
    clearTimeout(timer?.id);
    resetTableReactions();
    clearTimeout(seatExpiryTimer);
    clearMatchEffect();
    GameSound.reset();
    voice.stop();
    timer = null;
    const old = network;
    network = null;
    serverInfo = null;
    for (const member of connections.values()) member.link.stop();
    connections.clear();
    old?.stop();
    game = null; state = null; room = ""; mode = "home"; seat = 0; revision = 0;
    seatTokens = []; chat = []; chatClock = null; selectedCard = null; selectedDecision = null; networkStatus = ""; waitingForState = false;
    selectionRound = automaticTurn = undefined;
    hostSeat = 0; seating = "random"; seatAvatars = []; voiceRoster = [];
    watchers = []; seatNames = []; awayUntil = [];
    botsEnabled = true; reseating = false; seatSwap = null; cardPreview = null;
    stopRanked();
    rankStarting = false; rankStartId = null; rankStartError = "";
    ticketRequest = guestTicket = ticketLogin = ticketSent = null;
    ticketAccepted = undefined; accountSeats = [];
    nextTicketCheck = refreshTicketAt = 0;
  }
  function startSolo() {
    clean();
    mode = "solo";
    players = [playerName(), null, null, null];
    seatAvatars[0] = playerAvatar();
    start();
  }
  function home(message = "") {
    clean();
    const version = navigator.userAgent.match(/\bSorokOdinAndroid\/(\d+(?:\.\d+)*)\b/)?.[1];
    const android = Boolean(version);
    const updates = /\bSorokOdinUpdates\/1\b/.test(navigator.userAgent);
    const download = !android || updates
      ? `<a class="quiet home-download" href="https://github.com/etologin/sorok-odin/releases/latest/download/Sorok-odin.apk">${android ? "Обновить APK" : "Скачать APK для Android"}</a>`
      : "";
    const saved = A.enabled ? savedRooms() : [];
    screen.innerHTML = `<section class="home"><div class="homecopy">
      <div class="motif" aria-hidden="true">${G.suits.map(s => G.symbols[s]).join(" ")}</div><h1>Сорок <br>один</h1>
      <p>Парная карточная игра до 41 очка. Собери друзей за одним столом.</p>
      <div class="actions">${saved.length ? button("resumeTable","Вернуться к партии") : ""}${button("friends","Играть с друзьями")}${button("practice","Сыграть с ботами","secondary")}${A.enabled ? button("tournaments","Турниры","secondary") + button("leaders","Рейтинг игроков","quiet") + button("statistics","Статистика игроков","quiet") : ""}${download}</div>
      ${version ? `<small class="muted apk-version">Версия APK ${esc(version)}</small>` : ""}
      </div><div class="art" aria-hidden="true"><div class="orbit"></div>${card("s13","hero-card back")}${card("h14","hero-card front")}</div></section>`;
    on("practice", () => {
      if (A.enabled && navigator.onLine !== false) createServerTable(true);
      else startSolo();
    });
    on("friends", () => setup());
    on("resumeTable", () => {if (saved.length === 1) reopenTable(saved[0]); else setup();});
    on("leaders", () => openLeaders());
    on("statistics", () => openStatistics());
    on("tournaments", () => showTournaments());
    if (message) showModal(`<h2>Комната закрыта</h2><p>${esc(message)}</p>`);
  }
  function leave() {
    if (mode === "home") return;
    if (mode === "setup" || mode === "tournaments") {home(); return;}
    if (mode === "tournament") {showTournaments(tournamentId); return;}
    const closesRoom = mode === "host" && (!network?.cloud || seat !== null);
    const keepSeat = !closesRoom && network?.cloud && seat !== null && ranked && state?.phase !== "over";
    showModal(`<h2>Выйти из игры?</h2><p>${closesRoom ? "Комната закроется для всех игроков."
      : keepSeat ? "Место сохранится за тобой до конца партии." : "Ты выйдешь из комнаты на этом устройстве."}</p><br>${button("exitGame","Выйти","secondary")}`);
    on("exitGame", async () => {
      dialog.close();
      const exit = () => {forgetSession(); home();};
      if (network?.cloud) {
        const link = network;
        const current = readSession();
        if (await link.exit(closesRoom) && network === link) {
          TableNotifications.unbind();
          if (!keepSeat) forgetSavedRoom(current?.room, current?.identity?.token);
          exit();
        }
        return;
      }
      if (mode === "host") {
        for (const member of connections.values()) member.link.send({kind:"closed", reason:"Ведущий закрыл комнату."});
        setTimeout(exit, 250);
      } else if (mode === "guest" && network?.send({kind:"leave"})) setTimeout(exit, 250);
      else exit();
    });
  }
  function showTournaments(id = null) {
    clean();
    forgetSession();
    mode = "tournaments";
    tournamentView = TournamentUI.open(screen, id, {
      escape:esc, back:home, signIn:() => openAccount(), enter:enterTournamentGame, leaders:() => openLeaders(true)
    });
  }
  function enterTournamentGame(tournament, match, watch) {
    clean();
    mode = "tournament";
    tournamentId = tournament;
    saveSession({mode, tournament, match, watch});
    connectRanked(match, watch);
  }
  on("brand", e => {e.preventDefault(); leave();});
  function card(c, cls, position = null) {
    const s = G.suit(c), f = G.face(c), symbol = G.symbols[s];
    const klass = `playing suit-${s} ${cls}`;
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
    const hint = selectable && !playable ? "<small>Можно выбрать заранее</small>" : "";
    return `<div class="handhead"><h3 id="handLabel">Твои карты</h3>${hint}</div>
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
    if (!value) return false;
    selectCard(null);
    if (action("play", value)) return true;
    selectCard(value);
    return false;
  }
  function selectionKey(table) {
    if (table?.phase !== "play" || table.pause) return null;
    return `${ranked?.id || room}:${table.number}:${table.turn}:${table.counts.join(".")}`;
  }
  function setCardPreview(key, raised) {
    if ((cardPreview === key) === raised) return;
    cardPreview = raised ? key : null;
    broadcast(false);
  }
  function announceSelection(raised) {
    const key = selectionKey(state);
    if (!room || !key || state.turn !== seat || waitingForState || trickDisplay.holding) return;
    if (mode === "guest" || network?.cloud) network.send({kind:"card-preview", key, raised});
    else setCardPreview(key, raised);
  }
  function canSelectBid(table) {
    return table.phase === "bid" && seat !== null && table.bids[seat] === null;
  }
  function submitDecision() {
    const decision = selectedDecision;
    if (!decision) return false;
    selectedDecision = null;
    if (action(decision.phase, decision.value)) return true;
    selectedDecision = decision;
    return false;
  }
  function scheduleAutomaticChoice() {
    const table = state;
    if (!skipConfirmation || seat === null || table?.turn !== seat || table.pause || waitingForState || trickDisplay.holding) return;
    const key = `${ranked?.version ?? revision}:${table.number}:${table.phase}:${seat}`;
    if (automaticTurn === key) return;
    const cardReady = table.phase === "play" && G.legal(table.hand, table.trick).includes(selectedCard);
    const decisionReady = selectedDecision?.phase === table.phase &&
      (table.phase === "trump" || canSelectBid(table));
    if (!cardReady && !decisionReady) return;
    const choice = cardReady ? selectedCard : selectedDecision;
    queueMicrotask(() => {
      if (!skipConfirmation || state !== table || trickDisplay.holding || automaticTurn === key ||
          choice !== (cardReady ? selectedCard : selectedDecision)) return;
      automaticTurn = key;
      if (!(cardReady ? playSelectedCard() : submitDecision())) automaticTurn = undefined;
    });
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
      scheduleAutomaticChoice();
    };
    confirm.onclick = () => {
      const value = selectedDecision?.value;
      if (!ownTurn || value === undefined) return;
      submitDecision();
      paint();
    };
    paint();
  }
  const sessionKey = "41-room-v2";
  const savedRoomsKey = "41-saved-rooms-v1";
  const savedRoomLifetime = 7 * 24 * 60 * 60 * 1000;
  const nativeRoomKey = /\bSorokOdinAndroid\//.test(navigator.userAgent) ? "41-native-room-v1" : null;
  const invitation = new URLSearchParams(location.search).get("room") || "";
  const validCode = code => /^\d{6}$/.test(code);
  const validToken = token => typeof token === "string" && /^[a-f0-9-]{36}$/.test(token);
  function saveSession(data) {
    const serialized = JSON.stringify(data);
    try {sessionStorage.setItem(sessionKey, serialized);} catch {}
    if (nativeRoomKey) try {
      if (data.mode !== "server" && data.mode !== "tournament") localStorage.removeItem(nativeRoomKey);
      else if (localStorage.getItem(nativeRoomKey) !== serialized) localStorage.setItem(nativeRoomKey, serialized);
    } catch {}
  }
  function readSession() {
    try {
      const data = JSON.parse(sessionStorage.getItem(sessionKey));
      if (data) return data;
    } catch {}
    if (nativeRoomKey) try {return JSON.parse(localStorage.getItem(nativeRoomKey));} catch {}
    return null;
  }
  function forgetSession() {
    try {sessionStorage.removeItem(sessionKey);} catch {}
    if (nativeRoomKey) try {localStorage.removeItem(nativeRoomKey);} catch {}
  }
  function savedRooms() {
    try {
      const list = JSON.parse(localStorage.getItem(savedRoomsKey));
      if (!Array.isArray(list)) return [];
      return list.filter(entry => entry && validCode(entry.room) && validToken(entry.identity?.token)
        && entry.savedAt > Date.now() - savedRoomLifetime);
    } catch {return [];}
  }
  function keepSavedRoom(code, identity, owner, title) {
    const list = savedRooms(), now = Date.now();
    const existing = list.find(entry => entry.room === code && entry.identity.token === identity.token);
    if (existing && existing.owner === owner && existing.title === title &&
        existing.identity.watch === identity.watch && now - existing.savedAt < 300000) return;
    const next = [{room:code, identity, owner, title, savedAt:now}, ...list.filter(entry => entry.room !== code)].slice(0, 8);
    try {localStorage.setItem(savedRoomsKey, JSON.stringify(next));} catch {}
  }
  function forgetSavedRoom(code, token) {
    const list = savedRooms();
    const next = list.filter(entry => entry.room !== code || entry.identity.token !== token);
    if (next.length === list.length) return;
    try {localStorage.setItem(savedRoomsKey, JSON.stringify(next));} catch {}
  }
  function reopenTable(saved) {
    clean();
    startServerRoom(saved.room, saved.identity, saved.owner === true, false);
  }
  function viewerId(code, previous) {
    const key = "41-viewer-" + code;
    const id = validToken(previous) ? previous : crypto.randomUUID();
    try {
      const saved = localStorage.getItem(key);
      if (validToken(saved)) return saved;
      localStorage.setItem(key, id);
    } catch {}
    return id;
  }
  window.addEventListener("pagehide", event => {
    if (!event.persisted && mode === "guest" && seat === null && !network?.cloud) network?.send({kind:"watcher-exit"});
  });
  function avatarMarkup(id) {
    if (isPhotoAvatar(id)) return `<img class="avatar avatar-photo" src="${id}" alt="">`;
    const key = avatarId(id);
    return `<span class="avatar avatar-${key}" aria-hidden="true">${avatarIcons[key][0]}</span>`;
  }
  function avatarForSeat(i, showReaction = false) {
    const human = ranked || players[i] || !isBot(i, state) && seatNames[i];
    const art = avatarMarkup(human ? seatAvatars[i] : botAvatars[i]);
    const portrait = human ? `<button class="seat-profile" type="button" id="seatProfile${i}" data-seat-profile="${i}" aria-haspopup="dialog"
      aria-label="Профиль игрока ${esc(displayName(i))}">${art}</button>` : art;
    const away = serverInfo ? Boolean(serverInfo.seatNames[i]) && !serverInfo.online[i]
      : !players[i] && (awayUntil[i] || 0) > Date.now();
    const badge = away ? '<span class="avatar-afk" role="img" aria-label="Игрок отошёл" title="Игрок отошёл">AFK</span>' : "";
    const effect = showReaction ? `<span class="avatar-reaction" id="avatarReaction${i}" data-avatar-reaction="${i}" aria-hidden="true"></span>` : "";
    return `<span class="seat-avatar">${portrait}${effect}${badge}</span>`;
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
  function avatarPicker(prefix = "avatar") {
    return `<fieldset class="avatar-picker"><legend>Аватарка</legend>${Object.entries(avatarIcons).map(([id,[,label]]) =>
      `<button type="button" data-avatar="${id}" aria-label="${label}">${avatarMarkup(id)}</button>`).join("")}
      <div class="avatar-upload">
        <label class="photo-picker"><input id="${prefix}File" type="file" accept="image/*" aria-describedby="${prefix}Status">
          <span id="${prefix}Preview"></span><span id="${prefix}Caption"></span></label>
        <p id="${prefix}Status" class="muted" role="status"></p>
      </div></fieldset>`;
  }
  function setupAvatarPicker(root, prefix, initial, changed, setPending = () => {}) {
    const choices = root.querySelectorAll("[data-avatar]");
    const input = $(prefix + "File"), preview = $(prefix + "Preview"), caption = $(prefix + "Caption"), status = $(prefix + "Status");
    let request = 0;
    function update(value) {
      choices.forEach(item => item.setAttribute("aria-pressed", String(item.dataset.avatar === value)));
      preview.innerHTML = isPhotoAvatar(value) ? avatarMarkup(value) : '<span class="avatar photo-placeholder" aria-hidden="true">+</span>';
      caption.textContent = isPhotoAvatar(value) ? "Сменить фото" : "Загрузить своё фото";
    }
    function select(value) {
      changed(value);
      update(value);
    }
    choices.forEach(control => {control.onclick = () => {
      request++;
      setPending(false);
      status.textContent = "";
      select(control.dataset.avatar);
    };});
    input.onchange = async () => {
      const file = input.files[0];
      input.value = "";
      if (!file) return;
      const selected = ++request;
      const current = () => input.isConnected && selected === request;
      setPending(true);
      status.textContent = "Подготавливаем фото…";
      try {
        const photo = await makeAvatarPhoto(file);
        if (current()) {
          select(photo);
          status.textContent = "Фото выбрано.";
        }
      } catch (error) {
        if (current()) status.textContent = error.message;
      } finally {
        if (current()) setPending(false);
      }
    };
    update(initial);
  }
  function paintTableProfile() {
    const identity = $("tableIdentity");
    if (!identity) return;
    if (A.profile) {
      identity.innerHTML = `<div class="account-player">${avatarMarkup(playerAvatar())}<strong>${esc(playerName())}</strong></div>
        ${button("tableProfileSettings", "Изменить профиль", "quiet")}`;
      on("tableProfileSettings", openProfileSettings);
      return;
    }
    identity.innerHTML = `<label>Твоё имя<input id="name" maxlength="16" autocomplete="nickname" value="${esc(nickname)}" placeholder="Игрок"></label>${avatarPicker()}`;
    setupAvatarPicker(identity, "avatar", profileAvatar, value => {
      profileAvatar = value;
      try {localStorage.setItem("41-avatar", value);} catch {}
    });
  }
  function setup(message = "", code = validCode(invitation) ? invitation : "", retry = null) {
    clean(); mode = "setup";
    const saved = A.enabled ? savedRooms() : [];
    screen.innerHTML = `<section class="panel tables-panel"><div class="table-profile">
      <h2>${A.enabled ? "Столы" : "С друзьями"}</h2><div id="tableIdentity"></div>
      ${button("create", A.enabled ? "Открыть стол" : "Создать комнату")}
      ${retry ? button("retryJoin", "Подключиться снова", "secondary") : ""}
      <p class="notice" role="status" id="netMsg">${esc(message)}</p></div><div class="table-directory">
      ${A.enabled ? `${saved.length ? `<h3>Сохранённые партии</h3><ul class="members" id="savedTables">${saved.map((entry, i) =>
        `<li><strong>Стол ${esc(entry.title || entry.room)}</strong><button type="button" class="secondary" data-saved="${i}">Вернуться</button></li>`).join("")}</ul>` : ""}
        <div class="gamebar"><h3>Открытые столы</h3>${button("reloadTables", "Обновить", "quiet")}</div>
        <div id="tableList" aria-live="polite"><p class="muted">Загружаем столы…</p></div>`
        : `<label>Код комнаты<input id="code" maxlength="6" inputmode="numeric" pattern="[0-9]{6}" placeholder="6 цифр" value="${esc(code)}"></label>
          <div class="actions">${button("join","Войти по коду","secondary")}${button("watch","Смотреть","quiet")}</div>`}</div></section>`;
    on("create", () => connect(true));
    on("join", () => connect(false));
    on("watch", () => connect(false, true));
    if (retry) on("retryJoin", () => connect(false, retry.spectator, code, retry.server));
    paintTableProfile();
    if ($("code")) $("code").onkeydown = e => {if (e.key === "Enter") connect(false);};
    if (A.enabled) {
      if ($("savedTables")) $("savedTables").onclick = event => {
        const control = event.target.closest("[data-saved]");
        if (control) reopenTable(saved[Number(control.dataset.saved)]);
      };
      const list = $("tableList");
      let pending = false, retryAt = 0, failures = 0;
      function unavailable(message) {
        delete list.dataset.tables;
        list.innerHTML = `<p class="notice">${esc(message)}</p>${button("offlinePractice", "Сыграть с ботами на этом устройстве", "secondary")}`;
        on("offlinePractice", startSolo);
      }
      async function refresh(force = false) {
        if (pending || !list.isConnected || !force && (document.hidden || performance.now() < retryAt)) return;
        if (navigator.onLine === false) {
          if (!$("offlinePractice")) unavailable("Подключись к интернету, чтобы загрузить столы.");
          return;
        }
        pending = true;
        try {
          const tables = await A.tables();
          if (!list.isConnected) return;
          retryAt = failures = 0;
          const signature = JSON.stringify([A.signedIn, tables]);
          if (list.dataset.tables === signature) return;
          list.dataset.tables = signature;
          list.innerHTML = tables.length ? `<ul class="members public-tables">${tables.map(table => {
            const label = table.away ? "Ожидаем ведущего" : {lobby:"Набор игроков", playing:"Партия идёт", ranked:"Рейтинговая партия"}[table.phase];
            const join = table.phase === "ranked" ? A.signedIn : table.seated < 4;
            return `<li><div><strong>Стол ${esc(table.host)}</strong><small>${label} · ${table.seated}/4</small></div>
              <div class="actions">${join ? `<button class="secondary" data-join="${esc(table.room)}" data-server="${Boolean(table.server)}">${table.phase === "ranked" ? "Войти" : "Сесть"}</button>` : ""}
              <button class="quiet" data-watch="${esc(table.room)}" data-server="${Boolean(table.server)}">Смотреть</button></div></li>`;
          }).join("")}</ul>` : '<p class="muted">Открытых столов пока нет.</p>';
        } catch {
          if (!list.isConnected) return;
          if (!$("offlinePractice")) unavailable("Не удалось загрузить список столов. Попробуй обновить его позже.");
          retryAt = performance.now() + Math.min(60000, 12000 * 2 ** failures);
          failures = Math.min(failures + 1, 3);
        } finally {pending = false;}
      }
      list.onclick = event => {
        const target = event.target.closest("button[data-join], button[data-watch]");
        if (target) connect(false, Boolean(target.dataset.watch), target.dataset.join || target.dataset.watch, target.dataset.server === "true");
      };
      on("reloadTables", () => refresh(true));
      directoryTimer = setInterval(refresh, 12000);
      refresh(true);
    }
  }
  function connect(host, spectator = false, selectedRoom = "", server = host && A.enabled) {
    const code = selectedRoom || $("code")?.value.trim() || "";
    if (!host && !validCode(code)) {$("netMsg").textContent = "Введи шесть цифр кода."; return;}
    if ($("name")) {
      nickname = $("name").value.trim().slice(0,16) || (A.profile ? "" : "Игрок");
      try {localStorage.setItem("41-name", nickname);} catch {}
    }
    const previous = readSession();
    if (server) {
      if (host) {createServerTable(); return;}
      const current = previous?.mode === "server" && previous.room === code && validToken(previous.identity?.token)
        ? previous : null;
      const saved = savedRooms().find(entry => entry.room === code && !entry.identity.watch);
      const returning = spectator ? current?.identity.watch ? current : null
        : current && !current.identity.watch ? current : saved ?? current;
      const token = returning?.identity.token ?? crypto.randomUUID();
      startServerRoom(code, {token, name:playerName(), watch:spectator, avatar:playerAvatar(), viewer:viewerId(code)},
        returning?.owner === true, false, !spectator);
      return;
    }
    const sameSession = !host && previous?.mode === "guest" && previous.room === code
      && validToken(previous.identity?.token) && spectator === (previous.identity.watchOnly === true);
    clearInterval(directoryTimer);
    room = host ? String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000) : code;
    const identity = host ? null : {name:playerName(), token:sameSession ? previous.identity.token : crypto.randomUUID(),
      spectator:true, watchOnly:spectator, avatar:avatarId(playerAvatar())};
    startNetwork(host, identity, sameSession && previous.ready !== false, !host && !spectator);
  }
  function createServerTable(startWithBots = false) {
    const code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
    startServerRoom(code, {token:crypto.randomUUID(), name:playerName(), watch:false,
      avatar:playerAvatar(), viewer:viewerId(code), startWithBots}, true, true);
  }
  function startServerRoom(code, identity, owner, create, chooseOnEntry = false) {
    clearInterval(directoryTimer);
    room = code;
    mode = owner ? "host" : "guest";
    players = Array(4).fill(null);
    let painted = "";
    const remember = ready => saveSession({mode:"server", room:code, identity, owner, ready});
    remember(!create);
    screen.innerHTML = `<section class="panel"><h2>Подключение…</h2><p id="netMsg" class="notice" role="status">Открываем стол…</p>
      <div class="actions">${button("cancel","Отмена","secondary")}${create && identity.startWithBots
        ? '<button id="offlinePractice" class="secondary" hidden>Сыграть с ботами на этом устройстве</button>' : ""}</div></section>`;
    on("cancel", () => {forgetSession(); setup();});
    on("offlinePractice", startSolo);
    // Joining as a viewer obtains the live roster without taking the first vacant seat.
    // A reconnecting token still recovers its reserved seat.
    network = ServerRoom.connect(code, {...identity,watch:!create,reclaim:!identity.watch,kind:create ? "create" : "join"}, {
      change(path) {
        if (ranked && (path === null || path === "/matches/" + ranked.id)) {
          ranked.changed = true;
          wakeRanked();
        }
      },
      update(message) {
        const previousSeat = seat;
        const firstSnapshot = !notificationRoom || notificationRoom.code !== code || notificationRoom.identity.token !== identity.token;
        serverInfo = message;
        owner = message.owner === true;
        mode = owner ? "host" : "guest";
        identity.watch = message.seat === null;
        remember(true);
        notificationRoom = {code, identity, owner};
        TableNotifications.bind(code, identity.token);
        if (TableNotifications.status().enabled || message.seat !== null && (message.state || message.rankedId)) keepSavedRoom(code, identity, owner, message.title);
        else if (message.seat !== null || !firstSnapshot && previousSeat !== null) forgetSavedRoom(code, identity.token);
        hostSeat = message.hostSeat;
        seat = message.seat;
        players = message.players;
        seatNames = message.seatNames;
        seatAvatars = message.avatars;
        seating = message.seating;
        revision = message.revision;
        receiveChat(message);
        notifyStartAt = Math.max(notifyStartAt, message.notifyStartAvailableAt || 0);
        const announcement = message.announcement;
        if (!firstSnapshot && announcement?.id && announcement.id !== lastAnnouncement && !document.hidden &&
            matchTimeNow() - announcement.at < 60000) {
          const banner = $("tableAnnouncement");
          banner.textContent = `${announcement.name} зовёт за стол. Игра началась!`;
          banner.hidden = false;
          clearTimeout(announcementTimer);
          announcementTimer = setTimeout(() => {banner.hidden = true;}, 8000);
        }
        lastAnnouncement = announcement?.id;
        voiceRoster = message.voice;
        watchers = message.watchers;
        botsEnabled = message.botsEnabled;
        reseating = message.reseating;
        seatSwap = message.seatSwap;
        cardPreview = message.cardPreview;
        accountSeats = message.accountSeats;
        networkStatus = message.notice || "";
        waitingForState = false;
        if (message.notice) automaticTurn = undefined;
        if (previousSeat !== seat) selectedCard = selectedDecision = null;
        const signature = JSON.stringify([seat,revision,players,seatAvatars,seating,botsEnabled,accountSeats,reseating,seatSwap,message.seatDraw,
          serverInfo.manages,serverInfo.online,serverInfo.bots,serverInfo.free,serverInfo.rated,serverInfo.startScores,serverInfo.substitution,networkStatus]);
        const repaint = signature !== painted;
        painted = signature;
        if (message.rankedId) {
          const entering = ranked?.id !== message.rankedId || ranked.watch !== identity.watch;
          connectRanked(message.rankedId, identity.watch);
          if (!entering && state) repaint ? render() : paintLiveRoom();
        } else {
          stopRanked();
          state = message.state;
          if (repaint) state ? render() : lobby();
          else paintLiveRoom();
        }
        refreshSeatPicker(chooseOnEntry);
        chooseOnEntry = false;
        updateChat();
        paintNotificationControls();
      },
      status(message, reconnecting = false) {
        if (message === networkStatus && reconnecting === waitingForState) return;
        networkStatus = message;
        waitingForState = reconnecting;
        refreshSeatPicker();
        if (reconnecting) automaticTurn = undefined;
        painted = "";
        if (state) render();
        else if (serverInfo) lobby();
        else if ($("netMsg")) {
          $("netMsg").textContent = "Не удалось подключиться к столу. Повторяем подключение…";
          if ($("offlinePractice")) $("offlinePractice").hidden = false;
        }
      },
      fail(message, closed) {
        if (closed) {
          if (notificationRoom?.code === code) TableNotifications.unbind();
          forgetSavedRoom(code, identity.token);
          forgetSession();
        }
        setup(message, code, !owner && !closed ? {spectator:identity.watch, server:true} : null);
      },
      call:voice.receive
    });
    syncRoomAccount();
  }
  function startNetwork(host, identity, returning = false, chooseOnEntry = false) {
    mode = host ? "host" : "guest";
    players = Array(4).fill(null);
    if (host) {
      seat = hostSeat;
      players[hostSeat] = playerName();
      seatNames[hostSeat] = players[hostSeat];
      seatAvatars[hostSeat] = playerAvatar();
      if (A.enabled && !publicTable) {
        const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
        publicTable = {room, key};
      }
    } else {
      identity.voice = false;
      identity.mic = false;
      identity.listening = false;
      identity.dice = true;
      identity.ratingTicket = null;
      identity.avatar = avatarId(playerAvatar());
      identity.viewerId = viewerId(room, identity.viewerId);
      saveSession({mode:"guest", room, identity, ready:returning});
    }
    const code = room;
    const roomPhotos = [];
    let photoSentTo = null, knownTable = false;
    const fail = (message, closed = false) => {
      if (closed) forgetSession();
      setup(message, code, !host && !closed ? {spectator:identity.watchOnly === true} : null);
    };
    function status(message) {
      if (!host && !ranked && (state || $("roomcode"))) waitingForState = true;
      networkStatus = message;
      refreshSeatPicker();
      if (state) render();
      else if ($("roomcode")) lobby();
      else if ($("netMsg")) $("netMsg").textContent = message;
    }
    async function checkPublicTable(waiting = false) {
      const heading = $("joinHeading");
      try {
        const table = await A.table(code);
        if (!table) return false;
        knownTable = true;
        if (heading?.isConnected) {
          heading.textContent = "Стол " + table.host;
          if (waiting || table.away) {
            const note = $("joinNote");
            note.textContent = "Ждём ведущего. Игра подключится автоматически, когда стол ответит.";
            note.hidden = false;
          }
          if (waiting) status("Ведущий пока недоступен.");
        }
        return true;
      } catch (error) {
        return error.status !== 404 && knownTable;
      }
    }
    screen.innerHTML = `<section class="panel"><h2 id="joinHeading">Подключение…</h2>
      <p role="status" id="netMsg">${returning ? "Возвращаемся за стол…" : "Связываемся со столом."}</p>
      <p class="muted" id="joinNote" hidden></p>${button("cancel","Отмена","secondary")}</section>`;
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
          publishTable(true);
          scheduleSeatExpiry();
          if (ranked) syncRanked(ranked);
        }, accept, status, fail, call:voice.receive
      }, returning) : RoomNetwork.guest(code, identity, {
        update(message) {
          const avatars = (message.avatars || []).map((avatar, i) => avatar === "photo" ? roomPhotos[i] : avatar);
          const matchId = A.enabled && typeof message.rankedId === "string" ? message.rankedId : null;
          const repaint = waitingForState || revision !== message.revision || seat !== message.seat
            || seating !== message.seating || hostSeat !== message.hostSeat
            || seats.some(i => seatAvatars[i] !== avatars[i])
            || seats.some(i => awayUntil[i] !== message.awayUntil?.[i])
            || players.some((name, i) => name !== message.players[i])
            || (matchId ? !state : !state || !message.state);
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
          watchers = message.watchers || [];
          seatNames = message.seatNames || [];
          awayUntil = message.awayUntil || [];
          botsEnabled = message.botsEnabled !== false;
          reseating = message.reseating === true;
          seatSwap = message.seatSwap || null;
          cardPreview = typeof message.cardPreview === "string" ? message.cardPreview : null;
          ticketAccepted = message.ticketAccepted;
          accountSeats = Array.isArray(message.accountSeats) ? message.accountSeats : [];
          receiveChat(message);
          networkStatus = ""; waitingForState = false;
          identity.spectator = message.seat === null;
          if (message.seat !== null) identity.watchOnly = false;
          saveSession({mode:"guest", room:code, identity});
          if (matchId) {
            const entering = ranked?.id !== matchId;
            connectRanked(matchId, identity.watchOnly === true);
            if (!entering && state) {
              if (repaint) render();
              else paintLiveRoom();
            }
          } else {
            stopRanked();
            state = message.state;
            if (state && repaint) render();
            else if (state) paintLiveRoom();
            else lobby();
          }
          refreshSeatPicker(chooseOnEntry);
          chooseOnEntry = false;
          updateChat();
          paintWatchers();
          syncRoomAccount();
          const photo = playerAvatar();
          if (isPhotoAvatar(photo) && network.id && network.id !== photoSentTo
            && network.send({kind:"avatar-photo", image:photo})) photoSentTo = network.id;
        },
        photo(index, image) {
          if (seats.includes(index) && isPhotoAvatar(image)) roomPhotos[index] = image;
        },
        status, fail, wait:A.enabled ? () => checkPublicTable(true) : null, call:voice.receive
      }, returning);
      if (A.enabled) {
        if (!host) checkPublicTable();
        roomAccountTimer = setInterval(wakeRoomAccount, 2500);
        window.addEventListener("online", wakeRoomAccount);
        document.addEventListener("visibilitychange", wakeRoomAccount);
        syncRoomAccount();
      }
    } catch {
      fail("Не удалось запустить сетевую игру. Открой сайт в браузере.");
    }
  }
  function wakePublicTable() {
    if (!document.hidden) publishTable(true);
  }
  function publishTable(force = false) {
    const entry = publicTable;
    if (!entry?.timer || !players || entry.pending || network?.reachable === false) return;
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
  function wakeRoomAccount() {
    if (!document.hidden) syncRoomAccount();
  }
  function syncRoomAccount(force = false) {
    if (force) nextProfileCheck = nextTicketCheck = 0;
    if (A.signedIn && !A.profile && !profileRequest && Date.now() >= nextProfileCheck) {
      nextProfileCheck = Date.now() + 4000;
      profileRequest = A.refresh().then(accountChanged).catch(() => {}).finally(() => {profileRequest = null;});
    }
    if (mode === "guest") shareTicket();
  }
  function shareTicket() {
    if (!A.enabled || mode !== "guest" || !network || network.cloud) return;
    const login = A.profile?.login;
    if (ticketLogin !== login) {
      guestTicket = ticketSent = ticketRequest = null;
      nextTicketCheck = refreshTicketAt = 0;
      ticketLogin = login;
      if (!login) network.ratingTicket(null);
    }
    if (!login || !network.id) return;
    const link = network, currentRoom = room;
    const now = Date.now();
    if (guestTicket && now < refreshTicketAt) {
      if (ticketSent === link.id && (ticketAccepted !== false || now < nextTicketCheck)) return;
      nextTicketCheck = now + 3000;
      if (link.ratingTicket(guestTicket)) ticketSent = link.id;
      return;
    }
    if (ticketRequest || now < nextTicketCheck) return;
    const pending = A.ticket(currentRoom);
    ticketRequest = pending;
    pending.then(ticket => {
      if (ticketRequest !== pending || network !== link || A.profile?.login !== login) return;
      if (!validTicket(ticket)) throw new Error("Invalid room ticket");
      ticketRequest = null;
      ticketSent = null;
      guestTicket = ticket;
      refreshTicketAt = Date.now() + 30 * 60 * 1000;
      shareTicket();
    }).catch(error => {
      if (ticketRequest !== pending) return;
      ticketRequest = null;
      nextTicketCheck = Date.now() + (error.status === 429 ? 60000 : 3000);
      if (error.status === 401) A.refresh().then(accountChanged).catch(() => {});
    });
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
  function checkedAccounts() {
    if (mode !== "host" || network?.cloud) return accountSeats;
    const tickets = rankTickets();
    return seats.map(i => i === hostSeat ? Boolean(A.profile) : Boolean(tickets[i]));
  }
  function paintRankLobby() {
    const panel = $("rankLobby");
    if (!panel) return;
    const checked = checkedAccounts();
    const full = players.every(Boolean);
    const useRating = serverInfo?.rated !== false;
    const ready = seats.every(i => checked[i]);
    const missing = seats.filter(i => players[i] && !checked[i]).map(i => players[i]);
    const status = full && ready ? "Все четыре аккаунта подтверждены."
      : full ? `Ждём входа или проверки аккаунтов: ${missing.join(", ")}.`
      : "Для рейтинговой партии нужны четыре разных аккаунта.";
    const needsAccount = seat !== null && !checked[seat] && !A.signedIn;
    const needsCheck = seat !== null && !checked[seat] && A.signedIn;
    panel.innerHTML = `<p class="muted" role="status">${useRating ? esc(status) : "Партия без рейтинга."}</p>
      ${useRating && needsAccount ? button("rankSignIn", "Войти в аккаунт", "quiet") : ""}
      ${useRating && needsCheck ? button("rankRetry", "Проверить мой аккаунт", "quiet") : ""}
      ${rankStartError ? `<p class="notice" role="status">${esc(rankStartError)}</p>` : ""}`;
    on("rankSignIn", () => openAccount());
    on("rankRetry", () => {
      if (network?.cloud) network.send({kind:"account"});
      syncRoomAccount(true);
    });
    for (const badge of screen.querySelectorAll("[data-rank-seat]")) {
      const verified = checked[Number(badge.dataset.rankSeat)];
      badge.textContent = verified ? "Аккаунт подтверждён" : "Ждём аккаунт";
      badge.classList.toggle("account-verified", Boolean(verified));
    }
    if ($("start")) {
      $("start").disabled = waitingForState || rankStarting || (full ? useRating && !ready : !botsEnabled);
      $("start").textContent = rankStarting ? "Запускаем…" : full && useRating ? "Начать рейтинговую партию" : "Начать партию";
    }
    if ($("seating")) $("seating").disabled = rankStarting;
  }
  async function createRankedMatch(request, link) {
    try {return await A.createMatch(request);}
    catch (error) {
      if (error.status && error.status < 500) throw error;
      await new Promise(resolve => setTimeout(resolve, 650));
      if (network === link && mode === "host") return A.createMatch(request);
    }
  }
  async function startRanked() {
    if (mode !== "host" || game || ranked || rankStarting || !A.profile) return;
    const tickets = rankTickets();
    if (!seats.every(i => players[i] && (i === hostSeat || tickets[i]))) return;
    const signature = JSON.stringify([A.profile.login, hostSeat, seating, seats.map(i => seatTokens[i] ?? null)]);
    const resuming = rankStartId?.signature === signature;
    if (!resuming) {
      rankStartId = {signature, id:crypto.randomUUID(), order:matchSeatOrder()};
    }
    const plan = rankStartId, link = network;
    rankStarting = true;
    rankStartError = "";
    saveHostSession();
    paintRankLobby();
    const request = {id:plan.id, room, hostSeat:plan.order.indexOf(hostSeat),
      tickets:plan.order.map(i => tickets[i]), dice:roomUsesDice()};
    try {
      let result = await createRankedMatch(request, link);
      if (network !== link || mode !== "host") return;
      if (resuming) {
        // A peer can renew its ticket or sign into another account on the same device.
        const actual = await Promise.all(request.tickets.map((ticket, i) =>
          i === request.hostSeat ? i : A.seat(result.id, ticket)));
        if (network !== link || mode !== "host") return;
        if (actual.some((seat, i) => seat !== i)) {
          plan.id = request.id = crypto.randomUUID();
          saveHostSession();
          result = await createRankedMatch(request, link);
        }
      }
      if (network !== link || mode !== "host") return;
      applySeatOrder(plan.order);
      rankStarting = false;
      rankStartId = null;
      reseating = false;
      seatSwap = null;
      connectRanked(result.id, false);
      gameChanged();
    } catch (error) {
      if (network !== link || mode !== "host") return;
      rankStarting = false;
      rankStartError = error.message;
      paintRankLobby();
      if (error.status === 401) A.refresh().then(accountChanged).catch(() => {});
    }
  }
  function stopRanked() {
    if (!ranked) return;
    clearInterval(ranked.timer);
    ranked.stream?.close();
    document.removeEventListener("visibilitychange", wakeRanked);
    window.removeEventListener("online", wakeRanked);
    ranked = null;
  }
  function wakeRanked() {
    if (!document.hidden && ranked) {
      ranked.nextPoll = 0;
      syncRanked(ranked);
    }
  }
  function connectRanked(id, watch, force = false) {
    if (!force && ranked?.id === id && ranked.watch === watch) return;
    trickDisplay.reset();
    if (ranked?.id !== id) GameSound.reset();
    stopRanked();
    state = null;
    selectedCard = selectedDecision = null;
    automaticTurn = undefined;
    const match = {id, watch, version:-1, error:"", nextPoll:0, lastChange:performance.now(), failures:0};
    ranked = match;
    match.timer = setInterval(() => syncRanked(match), 400);
    document.addEventListener("visibilitychange", wakeRanked);
    window.addEventListener("online", wakeRanked);
    paintRanked();
    syncRanked(match);
  }
  function paintRanked() {
    if (state) {render(); return;}
    screen.innerHTML = `<section class="panel"><h2>${mode === "tournament" ? "Турнирная партия" : "Рейтинговая партия"}</h2>
      <p role="status">${esc(ranked.error || "Загружаем стол…")}</p>${button("leave", mode === "tournament" ? "К сетке турнира" : "Выйти из комнаты", "quiet")}</section>`;
    on("leave", leave);
  }
  function applyRanked(match, result) {
    if (ranked !== match || match.version > result.version) return;
    const changed = match.version !== result.version || match.error || !state;
    const previousRounds = state?.history?.length ?? 0;
    const now = performance.now(), game = result.state;
    if (Number.isFinite(result.serverTime)) match.clock = {time:result.serverTime, received:now};
    if (match.version !== result.version || !state) match.lastChange = now;
    const idle = now - match.lastChange;
    let delay;
    if (!game.pause && ["trick", "roll-result"].includes(game.phase)) delay = match.watch ? 3500 : game.phase === "trick" ? G.trickDisplayDelay : 1400;
    else if (network?.connected || match.stream?.connected) delay = 25000;
    else if (game.pause || idle > 90000) delay = 15000;
    else if (idle > 20000) delay = 6500;
    else delay = game.turn === result.seat || match.watch ? 4200 : 1900;
    match.nextPoll = match.changed ? 0 : now + delay;
    match.failures = 0;
    match.error = "";
    if (!changed) return;
    if (seat !== result.seat) selectedCard = selectedDecision = null;
    seat = result.seat;
    hostSeat = result.hostSeat;
    match.names = result.players;
    match.playerIds = result.playerIds;
    if (mode === "tournament") {
      players = result.players;
      seatAvatars[seat] = playerAvatar();
    }
    match.version = result.version;
    state = result.state;
    paintRanked();
    const ratingScope = mode === "tournament" ? "tournament" : "rating";
    const completedRound = (state.history?.length ?? 0) > previousRounds;
    const finished = state.phase === "over";
    if ((resultsView?.scope === "statistics" && completedRound) || (resultsView?.scope === ratingScope && finished)) resultsView.refresh();
    if (finished) {
      clearInterval(match.timer);
      if (result.seat !== null) refreshAccountOverview();
    }
  }
  function rankError(match, error) {
    if (ranked !== match) return;
    automaticTurn = undefined;
    const delay = error.status === 429 ? 30000 : Math.min(60000, 1000 * 2 ** match.failures);
    match.nextPoll = performance.now() + delay;
    match.failures = Math.min(6, match.failures + 1);
    if (match.error === error.message) return;
    match.error = error.message;
    paintRanked();
    if (error.status === 401 && A.signedIn) {
      A.refresh().then(() => {if (!A.signedIn && ranked === match) accountChanged();}).catch(() => {});
    }
  }
  async function syncRanked(match) {
    if (ranked !== match || match.reading || match.sending || state?.phase === "over" || document.hidden
        || navigator.onLine === false || performance.now() < match.nextPoll) return;
    match.reading = true;
    match.changed = false;
    const version = match.version;
    try {
      const result = await A.match(match.id, match.watch, network?.cloud ? room : undefined);
      if (ranked !== match) return;
      if (!network?.cloud && !match.stream) match.stream = A.gameStream("/matches/" + match.id, () => {
        if (ranked !== match) return;
        match.changed = true;
        wakeRanked();
      });
      applyRanked(match, result);
    }
    catch (error) {if (match.version === version) rankError(match, error);}
    finally {match.reading = false;}
  }
  async function rankedMove(type, value) {
    const match = ranked;
    if (!match || match.sending || match.error || navigator.onLine === false || seat === null || !state) return;
    match.sending = true;
    match.changed = false;
    const version = match.version;
    try {applyRanked(match, await A.move(match.id, {type, value, version}, network?.cloud ? room : undefined));}
    catch (error) {if (match.version === version) rankError(match, error);}
    finally {match.sending = false;}
  }
  function findSeat() {
    return seats.find(i => vacantSeat(i, game) && !seatTokens[i])
      ?? seats.find(i => canTakeSeat(i, game))
      ?? null;
  }
  function vacantSeat(i, table) {
    return players[i] === null && !table?.pause?.players[i];
  }
  function canTakeSeat(i, table) {
    if (serverInfo) return serverInfo.free.includes(i);
    return vacantSeat(i, table) && (awayUntil[i] || 0) <= Date.now();
  }
  function isBot(i, table) {
    if (serverInfo) return serverInfo.bots.includes(i);
    return !ranked && (mode === "solo" || botsEnabled) && canTakeSeat(i, table);
  }
  function scheduleSeatExpiry() {
    clearTimeout(seatExpiryTimer);
    const next = Math.min(...awayUntil.filter(until => until > Date.now()));
    if (!Number.isFinite(next)) return;
    seatExpiryTimer = setTimeout(() => {
      awayUntil = awayUntil.map(until => until > Date.now() ? until : 0);
      broadcast();
      scheduleSeatExpiry();
    }, Math.max(1, next - Date.now() + 1));
  }
  function claim(member, token) {
    if (game?.dice && !member.dice) return;
    const returning = seats.find(i => seatTokens[i] === token && players[i] === null);
    if (returning !== undefined) {assignSeat(member, token, returning); return;}
    if (ranked || rankStarting) return;
    assignSeat(member, token, findSeat());
  }
  function assignSeat(member, token, target) {
    member.seat = target;
    if (member.seat === null) return;
    rankStartError = "";
    seatTokens[member.seat] = token;
    players[member.seat] = member.name;
    seatNames[member.seat] = member.name;
    awayUntil[member.seat] = 0;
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
      seatNames[previous] = null;
      awayUntil[previous] = 0;
    }
    seatSwap = null;
    if (member) assignSeat(member, token, target);
    else {
      hostSeat = seat = target;
      players[target] = playerName();
      seatNames[target] = players[target];
      seatAvatars[target] = playerAvatar();
    }
    broadcast();
  }
  function requestSeat(target, member, token) {
    if (game || ranked || rankStarting || seating !== "choose" || !seats.includes(target)) return;
    if (canTakeSeat(target, null)) {chooseSeat(target, member, token); return;}
    const from = member ? member.seat : hostSeat;
    if (!reseating || seatSwap || !players[target] || !seats.includes(from) || from === target) return;
    seatSwap = {from, to:target};
    broadcast();
  }
  function answerSwap(player, accept) {
    if (!reseating || !seatSwap || seatSwap.to !== player || game || ranked || rankStarting) return;
    const {from, to} = seatSwap;
    seatSwap = null;
    if (accept && players[from] && players[to]) {
      const order = [...seats];
      [order[from], order[to]] = [order[to], order[from]];
      applySeatOrder(order);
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
      viewerId:validToken(connection.metadata?.viewerId) ? connection.metadata.viewerId : token,
      seat:previous?.seat ?? null, lastChat:previous?.lastChat || 0, peerId:connection.peer, voice:connection.metadata?.voice === true,
      mic:connection.metadata?.mic === true, listening:connection.metadata?.listening === true, dice:connection.metadata?.dice === true,
      ticket:validTicket(connection.metadata?.ratingTicket) ? connection.metadata.ratingTicket : null,
      watchOnly:connection.metadata?.watchOnly === true};
    if (member.seat !== null) {
      assignSeat(member, token, member.seat);
    }
    else if (!member.watchOnly && (seatTokens.includes(token) || !connection.metadata?.spectator && (game || ranked || seating === "random"))) claim(member, token);
    function disconnect(leaving = false) {
      if (connections.get(token) !== member) return;
      connections.delete(token);
      const {seat} = member;
      if (seat !== null) {
        rankStartError = "";
        players[seat] = null;
        awayUntil[seat] = !leaving ? Date.now() + seatReconnectGrace : 0;
        if (seatSwap?.from === seat || seatSwap?.to === seat) seatSwap = null;
        if (state?.turn === seat) cardPreview = null;
        if (leaving) {
          if (!ranked && !rankStarting) seatTokens[seat] = null;
          seatAvatars[seat] = null;
          seatNames[seat] = null;
          if (game?.pause) game.pause.players[seat] = null;
        }
      }
      if (leaving) member.link.stop();
      broadcast();
      scheduleSeatExpiry();
    }
    member.link = RoomNetwork.watch(connection, message => {
      if (connections.get(token) !== member) return;
      if (message.kind === "leave" || (message.kind === "watcher-exit" && member.seat === null)) disconnect(true);
      else if (message.kind === "rating-ticket") {
        const ticket = validTicket(message.ticket) ? message.ticket : null;
        if (member.ticket !== ticket) {
          member.ticket = ticket;
          if (member.seat !== null) rankStartError = "";
          checkRankSeat(member, token);
          broadcast(false);
        } else sendRoom(member);
      }
      else if (message.kind === "avatar-photo" && isPhotoAvatar(message.image) && member.avatar !== message.image) {
        member.avatar = message.image;
        if (member.seat !== null) {
          seatAvatars[member.seat] = member.avatar;
          broadcast();
        }
      }
      else if (message.kind === "voice" && typeof message.joined === "boolean") {
        member.voice = message.joined;
        member.mic = message.mic === true;
        member.listening = message.listening === true;
        broadcast(false);
      } else if (message.kind === "card-preview" && member.seat !== null && typeof message.raised === "boolean" && typeof message.key === "string") {
        const key = selectionKey(state);
        const [match, deal, turn, counts] = message.key.split(":");
        const valid = ranked ? match === ranked.id && Number(turn) === member.seat && /^\d{1,4}$/.test(deal) && /^\d{1,2}(?:\.\d{1,2}){3}$/.test(counts)
          : state?.turn === member.seat && key === message.key;
        if (valid) setCardPreview(message.key, message.raised);
      }
      else if (message.kind === "chat" || message.kind === "reaction" || message.kind === "sticker") {
        if (Date.now() - member.lastChat < 650) return;
        const reaction = message.kind !== "chat";
        let text = message.text, sticker;
        if (message.kind === "reaction" && !reactions.valid(text)) return;
        if (message.kind === "sticker") {
          if (!TableStickers.valid(message.id)) return;
          sticker = message.id;
          text = TableStickers.label(sticker);
        }
        if (addChat(member.name, member.seat, text, reaction, sticker)) member.lastChat = Date.now();
      } else if (message.kind === "choose-seat") {
        if (member.seat === null && !ranked && !rankStarting && seats.includes(message.seat) && canTakeSeat(message.seat, game)) {
          if (!game?.dice || member.dice) {
            assignSeat(member, token, message.seat);
            broadcast();
          }
        } else if (!message.sit) requestSeat(message.seat, member, token);
        sendRoom(member, message.request);
      } else if (message.kind === "seat-swap" && member.seat !== null && typeof message.accept === "boolean") {
        answerSwap(member.seat, message.accept);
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
  function addChat(name, from, text, reaction = false, sticker) {
    if (typeof text !== "string" || !text.trim()) return false;
    chat = [...chat.slice(-39), {name, seat:from, text:text.trim().slice(0, 240), time:Date.now(), reaction, sticker}];
    broadcast(false);
    return true;
  }
  function receiveChat(message) {
    chat = message.chat;
    if (Number.isFinite(message.chatTime)) chatClock = {time:message.chatTime, received:performance.now()};
  }
  function reactionFace(text) {
    return text === "🫪" ? '<img class="reaction-face" src="assets/reaction-distorted.png" alt="">' : esc(text);
  }
  function reactionMarkup(entry) {
    return TableStickers.valid(entry.sticker)
      ? `<table-sticker class="table-sticker" role="img" aria-label="${esc(TableStickers.label(entry.sticker))}">${TableStickers.art(entry.sticker, {playback:true})}</table-sticker>`
      : `<span class="reaction-emoji" data-emoji="${esc(entry.text)}" role="img" aria-label="${esc(reactions.defaults.get(entry.text) || entry.text)}">${reactionFace(entry.text)}</span>`;
  }
  function paintReaction(slot, markup) {
    slot.innerHTML = markup;
    const reaction = slot.querySelector(".reaction-emoji, .table-sticker");
    const effect = reaction?.getAnimations?.()[0]?.effect;
    if (!effect) return;
    const frames = effect.getKeyframes(), timing = effect.getTiming();
    // A script-owned animation keeps its playhead when the table redraw moves the node.
    reaction.style.animation = "none";
    reaction.animate(frames, {...timing, fill:"none"});
  }
  function fitAvatarEmojis() {
    for (const emoji of screen.querySelectorAll(".avatar-reaction > .reaction-emoji")) {
      const slot = emoji.parentElement, avatar = slot.parentElement;
      // Layout coordinates stay on the same axis when the viewport is manually rotated.
      let center = avatar.offsetWidth / 2;
      for (let box = avatar; box && box !== viewport; box = box.offsetParent) {
        center += box.offsetLeft + (box.offsetParent?.clientLeft || 0);
      }
      // At their peak the pop and wiggle reach 1.7 times the glyph box including rotation.
      const half = Math.min(viewport.clientWidth / 2, .85 * Math.max(emoji.offsetWidth, emoji.offsetHeight) + 4);
      const bounded = Math.max(half, Math.min(center, viewport.clientWidth - half));
      slot.style.setProperty("--emoji-inset", `${bounded - center}px`);
    }
  }
  new ResizeObserver(fitAvatarEmojis).observe($("gameLayout"));
  function hasCompanyAtTable() {
    return Boolean(room) && seats.filter(i => players[i] || (awayUntil[i] || 0) > Date.now()).length > 1;
  }
  function resetTableReactions() {
    clearTimeout(speechTimer);
    reactionQueues.clear();
    seenReactions.clear();
    reactionSessionStart = undefined;
  }
  function enqueueReaction(entry, showEmojis) {
    const id = JSON.stringify([entry.time, entry.seat, entry.name, entry.sticker || entry.text]);
    if (seenReactions.has(id)) return;
    seenReactions.add(id);
    // Each snapshot contains at most 40 messages. Remember overlapping snapshots and reconnects.
    if (seenReactions.size > 120) seenReactions.delete(seenReactions.values().next().value);
    const duration = entry.sticker ? 6000 : 3000;
    if (entry.time + duration <= reactionSessionStart) return;
    if (entry.seat !== null && (!seats.includes(entry.seat) || entry.name !== (players[entry.seat] || displayName(entry.seat))
        || !entry.sticker && !showEmojis)) return;
    const slot = entry.seat === null ? "spectatorReaction" : `avatarReaction${entry.seat}`;
    const queue = reactionQueues.get(slot) || [];
    // Quick emoji replace one another. Uploaded stickers keep their place until playback finishes.
    if (queue.length && !queue.at(-1).media) queue.pop();
    queue.push({entry, id, duration, media:A.enabled && A.isStickerId(entry.sticker)});
    reactionQueues.set(slot, queue);
  }
  screen.addEventListener("sticker-playback-ended", event => {
    const slot = event.target.closest(reactionSlots);
    const queue = reactionQueues.get(slot?.id);
    if (!queue?.[0]?.media || queue[0].id !== slot.dataset.reaction) return;
    queue.shift();
    updateSpeech();
  });
  function updateSpeech() {
    clearTimeout(speechTimer);
    if (!state || !screen.querySelector(".game-screen")) return;
    const local = performance.now();
    const now = chatClock ? chatClock.time + local - chatClock.received : Date.now();
    reactionSessionStart ??= now;
    const latest = new Map();
    const showEmojis = hasCompanyAtTable();
    let next = Infinity;
    for (const entry of chat) {
      if (entry.reaction) enqueueReaction(entry, showEmojis);
      else if (entry.time + 5000 > now && seats.includes(entry.seat) && entry.name === (players[entry.seat] || displayName(entry.seat))) {
        latest.set(entry.seat, entry);
      }
    }
    for (const bubble of screen.querySelectorAll("[data-seat-chat]")) {
      const entry = latest.get(Number(bubble.dataset.seatChat));
      const text = entry?.text ?? "";
      if (text !== bubble.textContent) bubble.textContent = text;
      if (entry) next = Math.min(next, entry.time + 5000 - now);
    }
    for (const slot of screen.querySelectorAll(reactionSlots)) {
      const queue = reactionQueues.get(slot.id);
      const spectator = slot.id === "spectatorReaction";
      while (queue?.length) {
        const {entry, until} = queue[0];
        const samePlayer = spectator || entry.name === (players[entry.seat] || displayName(entry.seat));
        if (samePlayer && (spectator || entry.sticker || showEmojis) && (until === undefined || local < until)) break;
        queue.shift();
      }
      const current = queue?.[0];
      if (queue && !current) reactionQueues.delete(slot.id);
      if (spectator) $("audienceBar").hidden = seat !== null && watchers.length === 0 && !current;
      if (current && !current.media) {
        current.until ??= local + current.duration;
        next = Math.min(next, current.until - local);
      }
      const id = current?.id || "";
      if (id !== (slot.dataset.reaction || "")) {
        slot.dataset.reaction = id;
        const sender = current && spectator ? `<span class="spectator-sender"><small>Зритель</small><strong>${esc(current.entry.name)}</strong></span>` : "";
        paintReaction(slot, current ? sender + reactionMarkup(current.entry) : "");
      }
    }
    fitAvatarEmojis();
    if (Number.isFinite(next)) speechTimer = setTimeout(updateSpeech, Math.max(25, next));
  }
  function sendReaction(text, sticker) {
    if (!room || waitingForState || !state || seat !== null && !sticker && !hasCompanyAtTable()) return false;
    if (mode === "guest" || network?.cloud) return network?.send(sticker ? {kind:"sticker", id:sticker} : {kind:"reaction", text});
    if (seat === null) return false;
    const last = chat.findLast(entry => entry.seat === seat && entry.reaction);
    return Date.now() - (last?.time ?? 0) > 650 && addChat(players[seat], seat, text, true, sticker);
  }
  function openStickers(pane = "common") {
    TableStickers.open({present:showModal, signIn:() => openAccount(), changed:reactionPicker.refreshStickers, escape:esc, pane});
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
      const external = mode === "guest" || network?.cloud;
      if (external && (waitingForState || !network.send({kind:"chat", text:message}))) {
        $("chatError").textContent = "Связь восстанавливается. Попробуй отправить чуть позже.";
        return;
      }
      if (!external && mode === "host") addChat(players[hostSeat], hostSeat, message);
      input.value = "";
      $("chatError").textContent = "";
    };
  }
  function roomButtons() {
    if (!room) return "";
    return button("chat", "Чат", "quiet") + button("watchers", `Зрители · ${watchers.length}`, "quiet")
      + (network?.cloud ? button("roomAlerts", "Уведомления", "quiet") : "")
      + (network?.cloud && seat === null && state && state.phase !== "over" && !serverInfo?.substitution
        ? button("offerSubstitute", "Предложить замену", "quiet") : "")
      + (managesTable() && !ranked ? button("botsToggle", botsEnabled ? "Боты вкл." : "Боты выкл.", "quiet") : "")
      + (A.enabled ? "" : button("invite", "Пригласить", "quiet"));
  }
  function openSubstitution() {
    if (ranked && !A.signedIn) {
      openAccount(false, "Войди в аккаунт, чтобы заменить игрока в рейтинговой партии.");
      return;
    }
    showModal(`<h2>Кого заменить?</h2><ul id="substitutionChoices" class="members">${seats.filter(i => players[i]).map(i =>
      `<li><strong>${esc(displayName(i))}</strong>
        <button type="button" class="quiet" data-replace-seat="${i}">Предложить</button></li>`).join("")}</ul>`);
    $("substitutionChoices").onclick = event => {
      const target = event.target.closest("[data-replace-seat]");
      if (target && network.send({kind:"substitute-offer", seat:Number(target.dataset.replaceSeat)})) dialog.close();
    };
  }
  function substitutionMarkup() {
    const offer = serverInfo?.substitution;
    if (!offer || state?.phase === "over") return "";
    return offer.incoming ? `<div class="controls seat-substitution"><p><strong>${esc(offer.from)}</strong> хочет занять твоё место.
      ${ranked ? "Изменение рейтинга за это место будет начислено тебе." : ""}</p>
      <div class="actions">${button("acceptSubstitute","Передать место","primary")}${button("declineSubstitute","Отклонить","quiet")}</div></div>`
      : `<p class="notice seat-substitution" role="status">Предложение отправлено игроку ${esc(displayName(offer.seat))}.</p>`;
  }
  function openNotificationControls() {
    showModal(`<h2>Уведомления стола</h2><p>${seat === null ? "Получай сигнал, когда игрок зовёт всех за стол." :
      "Телефон сообщит, когда сядет четвёртый игрок, закончится перекур или кто-то позовёт за стол."}</p>
      ${button("pushSwitch", "Включить push", "secondary")}<p id="pushStatus" class="muted" role="status"></p>
      <section id="callPlayers"><h3>Позвать к игре</h3><p>Сообщение «Игра началась» увидят игроки и зрители этого стола. Тем, кто включил push, оно придёт и в фоне. Отправить его можно раз в минуту.</p>
      ${button("announceStart", "Сообщить о начале игры", "primary")}<p id="announceStatus" role="status"></p></section>`);
    on("pushSwitch", () => TableNotifications.toggle());
    on("announceStart", async () => {
      if (!notificationRoom || sendingCall || seat === null || notifyStartAt > matchTimeNow()) return;
      const {code, identity} = notificationRoom;
      const token = identity.token;
      sendingCall = true;
      $("announceStatus").textContent = "Отправляем…";
      paintNotificationControls();
      try {
        const result = await A.room(code, {kind:"notify-start", token});
        if (notificationRoom?.identity.token !== token || notificationRoom.code !== code) return;
        notifyStartAt = result.notifyStartAvailableAt || matchTimeNow() + 60000;
        if ($("announceStatus")) $("announceStatus").textContent = "Сигнал отправлен за стол.";
      } catch (error) {
        if (notificationRoom?.identity.token !== token || notificationRoom.code !== code) return;
        if (error.code === "notify-cooldown") notifyStartAt = error.retryAt || matchTimeNow() + 60000;
        if ($("announceStatus")) $("announceStatus").textContent = error.message;
      } finally {
        if (notificationRoom?.identity.token === token && notificationRoom.code === code) {
          sendingCall = false;
          paintNotificationControls();
        }
      }
    });
    paintNotificationControls();
  }
  function paintNotificationControls() {
    clearTimeout(noticeTimer);
    const control = $("pushSwitch");
    if (!dialog.open || !control || !notificationRoom) return;
    const status = TableNotifications.status();
    control.disabled = status.busy || !status.available && !status.enabled;
    control.textContent = status.enabled ? "Выключить push" : "Включить push";
    control.setAttribute("aria-pressed", String(status.enabled));
    $("pushStatus").textContent = status.message || "";
    $("callPlayers").hidden = seat === null;
    if (seat === null) return;
    const seconds = Math.max(0, Math.ceil((notifyStartAt - matchTimeNow()) / 1000));
    $("announceStart").disabled = sendingCall || waitingForState || seconds > 0;
    $("announceStart").textContent = seconds ? `Можно повторить через ${seconds} с` : "Сообщить о начале игры";
    if (seconds && !document.hidden) noticeTimer = setTimeout(paintNotificationControls, 1000);
  }
  window.addEventListener("table-notifications-changed", () => {
    if (notificationRoom && TableNotifications.status().enabled) {
      const {code, identity, owner} = notificationRoom;
      keepSavedRoom(code, identity, owner, serverInfo?.title);
    }
    paintNotificationControls();
  });
  function voicePanel() {
    return room ? '<div id="voiceControls" class="voice-controls"></div>' : "";
  }
  function voiceBadge(kind, status, detailed) {
    const descriptions = kind === "mic" ? {on:"Микрофон включён", off:"Микрофон выключен", paused:"Микрофон на паузе"}
      : {on:"Слышит голосовой чат", off:"Голосовой чат не слышен", pending:"Звук подключается", paused:"Голосовой чат на паузе"};
    const text = descriptions[status];
    return `<span class="voice-state ${kind}-state ${status}" role="img" aria-label="${text}" title="${text}">
      <span class="voice-glyph ${kind}" aria-hidden="true"></span>${detailed ? `<small>${text}</small>` : ""}</span>`;
  }
  function voiceBadges(peer, paused = false, detailed = false) {
    const mic = paused ? "paused" : peer?.mic ? "on" : "off";
    const headphones = paused ? "paused" : peer?.listening ? "on" : peer?.joined ? "pending" : "off";
    return voiceBadge("mic", mic, detailed) + voiceBadge("headphones", headphones, detailed);
  }
  function paintWatchers() {
    const control = $("watchers"), list = $("watchersList");
    if (control) control.textContent = `Зрители · ${watchers.length}`;
    if (list) list.innerHTML = watchers.length ? `<ul class="members watcher-list">${watchers.map((watcher, i) =>
      `<li data-voice-viewer="${i}"><strong>${esc(watcher.name)}</strong><span class="voice-indicators detailed">${voiceBadges(watcher, false, true)}</span></li>`).join("")}</ul>`
      : '<p class="muted">Зрителей пока нет.</p>';
    if (list) paintSpeaking();
  }
  function paintSpeaking() {
    for (const target of document.querySelectorAll("[data-voice-seat], [data-voice-viewer]")) {
      const mic = target.querySelector(".mic-state.on");
      if (!mic) continue;
      const ids = target.dataset.voiceViewer === undefined
        ? [voiceRoster.find(peer => peer.seat === Number(target.dataset.voiceSeat))?.id]
        : watchers[Number(target.dataset.voiceViewer)]?.peers ?? [];
      mic.classList.toggle("speaking", ids.some(id => voice.speaking(id)));
    }
    $("microphone")?.classList.toggle("speaking", voice.speaking(network?.id) && !voice.forcedMute);
  }
  function paintLiveRoom() {
    updateSpeech();
    refreshVoice();
    paintWatchers();
    for (const target of screen.querySelectorAll("[data-voice-seat]")) {
      const i = Number(target.dataset.voiceSeat);
      const peer = voiceRoster.find(peer => peer.seat === i);
      const badges = voiceBadges(peer && {...peer, joined:true}, state?.phase === "trump" && state.turn === i);
      if (target.dataset.status !== badges) {
        target.dataset.status = badges;
        target.innerHTML = badges;
      }
    }
    paintSpeaking();
    paintCardPreview();
  }
  function voiceChanged() {
    paintVoice();
    if (network?.cloud) network.advertiseVoice(voice.active, voice.microphoneReady, voice.listening);
    else if (mode === "host") broadcast(false);
    else if (mode === "guest") network?.advertiseVoice(voice.active, voice.microphoneReady, voice.listening);
  }
  function paintVoice() {
    const panel = $("voiceControls");
    if (!panel) return;
    const signature = JSON.stringify([voice.active, voice.microphoneOn, voice.microphoneReady, voice.forcedMute, voice.playbackBlocked, voice.error]);
    if (panel.dataset.signature === signature) return;
    panel.dataset.signature = signature;
    panel.innerHTML = `<button id="voice" class="quiet" aria-label="${voice.active ? "Выйти из голосового чата" : "Голосовой чат"}"
      aria-pressed="${voice.active}">${voice.active ? "Выйти из голоса" : "Голос"}</button>
      ${voice.active ? `<button id="microphone" class="quiet" aria-pressed="${voice.microphoneReady && !voice.forcedMute}">${voice.forcedMute ? "Микрофон на паузе" : voice.microphoneOn ? "Микрофон вкл." : "Микрофон выкл."}</button>` : ""}
      ${voice.active && voice.playbackBlocked && !voice.forcedMute ? button("voiceAudio", "Включить звук чата", "secondary") : ""}
      ${voice.forcedMute ? '<p class="voice-status" role="status">Микрофон и звук на паузе до выбора козыря.</p>' : ""}
      ${voice.error ? `<p class="voice-status notice" role="status">${esc(voice.error)}</p>` : ""}`;
    on("voice", () => {
      if (waitingForState && !voice.active) return;
      voice.toggle();
    });
    on("microphone", voice.toggleMicrophone);
    on("voiceAudio", voice.resumeAudio);
  }
  function refreshVoice() {
    const chooser = state?.phase === "trump" ? state.turn : null;
    GameSound.muteForTrump(chooser !== null && chooser === seat);
    voice.update(voiceRoster, seat, chooser, waitingForState);
    paintVoice();
  }
  function takeSeatButton() {
    return !ranked && seat === null && seats.some(i => canTakeSeat(i, state))
      ? button("takeSeat", "Занять место") : "";
  }
  function refreshSeatPicker(open = false) {
    if (seat !== null || ranked || serverInfo?.rankedId) {
      if (dialog.open && $("seatPicker")) dialog.close();
      return;
    }
    if (open && !dialog.open) {
      const rows = seats.map(i => `<li><div><strong>Место ${i + 1}</strong><br><small></small></div>
        <button class="secondary" data-sit-at="${i}" aria-label="Сесть на место ${i + 1}">Сесть</button></li>`).join("");
      showModal(`<h2>Выбери место</h2><p class="muted" id="seatPickerHint"></p><ul class="members" id="seatPicker">${rows}</ul><p class="notice" role="status" id="seatPickerNotice"></p>`);
      $("seatPicker").onclick = event => {
        const control = event.target.closest("[data-sit-at]");
        if (!control || waitingForState) return;
        const target = Number(control.dataset.sitAt);
        if (network?.send({kind:"choose-seat", seat:target, sit:true})) {
          $("seatPickerNotice").textContent = `Занимаем место ${target + 1}…`;
          for (const choice of $("seatPicker").querySelectorAll("button")) choice.disabled = true;
        }
      };
    }
    const picker = $("seatPicker");
    if (!picker || !dialog.open) return;
    $("seatPickerHint").textContent = !state && seating === "random" ? "Ведущий выбрал случайную рассадку. Места перемешиваются перед каждой партией." : "Места 1 и 3 играют в паре против мест 2 и 4.";
    for (const i of seats) {
      const free = canTakeSeat(i, state);
      const row = picker.children[i], choice = row.querySelector("button");
      row.querySelector("small").textContent = free ? (isBot(i, state) ? "Бот · " + bots[i] : "Свободно") : (players[i] || seatNames[i] || "Занято");
      choice.hidden = !free;
      choice.disabled = !free || waitingForState;
    }
    $("seatPickerNotice").textContent = networkStatus || (seats.some(i => canTakeSeat(i, state)) ? "" : "Все места заняты. Ты можешь остаться зрителем.");
  }
  function wireRoomButtons() {
    on("chat", openChat);
    on("offerSubstitute", openSubstitution);
    const offer = serverInfo?.substitution;
    const answer = accept => network?.send({kind:"substitute-answer", id:offer?.id, accept});
    on("acceptSubstitute", () => answer(true));
    on("declineSubstitute", () => answer(false));
    on("roomAlerts", openNotificationControls);
    on("invite", invite);
    on("watchers", () => {showModal('<h2>Зрители</h2><div id="watchersList" aria-live="polite"></div>'); paintWatchers();});
    $("botsToggle")?.setAttribute("aria-pressed", String(botsEnabled));
    on("botsToggle", () => {
      if (network?.cloud) {network.send({kind:"settings", bots:!botsEnabled}); return;}
      if (mode !== "host" || ranked || rankStarting) return;
      botsEnabled = !botsEnabled;
      gameChanged();
    });
    on("takeSeat", () => {if (!waitingForState) refreshSeatPicker(true);});
  }
  function displayName(i) {return (ranked && serverInfo?.seatNames[i]) || ranked?.names?.[i] || players[i] || state?.pause?.players[i]
    || (isBot(i, state) ? bots[i] : seatNames[i] || `Место ${i+1}`);}
  function openCustomGame() {
    const scores = serverInfo.startScores ?? [0,0,0,0];
    showModal(`<h2>Своя игра</h2><form id="customGameForm" class="custom-game-form">
      <p class="muted">Начальные очки игроков</p>
      ${seats.map(i => `<label>${esc(displayName(i))}<input name="score" type="number" inputmode="text" min="-999" max="40" step="1" value="${scores[i]}" required></label>`).join("")}
      <label class="custom-rating"><input name="rated" type="checkbox" ${serverInfo.rated !== false ? "checked" : ""}> С рейтингом</label>
      <p class="muted">Рейтинг начисляется за партию с четырьмя разными аккаунтами.</p>
      <button class="primary" type="submit">Сохранить</button></form>`);
    $("customGameForm").onsubmit = event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      if (network?.cloud && serverInfo?.owner && !state && !ranked && network.send({kind:"custom", rated:form.has("rated"), scores:form.getAll("score").map(Number)})) dialog.close();
    };
  }
  function renderSeatDraw(draw) {
    const actors = i => esc(displayName(i));
    const names = pair => pair.map(actors).join(" и ");
    const other = draw.high ? seats.filter(i => !draw.high.includes(i)) : [];
    const waiting = draw.waiting.includes(seat);
    screen.innerHTML = `<section class="panel table-lobby seat-draw">
      <h2>Жеребьёвка картами</h2>
      <p class="muted">${draw.high ? "Пары определены. Далее броски костей за козырь."
        : draw.round > 1 ? "Одинаковые ранги оказались на границе. Отмеченные игроки тянут ещё раз."
        : "Туз старший. Две старшие карты образуют одну пару, две младшие — другую."}</p>
      <ul class="members">${seats.map(i => `<li><div class="member-profile">${avatarForSeat(i)}<div>
        <strong>${actors(i)}${i === seat ? " · ты" : ""}</strong>
        ${draw.waiting.includes(i) ? `<small>${draw.round > 1 ? "Тянет снова" : "Тянет карту"}</small>` : ""}
        </div></div>${draw.cards[i] ? card(draw.cards[i],"seat-draw-card")
          : '<span class="card-back seat-draw-card" aria-hidden="true"></span>'}</li>`).join("")}</ul>
      ${draw.high ? `<div class="seat-draw-pairs"><p>Старшие · <strong>${names(draw.high)}</strong></p>
        <p>Младшие · <strong>${names(other)}</strong></p></div>` : waiting
        ? button("drawSeat", draw.round > 1 ? "Вытянуть ещё карту" : "Вытянуть карту") : ""}
      ${statusMarkup()}
      <div class="actions">${roomButtons()}${button("leave","Выйти из комнаты","quiet")}</div>${voicePanel()}</section>`;
    if ($("drawSeat")) $("drawSeat").disabled = waitingForState;
    on("drawSeat", () => {
      if (network.send({kind:"draw-seat", id:draw.id, round:draw.round})) $("drawSeat").disabled = true;
    });
    on("leave", leave);
    wireRoomButtons();
    paintLiveRoom();
  }
  function lobby() {
    if (screen.querySelector(".game-screen") && trickDisplay.beforeLobby()) {
      // The server has already cleared the game. Retain the four visible cards
      // until their paint window expires, without accepting another table action.
      for (const control of screen.querySelectorAll(".game-screen :is(button, input):not(#leave, #tournamentBracket)")) {
        control.disabled = true;
      }
      return;
    }
    if (screen.querySelector(".game-screen")) resetTableReactions();
    trickDisplay.reset();
    const scroll = screen.querySelector(".table-lobby") ? viewport.scrollTop : 0;
    if (serverInfo?.seatDraw) {
      renderSeatDraw(serverInfo.seatDraw);
      viewport.scrollTop = scroll;
      return;
    }
    const seatingChoice = managesTable() ? `<label>Рассадка<select id="seating">
      <option value="random" ${seating === "random" ? "selected" : ""}>Случайная</option>
      <option value="choose" ${seating === "choose" ? "selected" : ""}>Выбор мест</option></select></label>` : "";
    const showStartingScore = serverInfo?.startScores?.some(score => score !== 0);
    const seatChoices = players.map((name, i) => {
      const label = `Место ${i + 1}`;
      const desc = !name ? (isBot(i, null) ? "Бот" : "Свободно") : i === seat ? "Ты" : "За столом";
      const choose = seating === "choose" && !waitingForState && canTakeSeat(i, null);
      const swap = seating === "choose" && reseating && !seatSwap && seat !== null && i !== seat && name && !waitingForState;
      return `<li><div class="member-profile">${avatarForSeat(i)}<div><small>${label}</small><strong>${esc(name || displayName(i))}</strong>
        ${showStartingScore ? `<small>Начальные очки ${serverInfo.startScores[i]}</small>` : ""}
        ${A.enabled && name && serverInfo?.rated !== false ? `<small data-rank-seat="${i}"></small>` : ""}</div>
        ${name ? `<span class="voice-indicators" data-voice-seat="${i}"></span>` : ""}</div>
        <div class="seat-options"><small>${desc}</small>${choose || swap ? `<button data-seat-choice="${i}" class="quiet">${swap ? "Обмен" : "Выбрать"}</button>` : ""}</div></li>`;
    }).join("");
    const swapNotice = seatSwap && (seatSwap.from === seat || seatSwap.to === seat) ? `<div class="rank-lobby">
      <p>${seatSwap.to === seat ? `${esc(displayName(seatSwap.from))} предлагает поменяться местами.` : `Ждём ответа от ${esc(displayName(seatSwap.to))}.`}</p>
      ${seatSwap.to === seat ? `<div class="actions">${button("acceptSwap","Поменяться","secondary")}${button("declineSwap","Отклонить","quiet")}</div>` : ""}</div>` : "";
    screen.innerHTML = `<section class="panel table-lobby"><div class="lobby-roster">
      <h2 id="roomcode">${A.enabled ? "Стол " + esc(serverInfo?.title || players[hostSeat] || "") : "Комната"}</h2>
      ${A.enabled ? "" : `<div><p class="muted">Код для друзей</p><span class="roomcode">${room}</span></div>`}
      <ul class="members">${seatChoices}</ul></div>
      <div class="lobby-settings">${seatingChoice}
      <p class="muted">${seating === "random" ? "Перед каждой партией пары определяются жеребьёвкой картами." : "Места 1 и 3 играют против 2 и 4."}</p>
      ${swapNotice}
      ${serverInfo?.owner ? button("customGame", "Своя игра", "secondary") : ""}
      <p class="muted">${managesTable() ? (botsEnabled ? "Если игроков меньше четырёх, свободные места займут боты." : "Боты выключены. За столом должно быть четверо.") : "Ждём начала партии."}</p>
      ${statusMarkup()}${managesTable() && seat !== null ? button("start","Начать партию") : takeSeatButton()}
      ${A.enabled ? '<div class="rank-lobby" id="rankLobby"></div>' : ""}
      <div class="actions">${roomButtons()}${button("leave","Выйти из комнаты","quiet")}</div>${voicePanel()}</div></section>`;
    on("start", start); on("leave", leave);
    on("customGame", openCustomGame);
    if ($("start")) $("start").disabled = waitingForState || !botsEnabled && !players.every(Boolean);
    if ($("seating")) $("seating").onchange = event => {
      if (network?.cloud) network.send({kind:"settings", seating:event.target.value});
      else {seating = event.target.value; seatSwap = null; broadcast();}
    };
    const respond = accept => {
      if (mode === "host" && !network?.cloud) answerSwap(seat, accept);
      else if (!waitingForState) network.send({kind:"seat-swap", accept});
    };
    on("acceptSwap", () => respond(true));
    on("declineSwap", () => respond(false));
    screen.querySelectorAll("[data-seat-choice]").forEach(control => {
      control.onclick = () => {
        const target = Number(control.dataset.seatChoice);
        if (mode === "host" && !network?.cloud) requestSeat(target);
        else if (!waitingForState) network.send({kind:"choose-seat", seat:target});
      };
    });
    wireRoomButtons();
    paintLiveRoom();
    paintRankLobby();
    viewport.scrollTop = scroll;
  }
  function matchSeatOrder() {
    if (seating !== "random") return seats;
    const now = Date.now();
    const occupied = seats.map(i => {
      if (i === hostSeat) return "host";
      return players[i] || awayUntil[i] > now ? seatTokens[i] : null;
    });
    const draw = G.startSeatDraw();
    while (draw.waiting.length) G.drawSeatCard(draw, draw.waiting[0]);
    return G.seatOrder(occupied, draw.high);
  }
  function applySeatOrder(source) {
    players = source.map(i => players[i]);
    seatTokens = source.map(i => seatTokens[i]);
    seatAvatars = source.map(i => seatAvatars[i]);
    seatNames = source.map(i => seatNames[i]);
    awayUntil = source.map(i => awayUntil[i]);
    for (const member of connections.values()) {
      if (member.seat !== null) member.seat = source.indexOf(member.seat);
    }
    hostSeat = seat = source.indexOf(hostSeat);
  }
  function roomUsesDice() {
    return [...connections.values()].every(member => member.seat === null || member.dice);
  }
  function start() {
    if (network?.cloud) {if (managesTable()) network.send({kind:"start"}); return;}
    if (mode === "guest" || ranked || rankStarting || mode === "host" && (game || !botsEnabled && !players.every(Boolean))) return;
    if (A.enabled && mode === "host" && players.every(Boolean)) {startRanked(); return;}
    if (mode === "host") applySeatOrder(matchSeatOrder());
    rankStartId = null;
    reseating = false;
    seatSwap = null;
    clearMatchEffect();
    GameSound.reset();
    game = roomUsesDice() ? G.startDice() : G.deal(null);
    gameChanged();
  }
  function gameChanged() {
    revision++;
    cardPreview = null;
    broadcast();
  }
  function applyAction(player, action) {
    if (!G.act(game, player, action)) return false;
    if (action.type === "trump") game.trumpBy = displayName(player);
    gameChanged();
    return true;
  }
  function mayResume(player, pause) {
    return player === hostSeat || player === pause.seat || Boolean(serverInfo?.manages && player === seat);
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
    else if (mode === "guest" || network?.cloud) network.send({kind:"pause-game", paused});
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
    member.link.send({kind:"room", seat:member.seat, hostSeat, seating, players:[...players], avatars, revision, chat, chatTime:Date.now(),
      state:game ? G.view(game, member.seat) : null, voice:voiceRoster, watchers, seatNames, awayUntil,
      botsEnabled, reseating, seatSwap, cardPreview, ticketAccepted:Boolean(member.ticket),
      accountSeats:game || ranked ? undefined : checkedAccounts(),
      rankedId:ranked?.id, resync:true, ack:Number.isSafeInteger(ack) ? ack : undefined});
  }
  function saveHostSession() {
    saveSession({mode:"host", room, game, seatTokens, seatAvatars, seatNames, awayUntil, revision, chat, hostSeat, seating, botsEnabled, reseating,
      rankStartId, rankedId:ranked?.id, tableKey:publicTable?.key, name:players[hostSeat]});
  }
  function broadcast(paint = true) {
    if (mode === "host") {
      const members = [...connections.values()];
      voiceRoster = members.filter(member => member.voice)
        .map(member => ({id:member.peerId, seat:member.seat, mic:member.mic, listening:member.listening}));
      const viewers = new Map();
      for (const member of members) {
        if (member.seat !== null) continue;
        const previous = viewers.get(member.viewerId);
        viewers.set(member.viewerId, {
          name:member.name,
          joined:previous?.joined === true || member.voice,
          peers:[...previous?.peers ?? [], ...(member.voice && member.peerId ? [member.peerId] : [])],
          mic:previous?.mic === true || member.voice && member.mic,
          listening:previous?.listening === true || member.voice && member.listening
        });
      }
      watchers = [...viewers.values()];
      if (voice.active && network?.id) voiceRoster.push({id:network.id, seat:hostSeat, mic:voice.microphoneReady, listening:voice.listening});
      saveHostSession();
      publishTable();
    }
    if (mode === "solo") saveSession({mode:"solo", game, revision, name:players[0]});
    for (const member of connections.values()) sendRoom(member);
    updateChat();
    if (!paint) {paintLiveRoom(); paintRankLobby(); return;}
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
    const scheduled = game, scheduledRevision = revision;
    const bot = (mode === "solo" || botsEnabled) && vacantSeat(game.turn, game);
    if (bot) TableBot.loadLocalModel();
    const delayUntil = bot ? awayUntil[game.turn] || 0 : 0;
    if (timer?.game === scheduled && timer.revision === revision && timer.bot === bot && timer.delayUntil === delayUntil) return;
    clearTimeout(timer?.id);
    const collect = game.phase === "trick" || game.phase === "roll-result";
    if (!collect && !(bot && ["roll","trump","bid","play"].includes(game.phase))) {timer = null; return;}
    const delay = game.phase === "roll-result" ? G.diceResultDelay : collect ? G.trickDisplayDelay : Math.max(620, delayUntil - Date.now());
    const id = setTimeout(() => {
      timer = null;
      if (game !== scheduled || revision !== scheduledRevision || game.pause) return;
      if (collect) {
        if (game.phase === "roll-result") G.finishDice(game);
        else G.collect(game, seats.map(displayName));
        gameChanged();
      } else if (isBot(game.turn, game)) applyAction(game.turn, TableBot.choose(G.view(game, game.turn)));
    }, delay);
    timer = {id, game:scheduled, revision:scheduledRevision, bot, delayUntil};
  }
  function action(type,value) {
    if (state?.pause || seat === null || waitingForState || trickDisplay.holding) return false;
    if (ranked) {
      if (ranked.sending || ranked.error || navigator.onLine === false) return false;
      rankedMove(type, value);
      return true;
    }
    if (network?.cloud || mode === "guest") return network.send({kind:"action", revision, action:{type,value}});
    return applyAction(seat, {type,value});
  }
  function signedRating(delta) {
    return delta < 0 ? `−${Math.abs(delta)}` : delta > 0 ? `+${delta}` : "0";
  }
  function scoreTable(table) {
    const changes = ranked && mode !== "tournament" && table.phase === "over" ? table.ratingChanges : null;
    return `<table class="scores"><thead><tr><th>Игрок</th><th>Ставка</th><th>Взятки</th><th>Очки</th></tr></thead><tbody>${seats.map(i => {
      const change = changes?.[i];
      const rating = change ? `<small class="match-rating">Рейтинг <span class="rating-after">${esc(change.after)}</span>
        <strong class="rating-change" data-direction="${Math.sign(change.delta)}" title="Изменение рейтинга">${change.delta === 0 ? "без изменений" : signedRating(change.delta)}</strong></small>` : "";
      const mine = i === seat && (!changes || !serverInfo || ranked.playerIds?.[i] === serverInfo.playerIds?.[i]);
      const name = changes ? ranked.names?.[i] ?? displayName(i) : displayName(i);
      return `<tr><td class="score-player">${esc(name)}${mine ? " · ты" : ""}${rating}</td><td>${table.bids[i] ?? "—"}</td><td>${table.tricks[i]}</td><td>${table.scores[i]}${table.delta.length ? ` (${table.delta[i] > 0 ? "+" : ""}${table.delta[i]})` : ""}</td></tr>`;
    }).join("")}</tbody></table>`;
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
    return !table.pause && ["roll", "trump", "bid", "play"].includes(table.phase);
  }
  function diceRoll(roll, big = false) {
    return `<span class="dice-roll${big ? " large" : ""}" aria-label="${roll[0]} и ${roll[1]}">
      <span aria-hidden="true">${diceFaces[roll[0] - 1]}${diceFaces[roll[1] - 1]}</span><strong>${roll[0] + roll[1]}</strong></span>`;
  }
  function showDice(dice) {
    return `<div class="dice-board"><strong>Кости за первый козырь</strong>
      ${dice.last === null ? '<span class="dice-idle" aria-hidden="true">⚄ ⚁</span>'
        : `<small>${esc(displayName(dice.last))}</small>${diceRoll(dice.rolls[dice.last], true)}`}</div>`;
  }
  function cardBacks(i, count) {
    if (i === seat || !count) return "";
    return `<div class="card-backs" data-backs="${i}" aria-label="Карт в руке: ${count}">
      ${'<span class="card-back" aria-hidden="true"></span>'.repeat(count)}</div>`;
  }
  function paintCardPreview() {
    const key = trickDisplay.holding ? null : selectionKey(state);
    for (const stack of screen.querySelectorAll("[data-backs]")) {
      stack.classList.toggle("card-raised", key !== null && cardPreview === key && Number(stack.dataset.backs) === state.turn);
    }
  }
  function clearMatchEffect() {
    clearTimeout(effectTimer);
    const layer = $("matchEffect");
    layer.className = "match-effect";
    layer.replaceChildren();
  }
  function matchEffect(result) {
    if (!result) return;
    clearMatchEffect();
    const layer = $("matchEffect");
    layer.classList.add(result);
    if (result === "win") {
      layer.innerHTML = Array.from({length:3}, (_, burst) => `<div class="firework" style="--x:${[24, 70, 47][burst]}%;--y:${[31, 40, 23][burst]}%;--wait:${burst * .19}s">
        ${Array.from({length:16}, (_, index) => {
          const radians = index * Math.PI / 8;
          const radius = 64 + index % 3 * 27;
          return `<i style="--dx:${Math.round(Math.cos(radians) * radius)}px;--dy:${Math.round(Math.sin(radians) * radius)}px;--hue:${(index * 29 + burst * 62) % 360}"></i>`;
        }).join("")}</div>`).join("");
    } else if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      layer.innerHTML = '<span class="crying-emoji">😭</span>';
    } else {
      layer.innerHTML = '<table-sticker class="loss-sticker" data-min-display-ms="4200"><img class="crying-emoji" data-play-once="assets/crying-emoji-9.gif?v=2" alt=""></table-sticker>';
      layer.firstElementChild.addEventListener("sticker-playback-ended", clearMatchEffect, {once:true});
      return;
    }
    effectTimer = setTimeout(clearMatchEffect, result === "loss" ? 4200 : 2900);
  }
  function returnToSeating() {
    stopRanked();
    state = game = null;
    reseating = true;
    seatSwap = null;
    clearTimeout(timer?.id);
    timer = null;
    clearMatchEffect();
    GameSound.reset();
    gameChanged();
  }
  function trumpBadge(table) {
    const s = table.trump;
    const player = s ? table.trumpBy || displayName((table.dealer + 1) % 4) : "";
    return `<div class="trump trump-badge${s ? ` chosen suit-${esc(s)}` : ""}">
      ${s ? `<span class="trump-symbol" aria-hidden="true">${G.symbols[s]}</span>` : ""}
      <div class="trump-copy"><span>Козырь</span><strong>${s ? G.suitNames[s] : "Выбирают"}</strong>
      ${player ? `<small title="${esc(player)}">${esc(player)}</small>` : ""}</div></div>`;
  }
  function controls(g) {
    const mine = g.turn === seat && !waitingForState;
    const selectingBid = canSelectBid(g) && !waitingForState;
    if (g.pause) {
      const canResume = !waitingForState && mayResume(seat, g.pause);
      const details = canResume ? "Карты и ход сохранены. Можно свернуть вкладку." : `Паузу включил игрок ${esc(g.pause.name)}.`;
      return `<div><h3 role="status">Перекур</h3><p>${details}</p></div>
        <div class="choices">${canResume ? button("resumeGame", "Продолжить") : ""}${waitingForState ? "" : takeSeatButton()}</div>`;
    }
    let title, detail = "", choices = "";
    if (g.phase === "roll") {
      title = mine ? "Брось две кости" : `${displayName(g.turn)} бросает кости`;
      detail = g.dice.round > 1 ? "Переброска между игроками с равной суммой." : "Первый козырь выбирает игрок с наибольшей суммой.";
      if (mine) choices = button("rollDice", "Бросить кости");
    } else if (g.phase === "roll-result") {
      const leaders = G.diceLeaders(g.dice);
      if (leaders.length === 1) title = `Первый козырь выбирает ${displayName(leaders[0])}`;
      else {
        title = "Ничья";
        detail = `Перебрасывают ${leaders.map(displayName).join(" и ")}.`;
      }
    } else if (g.phase === "trump") {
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
      if (mine) {
        detail = g.trick.length ? `Масть хода — ${G.suitNames[G.suit(g.trick[0].card)].toLowerCase()}` : "Выбирай любую карту";
        if (!skipConfirmation) choices = button("playCard", "Сыграть");
      }
    } else if (g.phase === "trick") title = `Взятку ${mine ? "берёшь ты" : "берёт " + displayName(g.turn)}`;
    else {
      title = g.phase === "redeal" ? "Пересдача" : g.phase === "over"
        ? (seat === null ? `Победили ${displayName(g.winningTeam)} и ${displayName(g.winningTeam + 2)}`
          : g.winningTeam === seat % 2 ? "Ваша пара победила!" : "Победила пара соперников") : "Раздача окончена";
      detail = g.phase === "redeal" ? "Общая стоимость ставок меньше 11." : "Результаты игроков в таблице счёта.";
      if (ranked) {
        if (g.phase === "over") {
          if (mode === "tournament") detail = "Результат учтён в серии. Турнирные очки начисляются после определения всех мест.";
          else if (g.ratingChanges) {
            const own = seat !== null && (!serverInfo || ranked.playerIds?.[seat] === serverInfo.playerIds?.[seat])
              ? g.ratingChanges[seat] : null;
            detail = own ? `Твой рейтинг ${own.before} → ${own.after} (${signedRating(own.delta)})` : "Изменения рейтинга — в таблице счёта.";
          }
          if (managesTable()) choices = button("advance", "Следующая игра");
          if (mode === "tournament") choices = button("advance", "К сетке турнира");
        } else if (seat !== null) choices = button("advance", "Следующая раздача");
      } else if (serverInfo && seat !== null) choices = button("advance", g.phase === "over" ? "Следующая игра" : "Следующая раздача");
      else if (mode !== "guest") choices = button("advance", g.phase === "over" ? "Следующая игра" : "Следующая раздача");
      else detail += " Продолжает ведущий.";
    }
    if (playingPhase(g) && (ranked || players[g.turn]) && serverInfo?.online[g.turn] === false && g.turn !== seat) {
      detail = `Ждём, пока ${displayName(g.turn)} вернётся. Ход сохранён.`;
    } else if (playingPhase(g) && !players[g.turn] && !isBot(g.turn, g)) {
      detail = ranked || botsEnabled && (awayUntil[g.turn] || 0) > Date.now()
        ? "Ждём, пока игрок вернётся." : "Ход продолжит игрок, который займёт это место.";
    }
    if (selectingBid || (mine && g.phase === "trump")) {
      const label = g.phase === "trump" ? "Козырная масть" : "Размер ставки";
      choices = `<div class="decision-panel"><div class="choices" role="group" aria-label="${label}">${choices}</div>
        <button type="button" class="primary" id="confirmDecision" disabled ${skipConfirmation ? "hidden" : ""}></button></div>`;
    }
    return `<div><h3 role="status">${esc(title)}</h3>${detail ? `<p>${esc(detail)}</p>` : ""}</div><div class="choices">${choices}${waitingForState ? "" : takeSeatButton()}</div>`;
  }
  function matchTimeNow() {
    const sync = ranked?.clock ?? chatClock;
    return sync ? sync.time + performance.now() - sync.received : Date.now();
  }
  function matchClockMarkup(g) {
    const end = g.finishedAt ?? (g.phase === "over" ? g.history?.at(-1)?.completedAt : null);
    let start = g.startedAt;
    if (!start) {
      legacyFirstSeen ??= matchTimeNow();
      start = Math.min(legacyFirstSeen, g.history?.[0]?.completedAt ?? Infinity, end ?? Infinity);
    }
    const label = g.startedAt ? "Время партии" : "Время партии с первого известного момента";
    return `<span class="match-clock" role="timer" aria-label="${label}" title="${label}"><span aria-hidden="true">◷</span>
      <time id="matchClock" data-start="${Number(start)}" data-end="${Number(end) || 0}" data-exact="${Boolean(g.startedAt)}"></time></span>`;
  }
  function paintMatchClock() {
    clearTimeout(matchClockTimer);
    const clock = $("matchClock");
    if (!clock || document.hidden) return;
    const end = Number(clock.dataset.end);
    const elapsed = Math.max(0, (end || matchTimeNow()) - Number(clock.dataset.start));
    const seconds = Math.floor(elapsed / 1000), minutes = Math.floor(seconds / 60);
    const pad = n => String(n).padStart(2, "0");
    const duration = (minutes >= 60 ? Math.floor(minutes / 60) + ":" : "") + pad(minutes % 60) + ":" + pad(seconds % 60);
    clock.textContent = (clock.dataset.exact === "true" ? "" : "≥ ") + duration;
    clock.dateTime = "PT" + seconds + "S";
    if (!end) matchClockTimer = setTimeout(paintMatchClock, Math.ceil(1000 - elapsed % 1000));
  }
  document.addEventListener("visibilitychange", paintMatchClock);
  function render() {
    const g = trickDisplay.view(state, seat), relative = i => (i - (seat ?? hostSeat) + 4) % 4;
    const scroll = viewport.scrollTop;
    const sidebarScroll = screen.querySelector(".game-sidebar")?.scrollTop ?? 0;
    const focused = screen.contains(document.activeElement) ? document.activeElement.id : "";
    const previousReactions = new Map([...screen.querySelectorAll(reactionSlots)]
      .filter(slot => slot.firstElementChild).map(slot => [slot.id, slot]));
    if (selectionRound !== g.number) {
      selectedCard = selectedDecision = null;
      selectionRound = g.number;
    }
    const inPlay = g.phase === "play" || g.phase === "trick";
    const canPreselect = state.number === g.number && ["play", "trick"].includes(state.phase) && state.hand.length === g.hand.length;
    const selectable = inPlay && !g.pause && !waitingForState && canPreselect;
    const playable = selectable && g.phase === "play" && g.turn === seat;
    const legal = playable ? G.legal(g.hand, g.trick) : g.hand;
    if (!inPlay || !legal.includes(selectedCard)) selectedCard = null;
    GameSound.muteForTrump(state.phase === "trump" && state.turn === seat);
    matchEffect(GameSound.update(g, seat, playingPhase(g) && !waitingForState && g.turn === seat));
    const revealed = g.revealedHands;
    const hand = seat === null || revealed ? "" : renderHand(g.hand, {selectable, playable, legal});
    const confirmation = seat !== null && !["result","redeal","over"].includes(g.phase)
      ? `<div class="confirmation-row"><label class="confirmation-toggle"><input id="skipConfirmation" type="checkbox" ${skipConfirmation ? "checked" : ""}>Без подтверждения</label></div>` : "";
    const pauseButton = seat !== null && "pause" in g && g.phase !== "over" && !g.pause && !waitingForState
      ? button("pauseGame", "Перекур", "quiet") : "";
    const watchingRoom = Boolean(room && seat === null);
    const audience = room ? `<div class="audience-bar" id="audienceBar"${watchingRoom || watchers.length ? "" : " hidden"}>
      <div id="spectatorReaction" class="spectator-reaction" role="status"></div></div>` : "";
    const tools = `<div class="game-tools actions">${button("score","Счёт","quiet")}${roomButtons()}${pauseButton}
      ${mode === "tournament" && g.phase !== "over" ? button("tournamentBracket", "К сетке", "quiet") : ""}</div>`;
    const trump = g.dice ? "" : trumpBadge(g);
    screen.innerHTML = `<section class="game-screen${!hand ? " without-hand" : ""}${g.dice ? " dice-stage" : ""}${watchingRoom ? " watching-room" : ""}">
      <div class="gamebar"><div><div class="game-title"><h2>${g.dice ? "Броски костей" : `Раздача ${g.number}`}</h2>${matchClockMarkup(g)}</div><small>${mode === "tournament" ? "Турнирная партия" : ranked ? "Рейтинговая партия" : room ? "Партия без рейтинга" : "Игра с ботами"}${seat === null ? " · Зритель" : ""}</small></div>
        ${audience}${g.dice && !watchingRoom ? "" : tools}</div>
      <div class="game-stage">
      <div class="felt${revealed ? " revealed-felt" : ""}">${revealed
        ? (g.earlyFinish === "homes" ? '<strong class="revealed-caption">По домам</strong>' : "")
        : trump}${players.map((_,i) => {
        const bot = isBot(i, g);
        const role = seat === null ? (bot ? "Бот" : "Игрок") : i === seat ? "Твоя рука"
          : (relative(i) === 2 ? "Напарник" : "Соперник") + (bot ? " · бот" : "");
        const acting = i === g.turn && playingPhase(g);
        return `<div class="seat s${relative(i)}${acting ? " active" : ""}"${acting ? ' aria-current="true"' : ""}>
          <div class="seat-person">${avatarForSeat(i, true)}<div class="seat-info">
            <div class="seat-name"><strong title="${esc(displayName(i))}">${esc(i === seat ? "Ты" : displayName(i))}</strong>
              <span class="seat-score${g.scores[i] >= 30 ? " score-high" : ""}" title="Очки" aria-label="${g.scores[i]} очков">${g.scores[i]}</span></div>
            <div class="seat-role"><small>${role}</small>
              ${room && players[i] ? `<span class="voice-indicators" data-voice-seat="${i}"></span>` : ""}</div></div></div>
          ${i === g.dealer || acting ? `<div class="seat-context">
            ${i === g.dealer ? '<small class="dealer-badge">Раздаёт</small>' : ""}
            ${acting ? `<span class="turn-badge">${i === seat ? "Твой ход" : "Ходит"}</span>` : ""}
          </div>` : ""}
          ${g.dice ? (g.dice.rolls[i] ? diceRoll(g.dice.rolls[i]) : "") : `<small class="seat-tricks">Ставка ${g.bids[i] ?? "—"} · Взято ${g.tricks[i]}</small>`}
          ${revealed ? `<div class="revealed-cards" data-revealed-hand="${i}" role="group" aria-label="Карты игрока ${esc(displayName(i))}">
            ${revealed[i].map(value => card(value, "revealed-card")).join("")}</div>` : cardBacks(i, g.counts[i])}
          <span class="speech" data-seat-chat="${i}" aria-hidden="true"></span>
        </div>`;
      }).join("")}
      <div class="middle">${g.dice ? showDice(g.dice) : g.trick.map(p => card(p.card,`trickcard t${relative(p.seat)}`)).join("")}</div>
      </div>
      ${hand ? `<div class="game-hand">${hand}</div>` : ""}
      ${watchingRoom ? '<div class="audience-controls" id="reactionDock"></div>' : ""}
      ${room ? `<div class="table-audio">${voicePanel()}</div>` : ""}</div>
      <div class="game-sidebar">
        ${statusMarkup()}
        <div class="turn-area">
        ${substitutionMarkup()}<div class="controls${g.pause ? " paused" : ""}">${controls(g)}${confirmation}</div>
        ${g.dice && !watchingRoom ? tools : ""}</div>
        ${room && seat !== null ? '<div class="reaction-dock" id="reactionDock"></div>' : ""}
        ${["result","over"].includes(g.phase) ? `<div class="game-result">${scoreTable(g)}</div>` : ""}</div></section>`;
    if (previousReactions.size) for (const slot of screen.querySelectorAll(reactionSlots)) {
      const previous = previousReactions.get(slot.id);
      if (previous) slot.replaceWith(previous);
    }
    const scoreDialog = $("matchScore");
    if (dialog.open && ranked && scoreDialog?.dataset.match === ranked.id && g.phase === "over" &&
        g.ratingChanges && !scoreDialog.querySelector(".match-rating")) {
      scoreDialog.innerHTML = scoreTable(g);
      $("modalBody").querySelector(".score-history").innerHTML = scoreHistory();
    }
    on("score", () => showModal(`<h2>Счёт партии</h2><div id="matchScore" data-match="${esc(ranked?.id || "")}">${scoreTable(g)}</div><div class="score-history">${scoreHistory()}</div>
      ${mode === "guest" && room ? button("syncGame", "Обновить стол", "quiet") : ""}`));
    on("syncGame", () => {dialog.close(); network.send({kind:"sync"});});
    on("pauseGame", () => requestPause(true));
    on("tournamentBracket", leave);
    on("resumeGame", () => requestPause(false));
    on("rollDice", () => action("roll"));
    on("advance", () => {
      if (network?.cloud && (!ranked || state.phase === "over")) {network.send({kind:"advance"}); return;}
      if (ranked) {
        if (state.phase !== "over") {rankedMove("advance"); return;}
        if (mode === "host") returnToSeating();
        if (mode === "tournament") showTournaments(tournamentId);
        return;
      }
      if (game.pause) return;
      if (game.phase === "over") {if (mode === "host") returnToSeating(); else start(); return;}
      game = G.deal(game);
      gameChanged();
    });
    wireRoomButtons();
    paintLiveRoom();
    reactionPicker.mount($("reactionDock"), watchingRoom || hasCompanyAtTable());
    wireDecision(g);
    selectCard(selectedCard);
    const toggle = $("skipConfirmation");
    if (toggle) toggle.onchange = () => {
      skipConfirmation = toggle.checked;
      try {localStorage.setItem("41-skip-confirmation", skipConfirmation ? "1" : "0");} catch {}
      render();
      $("skipConfirmation")?.focus({preventScroll:true});
    };
    on("playCard", playSelectedCard);
    screen.querySelectorAll("[data-card]:enabled").forEach(b => b.onclick = () => {
      const value = b.dataset.card;
      selectCard(value === selectedCard ? null : value);
      if (skipConfirmation) scheduleAutomaticChoice();
      else announceSelection(Boolean(selectedCard));
    });
    paintMatchClock();
    if (focused) $(focused)?.focus({preventScroll:true});
    screen.querySelector(".game-sidebar").scrollTop = sidebarScroll;
    viewport.scrollTop = scroll;
    trickDisplay.painted();
    scheduleAutomaticChoice();
  }
  const previous = readSession();
  const savedInvitation = A.enabled && validCode(invitation) ? savedRooms().find(entry => entry.room === invitation) : null;
  if (A.enabled && previous?.mode === "server" && validCode(previous.room) && validToken(previous.identity?.token)
      && (!validCode(invitation) || previous.room === invitation)) {
    startServerRoom(previous.room, previous.identity, previous.owner === true, previous.owner === true && previous.ready === false);
  } else if (savedInvitation) {
    reopenTable(savedInvitation);
  } else if (A.enabled && validCode(invitation) && new URLSearchParams(location.search).get("notice") === "1") {
    connect(false, true, invitation, true);
  } else if (A.enabled && previous?.mode === "tournament" && A.isStickerId(previous.match) && A.isStickerId(previous.tournament)
      && !validCode(invitation)) {
    enterTournamentGame(previous.tournament, previous.match, previous.watch === true);
  } else if (previous?.mode === "solo" && previous.game && !validCode(invitation)) {
    mode = "solo";
    game = previous.game;
    players = [previous.name, null, null, null];
    seatAvatars[0] = playerAvatar();
    revision = previous.revision;
    broadcast();
  } else if (previous && validCode(previous.room) && (!validCode(invitation) || previous.room === invitation)) {
    room = previous.room;
    if (previous.mode === "host") {
      game = previous.game;
      seatTokens = previous.seatTokens;
      seatAvatars = previous.seatAvatars ?? [];
      seatNames = previous.seatNames ?? [];
      awayUntil = seats.map(i => seatTokens[i] ? Date.now() + seatReconnectGrace : 0);
      revision = previous.revision;
      chat = previous.chat;
      hostSeat = previous.hostSeat ?? 0;
      seating = previous.seating ?? "random";
      botsEnabled = previous.botsEnabled !== false;
      reseating = previous.reseating === true;
      const plan = previous.rankStartId;
      if (!game && !previous.rankedId && validToken(plan?.id) && Array.isArray(plan.order)
          && plan.order.length === 4 && seats.every(i => plan.order.includes(i))) rankStartId = plan;
      nickname = previous.name;
      if (A.enabled && validTicket(previous.tableKey)) publicTable = {room, key:previous.tableKey};
      startNetwork(true, null, true);
      if (A.enabled && previous.rankedId) connectRanked(previous.rankedId, false);
    } else if (previous.mode === "guest" && validToken(previous.identity?.token)) {
      startNetwork(false, previous.identity, previous.ready !== false);
    } else if (validCode(invitation)) setup();
    else home();
  } else if (validCode(invitation)) setup();
  else home();
  paintAccount();
  if (A.enabled) syncRoomAccount();
})();
