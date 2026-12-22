import Game from "../game.js";
import Bot from "../bot.js";
import Reactions from "../reactions.js";
import "../bot-model.js";

export const roomTtl = 30 * 60 * 1000;
export const checkpointTtl = 7 * 24 * 60 * 60 * 1000;
const seats = [0, 1, 2, 3];
const presence = 40_000, heartbeat = 12_000;
const avatars = new Set(["fox", "panda", "owl", "frog", "tiger", "bear", "octopus", "cat"]);
const stickers = new Map([["trump", "Козырь!"], ["nice", "Хороший ход!"], ["take", "Забираю!"], ["again", "Реванш?"]]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const error = (status, message, code) => Response.json({error:message, code}, {status});
const read = (db, code) => db.prepare("SELECT * FROM server_rooms WHERE room = ?").bind(code).first();
const nameOf = (value, limit) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const live = (member, now) => Boolean(member && !member.sleep && !member.left && now - member.seen < presence);
const awakeSeat = (state, seat, now) => live(state.members[state.seats[seat]], now);
const hostSeat = state => Math.max(0, state.seats.indexOf(state.seats.includes(state.owner) ? state.owner : state.delegate));
const canManage = (state, key, now) => key === state.owner || state.seats.includes(key) &&
  (!state.seats.includes(state.owner) || !live(state.members[state.owner], now));
const phase = state => state.match ? "ranked" : state.game ? "playing" : "lobby";
const occupancy = state => state.seats.filter(Boolean).length;
function notifyAvailableAt(state, key) {
  const cooldowns = state.notifyCooldowns;
  return Math.max(cooldowns?.[key] || 0, cooldowns?.[state.members[key]?.account] || 0);
}
const label = (state, seat) => state.members[state.seats[seat]]?.name || ["Алия", "Лев", "Мира", "Тимур"][seat];
const closedRoom = () => error(404, "Стол закрыт или срок хранения партии истёк.", "room-gone");

async function restoreRoom(db, code, key, now) {
  // Restrict revival to seats and the owner. A conflict keeps the more recent live state.
  const restored = await db.prepare(`INSERT INTO server_rooms (room, host, seated, phase, updated_at, version, state)
    SELECT room, host, seated, phase, ?, version + 1, json_set(state, '$.preview', NULL)
    FROM server_room_checkpoints
    WHERE room = ? AND updated_at > ?
      AND (json_extract(state, '$.owner') = ? OR EXISTS (SELECT 1 FROM json_each(state, '$.seats') WHERE value = ?))
    ON CONFLICT(room) DO UPDATE SET updated_at = excluded.updated_at, version = server_rooms.version + 1
    WHERE server_rooms.updated_at <= ?
      AND (json_extract(server_rooms.state, '$.owner') = ?
        OR EXISTS (SELECT 1 FROM json_each(server_rooms.state, '$.seats') WHERE value = ?))
    RETURNING *`).bind(now, code, now - checkpointTtl, key, key, now - roomTtl, key, key).first();
  if (restored) return restored;
  const liveRow = await read(db, code);
  return liveRow?.updated_at > now - roomTtl ? liveRow : null;
}

export function validAvatar(value) {
  return avatars.has(value) || typeof value === "string" && value.length <= 6144
    && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function memberOf(body, account, now) {
  return {name:account?.name || nameOf(body.name, 16) || account?.login || "Игрок",
    avatar:account?.avatar || (validAvatar(body.avatar) ? body.avatar : "fox"), viewer:uuid.test(body.viewer) ? body.viewer : null,
    account:account?.id ?? null, seen:now, sleep:false, peer:null, voice:false, mic:false, listening:false};
}

function touch(state, now) {
  state.revision++;
  state.preview = null;
  const game = state.game;
  state.due = !game || game.pause ? 0 : now + (game.phase === "roll-result" ? Game.diceResultDelay : game.phase === "trick" ? Game.trickDisplayDelay : 680);
}

function move(state, seat, action, now) {
  if (!Game.act(state.game, seat, action)) return false;
  if (action.type === "trump") state.game.trumpBy = awakeSeat(state, seat, now) ? label(state, seat) : "Бот";
  touch(state, now);
  return true;
}

function botSeats(state) {
  return state.bots && !state.match ? seats.filter(i => state.seats[i] === null) : [];
}

function drawForBots(state, now) {
  const draw = state.seatDraw;
  let bot;
  while ((bot = draw.waiting.find(i => state.seats[i] === null)) !== undefined) Game.drawSeatCard(draw, bot);
  if (!draw.waiting.length) draw.endsAt = now + Game.diceResultDelay;
  touch(state, now);
}

function launchGame(state, now, rated, order = seats) {
  state.seats = order.map(i => state.seats[i]);
  if (state.startScores) state.startScores = order.map(i => state.startScores[i]);
  state.reseating = false;
  state.swap = null;
  state.seatDraw = null;
  state.substitution = null;
  if (rated) state.match = crypto.randomUUID();
  else state.game = Game.startDice(state.startScores);
  touch(state, now);
  if (rated) return state.seats.map(id => state.members[id].account);
}

function tick(state, now) {
  const game = state.game;
  if (!game || game.pause || state.due > now || !seats.some(i => awakeSeat(state, i, now))) return false;
  if (game.phase === "roll-result") Game.finishDice(game);
  else if (game.phase === "trick") Game.collect(game, seats.map(i => label(state, i)));
  else if (["roll", "trump", "bid", "play"].includes(game.phase) && botSeats(state).includes(game.turn)) {
    const view = Game.view(game, game.turn);
    return move(state, game.turn, Bot.choose(view, {model:globalThis.FortyOneBotModel, sampleLimit:12}), now);
  } else return false;
  touch(state, now);
  return true;
}

function view(state, key, now) {
  const index = state.seats.indexOf(key), seat = index < 0 ? null : index;
  const members = Object.entries(state.members).filter(([, member]) => live(member, now));
  const voice = members.filter(([, m]) => m.voice && m.peer).map(([id, m]) => ({
    id:m.peer, seat:seats.find(i => state.seats[i] === id) ?? null, mic:m.mic, listening:m.listening
  }));
  const watchers = new Map();
  for (const [id, m] of members) {
    if (state.seats.includes(id)) continue;
    const previous = watchers.get(m.viewer || id);
    watchers.set(m.viewer || id, {name:m.name, joined:previous?.joined || m.voice,
      peers:[...previous?.peers ?? [], ...(m.voice && m.peer ? [m.peer] : [])],
      mic:previous?.mic || m.voice && m.mic, listening:previous?.listening || m.voice && m.listening});
  }
  const bots = botSeats(state);
  const draw = state.seatDraw;
  const offer = state.substitution;
  const substitution = offer && offer.until > now && (key === offer.from || state.seats[offer.seat] === key)
    ? {id:offer.id, incoming:key !== offer.from, from:state.members[offer.from]?.name, seat:offer.seat} : null;
  return {seat, hostSeat:hostSeat(state), manages:canManage(state, key, now), owner:state.owner === key,
    title:state.members[state.owner].name, seating:state.seating, revision:state.revision, chat:state.chat, chatTime:now,
    announcement:state.announcement || null, notifyStartAvailableAt:notifyAvailableAt(state,key),
    players:state.seats.map(id => state.members[id]?.name ?? null),
    seatNames:state.seats.map(id => state.members[id]?.name ?? null), avatars:state.seats.map(id => state.members[id]?.avatar ?? null),
    online:seats.map(i => awakeSeat(state, i, now)), free:draw ? [] : seats.filter(i => state.seats[i] === null), bots,
    accountSeats:state.seats.map(id => Boolean(state.members[id]?.account)),
    playerIds:state.seats.map(id => state.members[id]?.account ?? null),
    watchers:[...watchers.values()], voice, botsEnabled:state.bots, reseating:state.reseating,
    seatSwap:state.swap, cardPreview:state.preview, rankedId:state.match, rated:state.rated !== false,
    substitution,
    seatDraw:draw ? {id:draw.id, round:draw.round, waiting:draw.waiting, cards:draw.cards,
      high:draw.endsAt ? draw.high : null, endsAt:draw.endsAt || null} : null,
    startScores:state.startScores ?? [0,0,0,0],
    state:state.game ? Game.view(state.game, seat) : null};
}

async function write(db, row, state, now, ranked, leavingKey, transfer) {
  const update = db.prepare(`UPDATE server_rooms SET state=?, host=?, seated=?, phase=?, updated_at=?, version=version+1
    WHERE room=? AND version=? ${transfer ? "AND EXISTS (SELECT 1 FROM ranked_matches WHERE id=? AND winner IS NULL AND version=?)" : ""}`)
    .bind(JSON.stringify(state), state.members[state.owner].name, occupancy(state), phase(state), now, row.room, row.version,
      ...(transfer ? [state.match,transfer.version] : []));
  if (transfer) {
    const delegate = db.prepare(`UPDATE ranked_matches SET game=json_set(game,'$.seatControllers',json(?)), version=version+1
      WHERE id=? AND version=? AND EXISTS (SELECT 1 FROM server_rooms WHERE room=? AND version=?
        AND json_extract(state, '$.lastSubstitution')=?)`)
      .bind(JSON.stringify(transfer.controllers),state.match,transfer.version,row.room,row.version+1,state.lastSubstitution);
    const [stored] = await db.batch([update,delegate]);
    return stored.meta.changes > 0;
  }
  if (leavingKey) {
    const unsubscribe = db.prepare(`DELETE FROM table_push_subscriptions WHERE room=? AND owner_key=? AND member_key=?
      AND EXISTS (SELECT 1 FROM server_rooms WHERE room=? AND version=?)`).bind(row.room,state.owner,leavingKey,row.room,row.version);
    const [,stored] = await db.batch([unsubscribe,update]);
    return stored.meta.changes > 0;
  }
  if (!ranked) return (await update.run()).meta.changes > 0;
  const seed = db.prepare(`INSERT INTO ranked_matches (id, room, host_seat, roster, names, game)
    SELECT ?, ?, ?, ?, ?, ? FROM server_rooms WHERE room=? AND version=? AND json_extract(state, '$.match')=?`)
    .bind(state.match, row.room, hostSeat(state), JSON.stringify(ranked), JSON.stringify(seats.map(i => label(state, i))),
      JSON.stringify(Game.startDice(state.startScores)), row.room, row.version + 1, state.match);
  const [stored] = await db.batch([update, seed]);
  return stored.meta.changes > 0;
}

export async function serveRoom(db, code, body, key, account, changed = () => {}, sendPush = () => {}) {
  const {kind} = body;
  const marker = typeof body.presence === "string" && uuid.test(body.presence) ? body.presence : null;
  if (account) account = await db.prepare("SELECT id, login, display_name AS name, avatar FROM accounts WHERE id = ?").bind(account.id).first();
  if (kind === "create") {
    const now = Date.now(), member = memberOf(body, account, now);
    if (marker) member.presence = marker;
    const data = {owner:key, seats:[key,null,null,null], members:{[key]:member}, seating:"random", bots:true,
      revision:0, due:0, chat:[], game:null, match:null, reseating:false, swap:null, preview:null};
    if (body.startWithBots === true) {
      data.seats = Game.shuffle(data.seats);
      data.game = Game.startDice();
      touch(data, now);
    }
    await db.batch([
      db.prepare("DELETE FROM server_rooms WHERE updated_at <= ?").bind(now - roomTtl),
      db.prepare("DELETE FROM server_room_checkpoints WHERE updated_at <= ?").bind(now - checkpointTtl),
      db.prepare("DELETE FROM ranked_match_checkpoints WHERE saved_at <= ?").bind(now - checkpointTtl)
    ]);
    const stored = await db.prepare(`INSERT INTO server_rooms(room,host,seated,phase,updated_at,state)
      SELECT ?,?,1,?,?,? WHERE NOT EXISTS (SELECT 1 FROM public_tables WHERE room=? AND updated_at>?)
        AND NOT EXISTS (SELECT 1 FROM server_room_checkpoints WHERE room=? AND updated_at>?)
      ON CONFLICT(room) DO NOTHING`).bind(code, member.name, phase(data), now, JSON.stringify(data),
        code, now - roomTtl, code, now - checkpointTtl).run();
    if (stored.meta.changes) {changed(); return view(data, key, now);}
    const existing = await restoreRoom(db, code, key, now);
    if (existing && JSON.parse(existing.state).owner === key) return view(JSON.parse(existing.state), key, now);
    return error(409, "Код уже занят. Открой стол ещё раз.");
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    let row = await read(db, code);
    const now = Date.now();
    if (!row || row.updated_at <= now - roomTtl) {
      if (!["sync", "join", "close", "leave"].includes(kind)) return error(409, "Сначала восстанови подключение к столу.", "room-busy");
      row = await restoreRoom(db, code, key, now);
      if (!row) return closedRoom();
    }
    const state = JSON.parse(row.state);
    const wasFull = occupancy(state) === 4, wasPaused = Boolean(state.game?.pause);
    let member = state.members[key], dirty = false, ranked, transfer;
    if (kind === "leave" && !member) {
      // An idle spectator can disappear from presence before explicitly leaving.
      await db.prepare("DELETE FROM table_push_subscriptions WHERE room=? AND owner_key=? AND member_key=?").bind(code,state.owner,key).run();
      return {ok:true};
    }
    if (!member && kind !== "join") return error(403, "Сначала войди за стол.");
    if (kind === "join") {
      if (!member) {
        for (const id of Object.keys(state.members)) if (id !== state.owner && !state.seats.includes(id) && !live(state.members[id], now)) delete state.members[id];
        if (Object.keys(state.members).length >= 24) return error(409, "Стол заполнен.");
        member = state.members[key] = memberOf(body, account, now);
      }
      if (body.reclaim === true && account && !state.seats.includes(key) && !state.seatDraw) {
        const previous = state.seats.find(id => state.members[id]?.account === account.id && !live(state.members[id], now));
        if (previous) {
          state.seats[state.seats.indexOf(previous)] = key;
          if (previous === state.owner || previous === state.delegate) state.delegate = key;
          if (state.substitution) state.substitution = null;
          touch(state, now);
        }
      }
      if (!body.watch && !state.match && !state.seatDraw && !state.seats.includes(key) && (state.game || state.seating === "random")) {
        const empty = state.seats.indexOf(null);
        if (empty >= 0) state.seats[empty] = key;
      }
      delete member.left;
      dirty = true;
    }
    if (kind === "close") {
      if (key !== state.owner) return error(403, "Закрыть стол может его создатель.");
      await db.batch([
        db.prepare("DELETE FROM server_room_checkpoints WHERE room=? AND json_extract(state, '$.owner')=?").bind(code, key),
        db.prepare("DELETE FROM server_rooms WHERE room=? AND json_extract(state, '$.owner')=?").bind(code, key)
      ]);
      changed();
      return {closed:true};
    }
    if (kind === "sleep") {
      if ((marker && member.presence !== marker) || member.sleep) return {ok:true};
      member.sleep = true;
      member.seen = now;
      if (await write(db, row, state, now)) {changed(); return {ok:true};}
      continue;
    }
    const changedPresence = marker && marker !== member.presence;
    const dormant = marker && member.sleep && !changedPresence && kind !== "join";
    const cameOnline = !dormant && !live(member, now);
    if (!dormant && (changedPresence || member.sleep || now - member.seen >= heartbeat || kind !== "sync")) {
      member.seen = now;
      member.sleep = false;
      if (marker) member.presence = marker;
      dirty = true;
    }
    dirty ||= kind !== "sync";
    const player = state.seats.indexOf(key);
    const manager = canManage(state, key, now);
    const game = state.game;
    let rejected;
    if (kind === "notify-start") {
      if (player < 0 || member.left) return error(403, "Позвать к игре может игрок, занявший место за столом.");
      const retryAt = notifyAvailableAt(state,key);
      if (retryAt > now) return Response.json({error:"Ты уже позвал стол. Повтори через минуту.",code:"notify-cooldown",retryAt}, {status:429});
      state.notifyCooldowns = Object.fromEntries(Object.entries(state.notifyCooldowns || {}).filter(([,until]) => until > now));
      state.notifyCooldowns[key] = now + 60_000;
      if (member.account) state.notifyCooldowns[member.account] = now + 60_000;
      state.announcement = {id:crypto.randomUUID(),room:code,kind:"started",at:now,name:member.name};
    } else if (kind === "custom") {
      if (key !== state.owner || game || state.match || state.seatDraw) return error(403, "Настройки доступны ведущему до начала партии.");
      if (typeof body.rated !== "boolean" || !Array.isArray(body.scores) || body.scores.length !== 4 ||
          body.scores.some(score => !Number.isInteger(score) || score < -999 || score > 40)) {
        return error(400, "Начальный счёт каждого игрока должен быть целым числом от −999 до 40.");
      }
      state.rated = body.rated;
      state.startScores = body.scores;
    } else if (kind === "start" && !game && !state.match && !state.seatDraw && manager && player >= 0) {
      const full = occupancy(state) === seats.length;
      if (!full && !state.bots) return error(409, "Для старта нужны четыре игрока или включённые боты.");
      const useRating = full && state.rated !== false;
      if (useRating) {
        const ids = state.seats.map(id => state.members[id].account);
        if (!ids.every(Boolean) || new Set(ids).size !== 4) return error(409, "Для рейтинга нужны четыре разных аккаунта.");
      }
      if (state.seating === "random") {
        state.seatDraw = {...Game.startSeatDraw(), id:crypto.randomUUID(), rated:useRating};
        state.swap = null;
        drawForBots(state, now);
      } else ranked = launchGame(state, now, useRating);
    } else if (kind === "draw-seat" && player >= 0 && state.seatDraw?.id === body.id) {
      const draw = state.seatDraw;
      if (draw.round === body.round && draw.waiting.includes(player)) {
        Game.drawSeatCard(draw, player);
        drawForBots(state, now);
      }
    } else if (kind === "action" && player >= 0 && game) {
      if (body.revision !== state.revision || !move(state, player, body.action, now)) {
        rejected = "Ход уже изменился или эта карта недоступна.";
      }
    } else if (kind === "pause-game" && player >= 0 && game && Boolean(game.pause) !== body.paused) {
      if (body.paused === true) game.pause = {seat:player, name:member.name, players:state.seats.map((_, i) => label(state, i))};
      else if (body.paused === false && (manager || game.pause?.seat === player)) game.pause = null;
      touch(state, now);
    } else if (kind === "advance" && player >= 0) {
      if (state.match && manager) {
        const outcome = await db.prepare("SELECT winner FROM ranked_matches WHERE id=?").bind(state.match).first();
        if (typeof outcome?.winner === "number") {
          state.match = null;
          state.substitution = null;
          state.startScores = [0,0,0,0];
          state.reseating = true;
          touch(state, now);
        }
      } else if (game && !game.pause && ["result", "redeal", "over"].includes(game.phase)) {
        if (game.phase === "over") {state.game = null; state.substitution = null; state.startScores = [0,0,0,0]; state.reseating = true;}
        else state.game = Game.deal(game);
        touch(state, now);
      }
    } else if (kind === "leave") {
      if (state.substitution?.from === key || state.substitution?.seat === player) state.substitution = null;
      if (state.match && player >= 0) {member.left = true; member.voice = false;}
      else {
        member.left = true;
        if (player >= 0) {
          state.seats[player] = null;
          if (state.seatDraw) {state.seatDraw = null; touch(state, now);}
        }
        if (state.swap?.from === player || state.swap?.to === player) state.swap = null;
        if (game?.pause?.seat === player) {game.pause = null; touch(state, now);}
        if (key !== state.owner) delete state.members[key];
      }
    } else if (kind === "settings" && manager && !state.seatDraw) {
      if (typeof body.bots === "boolean") state.bots = body.bots;
      if (!game && !state.match && ["choose", "random"].includes(body.seating)) {state.seating = body.seating; state.swap = null;}
    } else if (player < 0 && !state.match && !state.seatDraw && (kind === "take-seat" || kind === "choose-seat")) {
      const target = kind === "choose-seat" ? body.seat : state.seats.indexOf(null);
      if (seats.includes(target) && state.seats[target] === null) state.seats[target] = key;
      else rejected = "Место уже недоступно. Выбери другое место.";
    } else if (kind === "choose-seat" && !body.sit && !game && !state.match && !state.seatDraw && seats.includes(body.seat)) {
      if (state.seats[body.seat] === null) {
        if (player >= 0) state.seats[player] = null;
        state.seats[body.seat] = key;
        state.swap = null;
      } else if (state.reseating && player >= 0 && player !== body.seat && !state.swap) state.swap = {from:player, to:body.seat};
    } else if (kind === "seat-swap" && state.swap?.to === player) {
      const {from,to} = state.swap;
      if (body.accept === true) [state.seats[from],state.seats[to]] = [state.seats[to],state.seats[from]];
      state.swap = null;
    } else if (kind === "substitute-offer" || kind === "substitute-answer") {
      const match = state.match ? await db.prepare("SELECT version, roster, game, winner FROM ranked_matches WHERE id=?").bind(state.match).first() : null;
      if (!(match?.winner === null || game && game.phase !== "over")) return error(409, "Замена доступна во время партии.");
      const offer = state.substitution;
      if (kind === "substitute-offer") {
        if (player >= 0 || !seats.includes(body.seat) || !state.seats[body.seat]) return error(409, "Выбери игрока за столом.");
        if (match && (!account || (JSON.parse(match.game).seatControllers ?? JSON.parse(match.roster)).includes(account.id))) {
          return error(409, "Для замены нужен аккаунт зрителя, который сейчас не играет за столом.");
        }
        if (offer?.until > now) return error(409, "За столом уже ждут ответа на предложение о замене.");
        state.substitution = {id:crypto.randomUUID(),from:key,seat:body.seat,until:now+60000,account:account?.id ?? null};
      } else {
        if (!offer || offer.id !== body.id || offer.until <= now || offer.seat !== player) return error(409, "Предложение о замене уже недоступно.");
        if (body.accept === true) {
          const incoming = state.members[offer.from];
          if (!live(incoming, now) || state.seats.includes(offer.from)) return error(409, "Зритель больше не ждёт замену.");
          if (match) {
            const controllers = JSON.parse(match.game).seatControllers ?? JSON.parse(match.roster);
            if (controllers[player] !== account?.id || !offer.account || incoming.account !== offer.account || controllers.includes(offer.account)) {
              return error(409, "Аккаунты за столом изменились. Отправь предложение заново.");
            }
            controllers[player] = offer.account;
            transfer = {version:match.version,controllers};
          }
          state.seats[player] = offer.from;
          if (key === state.owner || key === state.delegate) state.delegate = offer.from;
          state.lastSubstitution = offer.id;
          touch(state, now);
        }
        state.substitution = null;
      }
    } else if (kind === "voice") {
      member.peer = typeof body.peer === "string" && /^[\w-]{1,80}$/.test(body.peer) ? body.peer : null;
      member.voice = body.joined === true;
      member.mic = body.mic === true;
      member.listening = body.listening === true;
    } else if (kind === "card-preview" && player >= 0 && body.raised !== undefined) {
      const expected = game?.phase === "play" && game.turn === player && `${code}:${game.number}:${player}:${game.hands.map(hand => hand.length).join(".")}`;
      const rankedKey = state.match && typeof body.key === "string" && body.key.startsWith(`${state.match}:`) && Number(body.key.split(":")[2]) === player;
      if (body.key === expected || rankedKey) state.preview = body.raised === true ? body.key : null;
    } else if (["chat", "reaction", "sticker"].includes(kind)) {
      const cooldown = kind === "chat" ? "lastChat" : "lastReaction";
      if (now - (member[cooldown] ?? 0) >= 650) {
        const sticker = kind === "sticker" && typeof body.id === "string" && (uuid.test(body.id) || stickers.has(body.id)) ? body.id : null;
        const text = kind === "chat" ? nameOf(body.text, 240) : kind === "reaction" && Reactions.valid(body.text) ? body.text
          : sticker ? stickers.get(sticker) || "Стикер" : null;
        if (text) {
          member[cooldown] = now;
          state.chat = [...state.chat.slice(-39), {seat:player < 0 ? null : player, time:now, name:member.name, text, reaction:kind !== "chat", sticker}];
        }
      }
    }
    if (kind === "account" || kind === "join") {
      const previousAccount = member.account;
      if (!state.match || player < 0 || previousAccount === account?.id) {
        member.account = account?.id ?? null;
        if (account?.name) member.name = account.name;
        if (account?.avatar) member.avatar = account.avatar;
      }
      if (player >= 0 && state.seatDraw?.rated && previousAccount !== member.account) {
        state.seatDraw = null;
        touch(state, now);
        rejected = "Аккаунт за столом изменился. Начните жеребьёвку заново.";
      }
    }
    const draw = state.seatDraw;
    const startsAfterDraw = draw?.endsAt && draw.endsAt <= now;
    if (startsAfterDraw) {
      ranked = launchGame(state, now, draw.rated, Game.seatOrder(state.seats, draw.high));
      dirty = true;
    }
    const advanced = (kind !== "action" || rejected) && tick(state, now);
    if (!(dirty || advanced) || await write(db, row, state, now, ranked, kind === "leave" ? key : null, transfer)) {
      if (kind === "notify-start") sendPush(code,state.announcement,{key,account:member.account},state);
      else if ((!wasFull && occupancy(state) === 4) || (wasPaused && state.game && !state.game.pause)) {
        sendPush(code,{kind:wasPaused && !state.game.pause ? "resumed" : "full",id:crypto.randomUUID(),at:now},
          {key,account:member.account},state);
      }
      if (advanced || cameOnline || startsAfterDraw || kind !== "sync") changed(transfer ? state.match : undefined);
      return {...view(state, key, now), notice:rejected};
    }
  }
  return error(409, "Стол обновляется. Восстанавливаем подключение…", "room-busy");
}
