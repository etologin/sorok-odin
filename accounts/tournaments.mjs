import Game from "../game.js";

const labels = {semi1:"Полуфинал 1", semi2:"Полуфинал 2", final:"Финал", bronze:"Матч за 3-е место"};
const placePoints = [200, 100, 50, 25];
const playerCount = placePoints.length * 2;
const error = (status, message) => Response.json({error:message}, {status});
const player = (db, id) => db.prepare("SELECT id, login, display_name AS name FROM accounts WHERE id = ?").bind(id).first();
const playerName = member => member.name || member.login;
const lookup = (db, id) => db.prepare("SELECT * FROM tournaments WHERE id = ?").bind(id).first();
const teamFor = (state, id) => state.teams.find(team => team.players.some(member => member.id === id));
function registrationSlots(state) {
  if (state.slots) return state.slots;
  // Keep the confirmed pairs of tournaments created before seat selection.
  const slots = Array(playerCount).fill(null);
  state.teams.forEach((team, i) => slots.splice(i * 2, 2, ...team.players));
  return slots;
}
const seriesScore = series => [0, 1].map(team => series.games.filter(game => game.winner === team).length);
const runnerUp = series => series.teams.find(id => id !== series.winner);
const historyDate = "COALESCE(json_extract(t.state, '$.finishedAt'), t.created_at)";
const historyLimit = 20;
const tournamentViewer = "CROSS JOIN (SELECT ? AS account_id) AS viewer";
const tournamentScope = `(viewer.account_id IS NULL OR t.owner_id = viewer.account_id OR EXISTS (
  SELECT 1 FROM json_each(t.state, '$.teams') team, json_each(team.value, '$.players') member
  WHERE json_extract(member.value, '$.id') = viewer.account_id
) OR (t.phase = 'registration' AND EXISTS (
  SELECT 1 FROM json_each(t.state, '$.slots') member
  WHERE json_extract(member.value, '$.id') = viewer.account_id
)))`;

export async function listTournaments(db, current = false, accountId = null) {
  const {results} = await db.prepare(`SELECT t.id, t.title, t.phase,
    json_array_length(t.state, '$.teams') AS pairs,
    CASE WHEN json_type(t.state, '$.slots') = 'array'
      THEN (SELECT count(*) FROM json_each(t.state, '$.slots') s WHERE s.type = 'object')
      ELSE json_array_length(t.state, '$.teams') * 2 END AS participants
    FROM tournaments t ${tournamentViewer}
    WHERE t.phase <> 'cancelled' AND (? = 0 OR t.phase <> 'finished') AND ${tournamentScope}
    ORDER BY t.created_at DESC LIMIT 30`).bind(accountId, Number(current)).all();
  return {tournaments:results};
}

async function settlePending(db, accountId) {
  const {results:pending} = await db.prepare(`SELECT t.* FROM tournaments t ${tournamentViewer}
    WHERE t.phase = 'active' AND ${tournamentScope} AND EXISTS (
      SELECT 1 FROM json_each(t.state, '$.series') series JOIN ranked_matches m
        ON m.id = json_extract(series.value, '$.games[#-1].id')
      WHERE json_extract(series.value, '$.winner') IS NULL AND m.winner IS NOT NULL
    )`).bind(accountId).all();
  for (const row of pending) await settle(db, row, JSON.parse(row.state));
}

export async function listTournamentLeaders(db) {
  await settlePending(db, null);
  const {results} = await db.prepare(`SELECT a.login, a.display_name AS name, SUM(w.points) AS rating, SUM(w.place = 1) AS wins
    FROM tournament_awards w JOIN accounts a ON a.id = w.account_id
    GROUP BY a.id ORDER BY rating DESC, wins DESC, a.login_key LIMIT 50`).all();
  return {players:results};
}

export async function listTournamentHistory(db, after = null, accountId = null) {
  await settlePending(db, accountId);
  const cursor = after ? await db.prepare(`SELECT ${historyDate} AS date FROM tournaments t ${tournamentViewer}
    WHERE t.id = ? AND t.phase = 'finished' AND ${tournamentScope}`).bind(accountId, after).first() : null;
  if (after && !cursor) return error(404, "Страница истории не найдена.");
  const {results} = await db.prepare(`SELECT t.id, t.title, t.created_at, t.state FROM tournaments t ${tournamentViewer}
    WHERE t.phase = 'finished' AND ${tournamentScope} AND (? IS NULL OR (${historyDate}, t.id) < (?, ?))
    ORDER BY ${historyDate} DESC, t.id DESC LIMIT ?`)
    .bind(accountId, after, cursor?.date ?? null, after, historyLimit + 1).all();
  const tournaments = results.slice(0, historyLimit).map(row => {
    const state = JSON.parse(row.state);
    const final = state.series.find(series => series.key === "final");
    const winner = final.teams.indexOf(state.champion);
    const names = id => state.teams.find(team => team.id === id).players.map(playerName);
    const score = seriesScore(final);
    return {id:row.id, title:row.title, createdAt:row.created_at, finishedAt:state.finishedAt ?? null,
      champions:names(final.teams[winner]), runnersUp:names(final.teams[1 - winner]), bestOf:final.bestOf,
      score:[score[winner], score[1 - winner]]};
  });
  return {tournaments, next:results.length > historyLimit ? tournaments.at(-1).id : null};
}

export async function createTournament(db, account, body) {
  const title = typeof body.title === "string" ? body.title.trim().replace(/\s+/g, " ") : "";
  const {semi, final, pairing = "manual"} = body;
  if (!title || title.length > 45 || ![3, 5].includes(semi) || ![3, 5].includes(final)) {
    return error(400, "Введи название и выбери Bo3 или Bo5 для каждого этапа.");
  }
  if (pairing !== "manual" && pairing !== "random") return error(400, "Выбери способ формирования пар.");
  const id = body.id ?? crypto.randomUUID();
  const state = {formats:{semi, final}, pairing, slots:Array(playerCount).fill(null), teams:[], series:[], champion:null};
  const result = await db.prepare(`INSERT INTO tournaments (id, owner_id, title, phase, state, created_at)
    VALUES (?, ?, ?, 'registration', ?, ?) ON CONFLICT(id) DO NOTHING`)
    .bind(id, account.id, title, JSON.stringify(state), Date.now()).run();
  if (!result.meta.changes && (await lookup(db, id))?.owner_id !== account.id) {
    return error(409, "Этот турнир уже существует.");
  }
  return Response.json({id}, {status:201});
}

function addGame(state, series, seeded) {
  const [a, b] = series.teams.map(id => state.teams.find(team => team.id === id));
  const roster = [a.players[0], b.players[0], a.players[1], b.players[1]];
  const game = {id:crypto.randomUUID(), winner:null};
  series.games.push(game);
  seeded.push({id:game.id, roster});
}

function addSeries(state, key, teams, seeded) {
  const series = {key, teams, bestOf:state.formats[key === "final" ? "final" : "semi"], games:[], winner:null};
  state.series.push(series);
  addGame(state, series, seeded);
}

async function persist(db, row, state, phase, seeded = []) {
  const version = row.version + 1;
  const change = db.prepare("UPDATE tournaments SET state = ?, phase = ?, version = ? WHERE id = ? AND version = ?")
    .bind(JSON.stringify(state), phase, version, row.id, row.version);
  const matches = seeded.map(({id, roster}) => db.prepare(`INSERT INTO ranked_matches (id, room, host_seat, roster, names, game)
    SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (
      SELECT 1 FROM tournaments WHERE id = ? AND version = ? AND instr(state, ?) > 0
    )`).bind(id, row.id, 0, JSON.stringify(roster.map(person => person.id)), JSON.stringify(roster.map(playerName)),
    JSON.stringify(Game.startDice()), row.id, version, id));
  if (phase === "finished") matches.push(db.prepare(`INSERT INTO tournament_awards (tournament_id, account_id, place, points)
    SELECT t.id, json_extract(member.value, '$.id'), placement.key + 1, json_extract(placement.value, '$.points')
    FROM tournaments t, json_each(t.state, '$.placements') placement,
      json_each(t.state, '$.teams') team, json_each(team.value, '$.players') member
    WHERE t.id = ? AND t.version = ? AND t.phase = 'finished'
      AND json_extract(team.value, '$.id') = json_extract(placement.value, '$.team')
    ON CONFLICT (tournament_id, account_id) DO NOTHING`).bind(row.id, version));
  if (!matches.length) return (await change.run()).meta.changes > 0;
  const [result] = await db.batch([change, ...matches]);
  return result.meta.changes > 0;
}

async function settle(db, row, state) {
  const seeded = [];
  let changed = false, phase = row.phase;
  for (const series of state.series) {
    if (series.winner) continue;
    const latest = series.games.at(-1);
    const result = await db.prepare("SELECT winner, json_extract(game, '$.finishedAt') AS finished_at FROM ranked_matches WHERE id = ?")
      .bind(latest.id).first();
    if (result?.winner !== 0 && result?.winner !== 1) continue;
    latest.winner = result.winner;
    changed = true;
    const target = (series.bestOf + 1) / 2;
    if (seriesScore(series)[result.winner] >= target) {
      series.winner = series.teams[result.winner];
      series.finishedAt = result.finished_at;
    } else addGame(state, series, seeded);
  }
  const [semi1, semi2, final, bronze] = state.series;
  if (semi1.winner && semi2.winner) {
    if (!final) addSeries(state, "final", [semi1.winner, semi2.winner], seeded);
    if (!bronze) addSeries(state, "bronze", [runnerUp(semi1), runnerUp(semi2)], seeded);
  }
  if (final?.winner && bronze?.winner) {
    state.champion = final.winner;
    state.placements = [final.winner, runnerUp(final), bronze.winner, runnerUp(bronze)].map((team, index) => ({team, points:placePoints[index]}));
    state.finishedAt = Math.max(final.finishedAt || 0, bronze.finishedAt || 0) || Date.now();
    phase = "finished";
  }
  if (!changed && !seeded.length && phase === row.phase) return {row, state};
  if (await persist(db, row, state, phase, seeded)) return {row:{...row, phase}, state};
  const latest = await lookup(db, row.id);
  return {row:latest, state:JSON.parse(latest.state)};
}

function view(row, state, account) {
  const id = account?.id;
  const slots = row.phase === "registration" ? registrationSlots(state) : [];
  return {id:row.id, title:row.title, phase:row.phase, formats:state.formats, champion:state.champion, placements:state.placements ?? [],
    organizer:row.owner_id === id, myTeam:teamFor(state, id)?.id ?? null,
    pairing:state.pairing ?? "manual", slots:slots.map(member => member ? playerName(member) : null),
    mySeat:slots.findIndex(member => member && member.id === id),
    teams:state.teams.map(team => ({id:team.id, players:team.players.map(playerName)})),
    invites:[],
    series:state.series.map(series => ({...series, label:labels[series.key], score:seriesScore(series)}))};
}

export async function settleTournament(db, id) {
  const row = await lookup(db, id);
  if (row?.phase === "active") await settle(db, row, JSON.parse(row.state));
}

export async function readTournament(db, id, account) {
  const row = await lookup(db, id);
  if (!row) return error(404, "Турнир не найден.");
  const state = JSON.parse(row.state);
  const current = row.phase === "active" ? await settle(db, row, state) : {row, state};
  return view(current.row, current.state, account);
}

export async function manageTournament(db, id, account, body) {
  const row = await lookup(db, id);
  if (!row) return error(404, "Турнир не найден.");
  if (row.phase !== "registration") return error(409, "Регистрация уже завершена.");
  const state = JSON.parse(row.state);
  const slots = registrationSlots(state);
  const mine = slots.findIndex(member => member?.id === account.id);
  const random = state.pairing === "random";
  const seeded = [];
  let phase = row.phase;
  if (body.type === "join") {
    if (random && mine >= 0) return view(row, state, account);
    const target = random ? slots.indexOf(null) : body.seat;
    if (!random && (!Number.isInteger(target) || target < 0 || target >= playerCount)) {
      return error(400, "Выбери место в паре.");
    }
    if (target < 0) return error(409, "В турнире уже восемь участников.");
    if (target === mine) return view(row, state, account);
    if (slots[target]) return error(409, "Это место уже занято.");
    const member = mine >= 0 ? slots[mine] : await player(db, account.id);
    if (mine >= 0) slots[mine] = null;
    slots[target] = member;
  } else if (body.type === "leave") {
    if (mine < 0) return view(row, state, account);
    slots[mine] = null;
  } else if (body.type === "start" || body.type === "cancel") {
    if (account.id !== row.owner_id) return error(403, "Доступно организатору.");
    if (body.type === "start") {
      if (slots.some(member => !member)) return error(409, "Для старта нужны восемь участников.");
      const lineup = random ? Game.shuffle(slots) : slots;
      state.teams = placePoints.map((_, i) => ({id:crypto.randomUUID(), players:lineup.slice(i * 2, i * 2 + 2)}));
      const teams = Game.shuffle(state.teams).map(team => team.id);
      addSeries(state, "semi1", teams.slice(0, 2), seeded);
      addSeries(state, "semi2", teams.slice(2), seeded);
      phase = "active";
    } else phase = "cancelled";
  } else return error(400, "Действие недоступно.");
  if (phase === "registration") {
    state.slots = slots;
    state.teams = [];
  } else delete state.slots;
  delete state.invites;
  if (!await persist(db, row, state, phase, seeded)) return error(409, "Состав изменился. Обнови турнир и повтори.");
  return view({...row, phase}, state, account);
}
