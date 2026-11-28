import Game from "../game.js";

const labels = {semi1:"Полуфинал 1", semi2:"Полуфинал 2", final:"Финал"};
const error = (status, message) => Response.json({error:message}, {status});
const player = (db, id) => db.prepare("SELECT id, login FROM accounts WHERE id = ?").bind(id).first();
const lookup = (db, id) => db.prepare("SELECT * FROM tournaments WHERE id = ?").bind(id).first();
const has = (entry, id) => entry.players.some(member => member.id === id);
const teamFor = (state, id) => state.teams.find(team => has(team, id));
const seriesScore = series => [0, 1].map(team => series.games.filter(game => game.winner === team).length);

export async function listTournaments(db) {
  const {results} = await db.prepare(`SELECT id, title, phase, json_array_length(json_extract(state, '$.teams')) AS pairs
    FROM tournaments WHERE phase <> 'cancelled' ORDER BY created_at DESC LIMIT 30`).all();
  return {tournaments:results};
}

export async function createTournament(db, account, body) {
  const title = typeof body.title === "string" ? body.title.trim().replace(/\s+/g, " ") : "";
  const {semi, final} = body;
  if (!title || title.length > 45 || ![3, 5].includes(semi) || ![3, 5].includes(final)) {
    return error(400, "Введи название и выбери Bo3 или Bo5 для каждого этапа.");
  }
  const id = body.id ?? crypto.randomUUID();
  const state = {formats:{semi, final}, teams:[], invites:[], series:[], champion:null};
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
  if (!seeded.length) return (await change.run()).meta.changes > 0;
  const matches = seeded.map(({id, roster}) => db.prepare(`INSERT INTO ranked_matches (id, room, host_seat, roster, names, game)
    SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (
      SELECT 1 FROM tournaments WHERE id = ? AND version = ? AND instr(state, ?) > 0
    )`).bind(id, row.id, 0, JSON.stringify(roster.map(person => person.id)), JSON.stringify(roster.map(person => person.login)),
    JSON.stringify(Game.startDice()), row.id, version, id));
  const [result] = await db.batch([change, ...matches]);
  return result.meta.changes > 0;
}

async function settle(db, row, state) {
  const seeded = [];
  let changed = false, phase = row.phase;
  for (const series of state.series) {
    if (series.winner) continue;
    const latest = series.games.at(-1);
    const result = await db.prepare("SELECT winner FROM ranked_matches WHERE id = ?").bind(latest.id).first();
    if (result?.winner !== 0 && result?.winner !== 1) continue;
    latest.winner = result.winner;
    changed = true;
    const target = (series.bestOf + 1) / 2;
    if (seriesScore(series)[result.winner] >= target) series.winner = series.teams[result.winner];
    else addGame(state, series, seeded);
  }
  const [semi1, semi2, final] = state.series;
  if (!final && semi1.winner && semi2.winner) addSeries(state, "final", [semi1.winner, semi2.winner], seeded);
  if (final?.winner) {state.champion = final.winner; phase = "finished";}
  if (!changed) return {row, state};
  if (await persist(db, row, state, phase, seeded)) return {row:{...row, phase}, state};
  const latest = await lookup(db, row.id);
  return {row:latest, state:JSON.parse(latest.state)};
}

function view(row, state, account) {
  const id = account?.id;
  const mine = teamFor(state, id);
  return {id:row.id, title:row.title, phase:row.phase, formats:state.formats, champion:state.champion,
    organizer:row.owner_id === id, myTeam:mine?.id ?? null,
    teams:state.teams.map(team => ({id:team.id, players:team.players.map(member => member.login)})),
    invites:state.invites.filter(invite => has(invite, id)).map(invite => ({
      id:invite.id, incoming:invite.players[1].id === id,
      partner:invite.players.find(member => member.id !== id).login
    })),
    series:state.series.map(series => ({...series, label:labels[series.key], score:seriesScore(series)}))};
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
  const mine = teamFor(state, account.id);
  const seeded = [];
  let phase = row.phase;
  if (body.type === "invite") {
    if (mine || state.teams.length >= 4 || state.invites.length >= 20) return error(409, "Приглашение сейчас недоступно.");
    const login = typeof body.partner === "string" ? body.partner.trim().normalize("NFC").toLowerCase() : "";
    if (!login || login.length > 16) return error(400, "Введи логин напарника.");
    const partner = await db.prepare("SELECT id, login FROM accounts WHERE login_key = ?").bind(login).first();
    if (!partner || partner.id === account.id) return error(404, "Напарник с таким логином не найден.");
    if (teamFor(state, partner.id)) return error(409, "Этот игрок уже в паре.");
    if (state.invites.some(invite => invite.players[0].id === account.id)) return error(409, "Сначала отмени своё приглашение.");
    const me = await player(db, account.id);
    state.invites.push({id:crypto.randomUUID(), players:[me, partner]});
  } else if (body.type === "accept" || body.type === "decline") {
    const invite = state.invites.find(item => item.id === body.invite && has(item, account.id));
    if (!invite) return error(404, "Приглашение не найдено.");
    if (body.type === "accept") {
      if (invite.players[1].id !== account.id) return error(403, "Приглашение подтверждает напарник.");
      if (state.teams.length >= 4 || invite.players.some(member => teamFor(state, member.id))) {
        return error(409, "Эту пару уже нельзя зарегистрировать.");
      }
      state.teams.push(invite);
      state.invites = state.invites.filter(other => !invite.players.some(member => has(other, member.id)));
    } else state.invites = state.invites.filter(item => item.id !== invite.id);
  } else if (body.type === "leave") {
    if (!mine) return error(409, "Ты ещё не в паре.");
    state.teams = state.teams.filter(team => team.id !== mine.id);
  } else if (body.type === "start" || body.type === "cancel") {
    if (account.id !== row.owner_id) return error(403, "Доступно организатору.");
    if (body.type === "start") {
      if (state.teams.length !== 4) return error(409, "Для старта нужны четыре пары.");
      const teams = Game.shuffle(state.teams).map(team => team.id);
      addSeries(state, "semi1", teams.slice(0, 2), seeded);
      addSeries(state, "semi2", teams.slice(2), seeded);
      phase = "active";
    } else phase = "cancelled";
    state.invites = [];
  } else return error(400, "Действие недоступно.");
  if (!await persist(db, row, state, phase, seeded)) return error(409, "Состав изменился. Обнови турнир и повтори.");
  return view({...row, phase}, state, account);
}
