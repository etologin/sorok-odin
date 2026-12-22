import {playerStatistics} from "./statistics.mjs";
import {rankedMatchHistory} from "./match-history.mjs";
import Game from "../game.js";
import {stickerImage, stickerLibrary} from "./stickers.mjs";
import {createTournament, listTournamentHistory, listTournamentLeaders, listTournaments, manageTournament, readTournament, settleTournament} from "./tournaments.mjs";
import {checkpointTtl, roomTtl, serveRoom, validAvatar} from "./rooms.mjs";
import {deliverTablePush, pushConfiguration, registerTablePush} from "./table-push.mjs";

const encoder = new TextEncoder();
const loginPattern = /^[a-zа-яё0-9_-]{3,16}$/iu;
const roomPattern = /^\d{6}$/;
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const tokenPattern = /^[0-9a-f]{64}$/;
const day = 24 * 60 * 60 * 1000;
const tableTtl = roomTtl;
const tableOnlineWindow = 75 * 1000;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function unhex(value) {
  return Uint8Array.from(value.match(/../g), part => parseInt(part, 16));
}

function randomHex(length) {
  return hex(crypto.getRandomValues(new Uint8Array(length)));
}

async function tokenHash(token) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
}

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({name:"PBKDF2", hash:"SHA-256", salt:unhex(salt), iterations:100000}, key, 256);
}

async function jsonBody(request, limit = 4096) {
  const body = await request.text();
  if (body.length > limit) throw new ApiError(413, "Слишком большой запрос.");
  try {
    const value = JSON.parse(body);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw new ApiError(400, "Проверь данные запроса.");
}

async function rateLimit(binding, key) {
  if (!(await binding.limit({key})).success) throw new ApiError(429, "Слишком много попыток. Подожди минуту.");
}

async function credentials(request, db, env, register) {
  await rateLimit(env.AUTH_LIMIT, "ip:" + (request.headers.get("CF-Connecting-IP") || "unknown"));
  const body = await jsonBody(request);
  const login = typeof body.login === "string" ? body.login.trim().normalize("NFC") : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!loginPattern.test(login)) throw new ApiError(400, "Логин от 3 до 16 символов: буквы, цифры, дефис или подчёркивание.");
  if (password.length < 6 || password.length > 128) throw new ApiError(400, "Пароль должен быть от 6 до 128 символов.");
  const loginKey = login.toLowerCase();
  await rateLimit(env.AUTH_LIMIT, "login:" + loginKey);
  let id;
  if (register) {
    id = crypto.randomUUID();
    const salt = randomHex(16);
    const hash = hex(await passwordHash(password, salt));
    const inserted = await db.prepare(`INSERT INTO accounts (id, login, login_key, salt, password_hash)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(login_key) DO NOTHING`).bind(id, login, loginKey, salt, hash).run();
    if (!inserted.meta.changes) throw new ApiError(409, "Этот логин уже занят.");
  } else {
    const account = await db.prepare("SELECT id, salt, password_hash FROM accounts WHERE login_key = ?").bind(loginKey).first();
    const hash = await passwordHash(password, account?.salt ?? "00000000000000000000000000000000");
    const matches = crypto.subtle.timingSafeEqual(hash, unhex(account?.password_hash ?? "0".repeat(64)));
    if (!matches || !account) throw new ApiError(401, "Неверный логин или пароль.");
    id = account.id;
  }
  const token = randomHex(32);
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare("INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)").bind(await tokenHash(token), id, now + 30 * day)
  ]);
  return {token, profile:await profile(db, id)};
}

async function authorize(request, db, required = true) {
  const header = request.headers.get("Authorization");
  if (!header && !required) return null;
  const token = header?.startsWith("Bearer ") ? header.slice(7) : "";
  if (!tokenPattern.test(token)) throw new ApiError(401, "Войди в аккаунт.");
  const hash = await tokenHash(token);
  const session = await db.prepare("SELECT account_id FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(hash, Date.now()).first();
  if (!session) throw new ApiError(401, "Войди в аккаунт снова.");
  return {id:session.account_id, hash};
}

function profile(db, id) {
  return db.prepare(`SELECT login, display_name AS name, avatar, rating, wins, losses, CASE WHEN me.wins + me.losses > 0 THEN
    1 + (SELECT count(*) FROM accounts AS other WHERE other.wins + other.losses > 0
      AND (other.rating > me.rating OR (other.rating = me.rating AND
        (other.wins > me.wins OR (other.wins = me.wins AND other.login_key < me.login_key)))))
    END AS place
    FROM accounts AS me WHERE id = ?`).bind(id).first();
}

async function updateProfile(db, id, body) {
  const name = typeof body.name === "string" ? body.name.trim().normalize("NFC").replace(/\s+/g, " ") : "";
  if (!name || name.length > 16 || /\p{Cc}|\p{Bidi_Control}/u.test(name)) throw new ApiError(400, "Введи игровое имя до 16 символов.");
  if (!validAvatar(body.avatar)) throw new ApiError(400, "Выбери аватарку или загрузи фото.");
  await db.prepare("UPDATE accounts SET display_name = ?, avatar = ? WHERE id = ?").bind(name, body.avatar, id).run();
  return {profile:await profile(db, id)};
}

async function ticketFor(db, room, token) {
  if (typeof token !== "string" || !tokenPattern.test(token)) return null;
  return db.prepare(`SELECT a.id, COALESCE(a.display_name, a.login) AS login FROM room_tickets AS t JOIN accounts AS a ON a.id = t.account_id
    WHERE t.token_hash = ? AND t.room = ? AND t.expires_at > ?`).bind(await tokenHash(token), room, Date.now()).first();
}

async function createMatch(db, body, account) {
  const {room, id, tickets, hostSeat} = body;
  if (typeof id !== "string" || !idPattern.test(id) || typeof room !== "string" || !roomPattern.test(room)
      || ![0, 1, 2, 3].includes(hostSeat) || !Array.isArray(tickets) || tickets.length !== 4) {
    throw new ApiError(400, "Проверь состав рейтинговой партии.");
  }
  const existing = await getMatch(db, id);
  if (existing) {
    if (existing.room !== room || JSON.parse(existing.roster)[existing.host_seat] !== account.id) throw new ApiError(409, "Партия уже существует.");
    return {id};
  }
  const roster = await Promise.all(tickets.map((ticket, seat) => seat === hostSeat
    ? db.prepare("SELECT id, COALESCE(display_name, login) AS login FROM accounts WHERE id = ?").bind(account.id).first()
    : ticketFor(db, room, ticket)));
  if (roster.some(player => !player) || new Set(roster.map(player => player.id)).size !== 4) {
    throw new ApiError(409, "Для рейтинга нужны четыре разных аккаунта. Если кто-то вошёл недавно, пусть переподключится к комнате.");
  }
  const newGame = body.dice === true ? Game.startDice() : Game.deal(null);
  await db.prepare(`INSERT INTO ranked_matches (id, room, host_seat, roster, names, game)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).bind(id, room, hostSeat,
    JSON.stringify(roster.map(player => player.id)), JSON.stringify(roster.map(player => player.login)), JSON.stringify(newGame)).run();
  return {id};
}

function getMatch(db, id) {
  return db.prepare("SELECT * FROM ranked_matches WHERE id = ?").bind(id).first();
}

async function restoreMatch(db, id, account, room) {
  if (!account) return null;
  const restored = await db.prepare(`INSERT INTO ranked_matches
    (id, room, host_seat, roster, names, game, version, collect_at, winner)
    SELECT id, room, host_seat, roster, names, game, version + 1, collect_at, winner
    FROM ranked_match_checkpoints
    WHERE id = ? AND saved_at > ? AND EXISTS (
      SELECT 1 FROM json_each(coalesce(json_extract(game, '$.seatControllers'), roster)) WHERE value = ?
    )
      AND (? IS NULL OR room = ?)
    ON CONFLICT(id) DO NOTHING RETURNING *`).bind(id, Date.now() - checkpointTtl, account.id, room ?? null, room ?? null).first();
  return restored ?? await getMatch(db, id);
}

async function matchUpdate(db, match, game) {
  const delay = game.phase === "roll-result" ? Game.diceResultDelay : Game.trickDisplayDelay;
  const collectAt = timedPhase(game) ? (match.collect_at || Date.now() + delay) : 0;
  const endsTournamentGame = match.winner === null && game.phase === "over" && idPattern.test(match.room);
  if (endsTournamentGame) game.finishedAt ??= Date.now();
  const result = await db.prepare(`UPDATE ranked_matches SET game = ?, collect_at = ?, winner = ?, version = version + 1
    WHERE id = ? AND version = ?`).bind(JSON.stringify(game), collectAt, game.winningTeam, match.id, match.version).run();
  if (result.meta.changes && endsTournamentGame) {
    await settleTournament(db, match.room).catch(error => console.error("Tournament could not be updated", error.message));
  }
  return result.meta.changes > 0;
}

function timedPhase(game) {
  return !game.pause && ["trick", "roll-result"].includes(game.phase);
}

async function matchView(db, match, game, seat, names) {
  const state = Game.view(game, seat);
  delete state.seatControllers;
  if (state.phase === "over" && roomPattern.test(match.room)) {
    const receipt = await db.prepare("SELECT balances FROM match_rating_changes WHERE match_id = ?").bind(match.id).first();
    if (receipt) state.ratingChanges = JSON.parse(receipt.balances).map(([before, after]) => ({before, after, delta:after - before}));
  }
  return {seat, version:match.version, hostSeat:match.host_seat, players:names, playerIds:JSON.parse(match.roster), serverTime:Date.now(), state};
}

function controllingSeat(match, game, account) {
  const i = (game.seatControllers ?? JSON.parse(match.roster)).indexOf(account?.id);
  return i < 0 ? null : i;
}

async function readMatch(db, match, account, body, changed, sendPush) {
  const names = JSON.parse(match.names);
  const game = JSON.parse(match.game);
  const seat = controllingSeat(match, game, account);
  if (body && seat === null) throw new ApiError(403, "Ты смотришь эту партию как зритель.");
  if (seat !== null && timedPhase(game) && match.collect_at <= Date.now()) {
    if (game.phase === "roll-result") Game.finishDice(game);
    else Game.collect(game, names);
    if (await matchUpdate(db, match, game)) {match.version++; changed(match.room);}
    else return latestView(db, match.id, account, names);
    return matchView(db, match, game, seat, names);
  }
  if (!body || body.version !== match.version || game.phase === "over") return matchView(db, match, game, seat, names);
  let updated = game;
  if (body.type === "pause") {
    if (game.pause) return matchView(db, match, game, seat, names);
    game.pause = {seat, name:names[seat], players:names};
  } else if (body.type === "resume") {
    if (!game.pause || (game.pause.seat !== seat && match.host_seat !== seat)) return matchView(db, match, game, seat, names);
    game.pause = null;
  } else if (body.type === "advance" && !game.pause && ["redeal", "result"].includes(game.phase)) {
    updated = Game.deal(game);
    if (game.seatControllers) updated.seatControllers = game.seatControllers;
  } else {
    if (!Game.act(game, seat, body)) return matchView(db, match, game, seat, names);
    if (body.type === "trump") game.trumpBy = names[seat];
  }
  if (await matchUpdate(db, match, updated)) {
    match.version++;
    changed(match.room);
    if (body.type === "resume" && roomPattern.test(match.room)) {
      sendPush(match.room,{match:match.id,kind:"resumed",id:crypto.randomUUID(),at:Date.now()},{account:account.id});
    }
    return matchView(db, match, updated, seat, names);
  }
  return latestView(db, match.id, account, names);
}

async function latestView(db, id, account, names) {
  const latest = await getMatch(db, id);
  const game = JSON.parse(latest.game);
  return matchView(db, latest, game, controllingSeat(latest, game, account), names);
}

async function updateTable(db, env, request, close) {
  const {room, key, host, seated, phase} = await jsonBody(request);
  if (typeof room !== "string" || !roomPattern.test(room) || typeof key !== "string" || !tokenPattern.test(key)) {
    throw new ApiError(400, "Не удалось обновить стол.");
  }
  const hash = await tokenHash(key);
  if (close) {
    await db.prepare("DELETE FROM public_tables WHERE room = ? AND owner_hash = ?").bind(room, hash).run();
    return {ok:true};
  }
  if (typeof host !== "string" || !host.trim() || host.length > 16 || !Number.isInteger(seated) || seated < 1 || seated > 4
      || !["lobby", "playing", "ranked"].includes(phase)) throw new ApiError(400, "Проверь данные стола.");
  const now = Date.now();
  const previous = await db.prepare("SELECT owner_hash, updated_at FROM public_tables WHERE room = ?").bind(room).first();
  if (previous?.owner_hash !== hash) {
    await rateLimit(env.ROOM_LIMIT, "tables:" + (request.headers.get("CF-Connecting-IP") || "unknown"));
  }
  const result = await db.prepare(`INSERT INTO public_tables (room, owner_hash, host, seated, phase, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(room) DO UPDATE SET owner_hash = excluded.owner_hash, host = excluded.host, seated = excluded.seated,
      phase = excluded.phase, updated_at = excluded.updated_at
    WHERE public_tables.owner_hash = excluded.owner_hash OR public_tables.updated_at <= ?`)
    .bind(room, hash, host, seated, phase, now, now - tableTtl).run();
  if (!result.meta.changes) throw new ApiError(409, "Этот стол уже есть в списке.");
  if (!previous) await db.prepare("DELETE FROM public_tables WHERE updated_at <= ?").bind(now - tableTtl).run();
  return {ok:true};
}

async function endpoint(request, env, path, changed, streamRoom, sendPush) {
  const db = env.DB;
  const {method} = request;
  if (method === "GET" && path === "/notifications/key") return pushConfiguration(env);
  const subscription = path.match(/^\/rooms\/(\d{6})\/notifications$/);
  if (subscription && method === "POST") {
    const body = await jsonBody(request, 4096);
    if (typeof body.token !== "string" || !idPattern.test(body.token)) throw new ApiError(403, "Сначала войди за стол.");
    await rateLimit(env.ROOM_LIMIT, "push:" + (request.headers.get("CF-Connecting-IP") || "unknown"));
    return registerTablePush(env,subscription[1],await tokenHash(body.token),body,roomTtl);
  }
  const serverRoom = path.match(/^\/rooms\/(\d{6})$/);
  if (method === "POST" && serverRoom) {
    const body = await jsonBody(request, 8192);
    if (typeof body.token !== "string" || !idPattern.test(body.token)) throw new ApiError(400, "Не удалось войти за стол.");
    const identity = await tokenHash(body.token);
    const account = ["create", "join", "account", "substitute-offer", "substitute-answer"].includes(body.kind)
      ? await authorize(request, db, false) : null;
    if (body.kind === "create" || body.kind === "join") await rateLimit(env.ROOM_LIMIT, "rooms:" + (request.headers.get("CF-Connecting-IP") || "unknown"));
    return serveRoom(db, serverRoom[1], body, identity, account, match => {
      changed(path);
      if (match) changed("/matches/" + match);
    }, sendPush);
  }
  if (method === "GET" && path === "/tournaments/leaders") return listTournamentLeaders(db);
  if (method === "GET" && ["/tournaments", "/tournaments/history"].includes(path)) {
    const query = new URL(request.url).searchParams;
    const accountId = query.get("scope") === "mine" ? (await authorize(request, db)).id : null;
    if (path === "/tournaments") return listTournaments(db, query.get("view") === "current", accountId);
    const after = query.get("after");
    if (after !== null && !idPattern.test(after)) throw new ApiError(400, "Проверь страницу истории.");
    return listTournamentHistory(db, after, accountId);
  }
  if (path === "/tournaments" && method === "POST") {
    const account = await authorize(request, db);
    await rateLimit(env.ROOM_LIMIT, "tournaments:" + account.id);
    const body = await jsonBody(request);
    if (body.id !== undefined && (typeof body.id !== "string" || !idPattern.test(body.id))) {
      throw new ApiError(400, "Проверь данные турнира.");
    }
    return createTournament(db, account, body);
  }
  const tournament = path.match(/^\/tournaments\/([0-9a-f-]+)$/);
  if (tournament && idPattern.test(tournament[1])) {
    if (method === "GET") return readTournament(db, tournament[1], await authorize(request, db, false));
    if (method === "POST") {
      const account = await authorize(request, db);
      await rateLimit(env.ROOM_LIMIT, "tournament:" + account.id);
      return manageTournament(db, tournament[1], account, await jsonBody(request));
    }
  }
  const stickerRoute = path.match(/^\/stickers(?:\/([0-9a-f-]+)(\/image)?)?$/);
  if (stickerRoute && (!stickerRoute[1] || idPattern.test(stickerRoute[1]))) {
    const [, id, image] = stickerRoute;
    if (image && method === "GET") return stickerImage(db, id, new URL(request.url).searchParams.get("play") === "once");
    if (image) throw new ApiError(404, "Стикер не найден.");
    const account = await authorize(request, db);
    if (method === "POST") await rateLimit(env.ROOM_LIMIT, "sticker:" + account.id);
    return stickerLibrary(request, db, account.id, id);
  }
  if (method === "POST" && path === "/register") return credentials(request, db, env, true);
  if (method === "POST" && path === "/login") return credentials(request, db, env, false);
  if (method === "GET" && path === "/tables") {
    const now = Date.now();
    if (new URL(request.url).searchParams.get("server") === "1") {
      const {results} = await db.prepare(`SELECT room, host, seated, phase, 0 AS away, 1 AS server, updated_at
        FROM server_rooms WHERE updated_at > ? UNION ALL
        SELECT room, host, seated, phase, updated_at <= ? AS away, 0 AS server, updated_at FROM public_tables
        WHERE updated_at > ? AND room NOT IN (SELECT room FROM server_rooms WHERE updated_at > ?)
        ORDER BY away, updated_at DESC LIMIT 50`).bind(now - tableTtl, now - tableOnlineWindow, now - tableTtl, now - tableTtl).all();
      return {tables:results.map(({updated_at, ...table}) => table)};
    }
    const {results} = await db.prepare(`SELECT room, host, seated, phase, updated_at <= ? AS away FROM public_tables WHERE updated_at > ?
      ORDER BY away, CASE phase WHEN 'lobby' THEN 0 ELSE 1 END, updated_at DESC LIMIT 50`)
      .bind(now - tableOnlineWindow, now - tableTtl).all();
    return {tables:results};
  }
  const publicRoom = path.match(/^\/tables\/(\d{6})$/);
  if (method === "GET" && publicRoom) {
    const now = Date.now();
    const hosted = await db.prepare("SELECT room, host, seated, phase, 0 AS away, 1 AS server FROM server_rooms WHERE room=? AND updated_at>?")
      .bind(publicRoom[1], now - tableTtl).first();
    if (hosted) return {table:hosted};
    const table = await db.prepare(`SELECT room, host, seated, phase, updated_at <= ? AS away FROM public_tables
      WHERE room = ? AND updated_at > ?`).bind(now - tableOnlineWindow, publicRoom[1], now - tableTtl).first();
    if (!table) throw new ApiError(404, "Стол уже закрыт или истёк срок ожидания.");
    return {table};
  }
  if (method === "POST" && (path === "/tables" || path === "/tables/close")) {
    return updateTable(db, env, request, path.endsWith("/close"));
  }
  if (method === "GET" && path === "/leaders") {
    const {results} = await db.prepare(`SELECT login, display_name AS name, rating, wins, losses FROM accounts
      WHERE wins + losses > 0 ORDER BY rating DESC, wins DESC, login_key LIMIT 50`).all();
    return {players:results};
  }
  if (method === "GET" && path === "/statistics") return playerStatistics(db);
  const playerRoute = path.match(/^\/players\/([0-9a-f-]+)(\/matches)?$/);
  if (method === "GET" && playerRoute && idPattern.test(playerRoute[1])) {
    const [, id, history] = playerRoute;
    if (history) {
      if (!await db.prepare("SELECT 1 FROM accounts WHERE id = ?").bind(id).first()) {
        throw new ApiError(404, "Профиль игрока не найден.");
      }
      return rankedMatchHistory(db, id, new URL(request.url).searchParams.get("after"));
    }
    const player = await profile(db, id);
    if (!player) throw new ApiError(404, "Профиль игрока не найден.");
    return {profile:player};
  }
  const matchRoute = path.match(/^\/matches\/([0-9a-f-]+)(\/seat)?$/);
  if (matchRoute && idPattern.test(matchRoute[1]) && ["GET", "POST"].includes(method)) {
    const [ , id, seatPath] = matchRoute;
    const account = await authorize(request, db, method !== "GET" || Boolean(seatPath));
    const match = await getMatch(db, id) ?? await restoreMatch(db, id, account, streamRoom);
    if (!match || streamRoom && match.room !== streamRoom) throw new ApiError(404, "Партия не найдена.");
    if (!seatPath) return readMatch(db, match, account, method === "POST" ? await jsonBody(request) : null, room => changed(path, room), sendPush);
    const roster = JSON.parse(match.roster);
    if (method !== "POST" || roster[match.host_seat] !== account.id) throw new ApiError(403, "Доступно ведущему.");
    const {ticket} = await jsonBody(request);
    const player = await ticketFor(db, match.room, ticket);
    return {seat:controllingSeat(match, JSON.parse(match.game), player) ?? -1};
  }
  const account = await authorize(request, db);
  if (method === "GET" && path === "/me/matches") {
    return rankedMatchHistory(db, account.id, new URL(request.url).searchParams.get("after"));
  }
  if (method === "GET" && path === "/me") return {profile:await profile(db, account.id)};
  if (method === "POST" && path === "/me") {
    await rateLimit(env.ROOM_LIMIT, "profile:" + account.id);
    return updateProfile(db, account.id, await jsonBody(request, 8192));
  }
  if (method === "POST" && path === "/logout") {
    await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(account.hash).run();
    return {ok:true};
  }
  if (method === "POST" && path === "/ticket") {
    await rateLimit(env.ROOM_LIMIT, "ticket:" + account.id);
    const {room} = await jsonBody(request);
    if (typeof room !== "string" || !roomPattern.test(room)) throw new ApiError(400, "Проверь код комнаты.");
    const ticket = randomHex(32);
    const now = Date.now();
    await db.batch([
      db.prepare("DELETE FROM room_tickets WHERE expires_at <= ?").bind(now),
      db.prepare("INSERT INTO room_tickets (token_hash, account_id, room, expires_at) VALUES (?, ?, ?, ?)")
        .bind(await tokenHash(ticket), account.id, room, now + day)
    ]);
    return {ticket};
  }
  if (method === "POST" && path === "/matches") {
    await rateLimit(env.ROOM_LIMIT, "match:" + account.id);
    return createMatch(db, await jsonBody(request), account);
  }
  throw new ApiError(404, "Страница не найдена.");
}

const isRoomPath = path => /^\/rooms\/\d{6}$/.test(path);
const isMatchPath = path => path.startsWith("/matches/") && idPattern.test(path.slice(9));
export function gameStreamScope(path) {
  if (!path.startsWith("/stream/")) return null;
  const scope = path.slice(7);
  return isRoomPath(scope) || isMatchPath(scope) ? scope : null;
}

async function apiResponse(request, env, path, changed, headers = {}, streamRoom, context) {
  try {
    const sendPush = (...args) => {
      const delivery = deliverTablePush(env,...args).catch(() => console.warn("Table notification unavailable"));
      context?.waitUntil?.(delivery);
    };
    const result = await endpoint(request, env, path, changed, streamRoom, sendPush);
    if (!(result instanceof Response)) return Response.json(result, {headers});
    for (const [name, value] of Object.entries(headers)) if (!result.headers.has(name)) result.headers.set(name, value);
    return result;
  } catch (error) {
    if (error instanceof ApiError) return Response.json({error:error.message}, {status:error.status, headers});
    console.error("Account service request failed", error.message);
    return Response.json({error:"Сервис аккаунтов временно недоступен."}, {status:503, headers});
  }
}

function publishGameChange(binding, context, path, room) {
  if (!binding || !context) return;
  const scopes = roomPattern.test(room) ? [path, "/rooms/" + room] : [path];
  for (const scope of scopes) context.waitUntil(binding.getByName(scope).fetch("https://game-stream.invalid/change", {
    method:"POST", body:path
  }).catch(() => {}));
}

export class GameGateway {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  fetch() {
    if (this.state.getWebSockets().length >= 4) return new Response(null, {status:429});
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    return new Response(null, {status:101, webSocket:client});
  }

  async webSocketMessage(socket, message) {
    if (typeof message !== "string" || message.length > 13_400_000) {
      socket.close(1008, "Invalid gateway request");
      return;
    }
    let data;
    try {data = JSON.parse(message);} catch {return;}
    if (!data || !Number.isSafeInteger(data.id)) return;
    const {id, method, path, authorization, contentType, ip, data:body} = data;
    let response;
    try {
      if (this.env.GAME_MOVING || this.env.GAME_MOVED_TO) throw new ApiError(503, "Переносим игровой сервер.");
      if (!["GET", "POST", "DELETE"].includes(method) || typeof path !== "string" ||
          !/^\/[a-z0-9/.-]+(?:\?[^\s]*)?$/.test(path) || path.startsWith("//") || path.length > 2048) {
        throw new ApiError(400, "Проверь данные запроса.");
      }
      const headers = new Headers();
      if (authorization) headers.set("Authorization", authorization);
      if (contentType) headers.set("Content-Type", contentType);
      if (ip) headers.set("CF-Connecting-IP", ip);
      const url = new URL(path, "https://game-gateway.invalid");
      const request = new Request(url, {method, headers, body:body ? Uint8Array.fromBase64(body) : undefined});
      response = await apiResponse(request, this.env, url.pathname,
        (changed, room) => publishGameChange(this.env.GAME_STREAM, this.state, changed, room), {}, undefined, this.state);
    } catch (error) {
      response = Response.json({error:error instanceof ApiError ? error.message : "Игровой сервер временно недоступен."},
        {status:error instanceof ApiError ? error.status : 503});
    }
    try {
      const type = response.headers.get("Content-Type");
      const cache = response.headers.get("Cache-Control");
      const bytes = new Uint8Array(await response.arrayBuffer());
      socket.send(JSON.stringify({id, status:response.status, type, cache, data:bytes.toBase64()}));
    } catch {}
  }

  webSocketClose(socket, code) {
    if (code !== 1006) socket.close();
  }
}

export class GameStream {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.rates = new WeakMap();
  }

  notify(path, sender) {
    const message = JSON.stringify({changed:path});
    for (const socket of this.state.getWebSockets()) {
      if (socket !== sender) try {socket.send(message);} catch {}
    }
  }

  async upgradeStatus(scope) {
    if (this.state.getWebSockets().length >= 48) return 429;
    const room = isRoomPath(scope);
    const exists = await this.env.DB.prepare(room ? "SELECT 1 FROM server_rooms WHERE room=?" : "SELECT 1 FROM ranked_matches WHERE id=?")
      .bind(scope.split("/").at(-1)).first();
    return exists ? 101 : 404;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/change" && request.method === "POST") {
      this.notify(await request.text());
      return new Response(null, {status:204});
    }
    const scope = gameStreamScope(url.pathname);
    if (!scope) return new Response(null, {status:404});
    const status = await this.upgradeStatus(scope);
    if (status !== 101) return new Response(null, {status});
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    server.serializeAttachment({scope, ip:request.headers.get("CF-Connecting-IP")});
    return new Response(null, {status:101, webSocket:client});
  }

  async webSocketMessage(socket, message) {
    if (this.env.GAME_MOVING || this.env.GAME_MOVED_TO) {
      socket.close(1012, "Game server moved");
      return;
    }
    const now = Date.now();
    let rate = this.rates.get(socket);
    if (!rate || now - rate.start >= 1000) this.rates.set(socket, rate = {start:now, count:0});
    if (++rate.count > 10 || typeof message !== "string" || message.length > 12288) {
      socket.close(1008, "Game request limit");
      return;
    }
    let value;
    try {value = JSON.parse(message);} catch {return;}
    if (!value || !Number.isSafeInteger(value.id)) return;
    const {id, path, body, token} = value;
    const {scope, ip} = socket.deserializeAttachment();
    const room = isRoomPath(scope);
    let status = 400, payload = {error:"Проверь данные запроса."};
    if (typeof path === "string" && (path === scope || room && isMatchPath(path)) &&
        (!isRoomPath(path) || body && body.kind !== "create")) {
      const headers = {};
      if (typeof token === "string" && tokenPattern.test(token)) headers.Authorization = "Bearer " + token;
      if (ip) headers["CF-Connecting-IP"] = ip;
      const request = new Request("https://game-stream.invalid" + path, body === undefined ? {headers}
        : {method:"POST", headers, body:JSON.stringify(body)});
      const response = await apiResponse(request, this.env, path, changed => this.notify(changed, socket), {}, room ? scope.slice(7) : undefined, this.state);
      status = response.status;
      payload = await response.json();
    }
    try {socket.send(JSON.stringify({id, status, payload}));} catch {}
  }

  webSocketClose(socket, code) {
    if (code !== 1006) socket.close();
  }
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin");
    if (origin !== env.GAME_ORIGIN) return new Response(null, {status:403});
    const headers = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Max-Age": "600",
      "Cache-Control": "no-store",
      "Vary": "Origin"
    };
    if (request.method === "OPTIONS") return new Response(null, {status:204, headers});
    const path = new URL(request.url).pathname;
    if (path === "/server-gateway") {
      const key = env.GAME_GATEWAY_KEY;
      const supplied = request.headers.get("Authorization")?.slice(7);
      if (!key || !env.GAME_GATEWAY || request.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
          !request.headers.get("Authorization")?.startsWith("Bearer ") || supplied.length !== key.length ||
          !crypto.subtle.timingSafeEqual(encoder.encode(supplied), encoder.encode(key))) {
        return new Response(null, {status:403, headers});
      }
      return env.GAME_GATEWAY.getByName("reserve").fetch(request);
    }
    if (env.GAME_MOVING) {
      return Response.json({error:"Переносим игровой сервер. Попробуй подключиться чуть позже."}, {status:503, headers});
    }
    if (env.GAME_MOVED_TO) {
      const target = new URL(request.url);
      const destination = new URL(env.GAME_MOVED_TO);
      target.protocol = destination.protocol;
      target.host = destination.host;
      try {return await fetch(new Request(target, request));}
      catch {
        return Response.json({error:"Игровой сервер временно недоступен."}, {status:503, headers});
      }
    }
    const binding = env.GAME_STREAM;
    if (binding && request.method === "GET" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const scope = gameStreamScope(path);
      if (scope) return binding.getByName(scope).fetch(request);
    }
    return apiResponse(request, env, path, (changed, room) => publishGameChange(binding, ctx, changed, room), headers, undefined, ctx);
  }
};
