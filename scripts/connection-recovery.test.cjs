"use strict";

const assert = require("node:assert/strict");
const {EventEmitter} = require("node:events");
const {createHash} = require("node:crypto");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {DatabaseSync} = require("node:sqlite");
const test = require("node:test");
const vm = require("node:vm");

const source = file => readFileSync(join(__dirname, "..", file), "utf8");
const flush = () => new Promise(resolve => setImmediate(resolve));

function browser(file, exported, extra = {}) {
  const window = new EventTarget(), document = new EventTarget(), navigator = {onLine:true};
  document.hidden = false;
  document.querySelector = () => null;
  let now = 0, nextId = 0;
  const timers = new Map();
  function schedule(fn, delay, repeat = false) {
    const id = ++nextId;
    timers.set(id, {fn, deadline:now + delay, repeat:repeat ? delay : 0});
    return id;
  }
  const context = vm.createContext({window, document, navigator, crypto, performance:{now:() => now},
    setTimeout:schedule, setInterval:(fn, delay) => schedule(fn, delay, true),
    clearTimeout:id => timers.delete(id), clearInterval:id => timers.delete(id), ...extra});
  const api = vm.runInContext(`${source(file)}\n${exported}`, context);
  return {api, window, document, navigator, async advance(ms) {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.deadline <= end).sort((a, b) => a[1].deadline - b[1].deadline)[0];
      if (!due) break;
      const [id, timer] = due;
      now = timer.deadline;
      if (timer.repeat) timer.deadline += timer.repeat;
      else timers.delete(id);
      timer.fn();
      await flush();
    }
    now = end;
  }};
}

test("the accounts client fails over to the reserve, skips duplicate writes, and returns to the primary", async () => {
  const primary = "https://primary.example", reserve = "https://reserve.example";
  const requests = [];
  let currentTime = 0, primaryDown = true, primaryLimited = false;
  const document = {querySelector: selector => ({content:selector.includes("accounts-reserve") ? reserve : primary})};
  const web = browser("accounts.js", "RoomAccounts", {document, Blob, Response, AbortController,
    Date:{now: () => currentTime}, async fetch(url, options) {
      requests.push([url, options.method]);
      if (url.startsWith(primary) && primaryDown) return new Response("Cloudflare Error 1027", {status:429});
      if (url.startsWith(primary) && primaryLimited) return Response.json({error:"Подожди минуту."}, {status:429});
      return Response.json(url.includes("/tables") ? {tables:[]} : {ok:true});
    }});
  assert.deepEqual(await web.api.tables(), []);
  assert.deepEqual(requests.slice(0, 2).map(([url]) => new URL(url).origin), [primary,reserve]);
  await web.api.room("112233", {kind:"sync", token:"same-token"});
  assert.equal(new URL(requests.at(-1)[0]).origin, reserve);

  currentTime += 61_000;
  const before = requests.length;
  await assert.rejects(web.api.room("112233", {kind:"chat", text:"Hi"}), {status:429});
  assert.equal(requests.length - before, 1);
  assert.equal(new URL(requests.at(-1)[0]).origin, primary);
  await web.api.room("112233", {kind:"sync", token:"same-token"});
  assert.equal(new URL(requests.at(-1)[0]).origin, reserve);

  primaryDown = false;
  currentTime += 61_000;
  await web.api.tables();
  assert.equal(new URL(requests.at(-1)[0]).origin, primary);
  primaryLimited = true;
  const limited = requests.length;
  await assert.rejects(web.api.room("112233", {kind:"join", token:"same-token"}), {status:429});
  assert.equal(requests.length - limited, 1);
});

test("room backs off after a join limit, blocks stale actions offline, and resumes the same identity", async () => {
  const messages = [], failures = [], status = [];
  const web = browser("server-room.js", "ServerRoom", {RoomAccounts:{async room(id, message) {
    messages.push(message);
    if (messages.length === 1) throw Object.assign(new Error("Limited"), {status:429});
    return {players:[]};
  }}});
  const link = web.api.connect("112233", {kind:"join", token:"same-token"}, {
    status:(...args) => status.push(args), fail:error => failures.push(error), update() {}
  });
  try {
    await flush();
    assert.deepEqual(failures, []);
    assert.deepEqual(status.at(-1), ["Limited", true]);
    await web.advance(29999);
    assert.equal(messages.length, 1);
    await web.advance(2500);
    assert.equal(messages[1].kind, "join");
    web.navigator.onLine = false;
    web.window.dispatchEvent(new Event("offline"));
    assert.equal(link.send({kind:"action"}), false);
    const before = messages.length;
    await web.advance(5000);
    assert.equal(messages.length, before);
    web.navigator.onLine = true;
    web.window.dispatchEvent(new Event("online"));
    await flush();
    assert.equal(messages.at(-1).kind, "sync");
    assert.equal(messages.at(-1).token, "same-token");
    assert.equal(link.send({kind:"action"}), true);
  } finally {link.stop();}
});

test("voice creates a new signaling peer after the first socket fails", async () => {
  const peers = [];
  const web = browser("network.js", "RoomNetwork");
  web.window.Peer = class extends EventEmitter {
    constructor() {super(); peers.push(this);}
    destroy() {this.destroyed = true; this.emit("close");}
  };
  let ready = 0;
  const audio = web.api.voicePeer({ready:() => {ready++;}, call() {}});
  try {
    await flush();
    peers[0].emit("error", {type:"socket-error"});
    await web.advance(1800);
    assert(peers[0].destroyed);
    assert.equal(peers.length, 2);
    Object.assign(peers[1], {open:true, id:"new-peer"});
    peers[1].emit("open");
    assert.equal(ready, 1);
    assert.equal(audio.id, "new-peer");
  } finally {audio.stop();}
});

test("a transient service 404 retries without discarding the table identity", async () => {
  const seen = [], failures = [], notices = [];
  const web = browser("server-room.js", "ServerRoom", {RoomAccounts:{async room(id, message) {
    seen.push(message);
    if (seen.length === 2) throw Object.assign(new Error("Service failed"), {status:404});
    if (seen.length === 4) throw Object.assign(new Error("Table closed"), {status:404, code:"room-gone"});
    return {players:[]};
  }}});
  const link = web.api.connect("112233", {kind:"join", token:"same-token"}, {
    status:(...args) => notices.push(args), fail:(...args) => failures.push(args), update() {}
  });
  try {
    await flush();
    await web.advance(4900);
    assert.deepEqual(notices, [["Service failed", true]]);
    assert.deepEqual(failures, []);
    await web.advance(1500);
    assert.equal(seen.at(-1).token, "same-token");
    assert.equal(seen.at(-1).kind, "sync");
    await web.advance(4900);
    assert.deepEqual(failures, [["Table closed", true]]);
  } finally {link.stop();}
});

test("ranked rooms use fewer roster requests while match requests run separately", async () => {
  let requests = 0;
  const web = browser("server-room.js", "ServerRoom", {RoomAccounts:{async room() {
    requests++;
    return {players:["A", "B", "C", "D"], rankedId:"match", revision:1};
  }}});
  const link = web.api.connect("112233", {kind:"join", token:"same-token"}, {status(){}, fail(){}, update(){}});
  try {
    await flush();
    await web.advance(60000);
    assert(requests >= 9 && requests <= 10, `Expected at most 10 requests, got ${requests}`);
  } finally {link.stop();}
});

function roomDatabase() {
  const db = new DatabaseSync(":memory:");
  db.exec(source("accounts/schema.sql"));
  return {close:() => db.close(), db, async batch(statements) {
    db.exec("BEGIN");
    try {
      const results = statements.map(statement => statement.run());
      db.exec("COMMIT");
      return results;
    } catch (error) {db.exec("ROLLBACK"); throw error;}
  }, prepare(sql) {
    return {bind(...args) {
      const query = db.prepare(sql);
      return {first:() => query.get(...args), run:() => ({meta:query.run(...args)})};
    }};
  }};
}

async function finishRoomSeatDraw(db, code, call, snapshot) {
  let current = snapshot;
  for (let step = 0; current.seatDraw.waiting.length; step++) {
    assert.ok(step < 64);
    const {id, round, waiting} = current.seatDraw;
    current = await call("draw-seat", current.players[waiting[0]], {id, round});
  }
  assert.equal(current.seatDraw.high.length, 2);
  const higher = current.seatDraw.high.map(i => current.players[i]);
  db.db.prepare("UPDATE server_rooms SET state=json_set(state,'$.seatDraw.endsAt',1) WHERE room=?").run(code);
  const started = await call("sync", current.players[current.hostSeat]);
  assert.equal(started.seatDraw, null);
  const [first, second] = higher.map(name => started.players.indexOf(name));
  assert.equal((first + 2) % 4, second);
  return started;
}

for (const rated of [false, true]) {
  test(`random ${rated ? "ranked" : "bot"} rooms reseat each match once and keep player settings with their owners`, async t => {
    const {serveRoom} = await import("../accounts/rooms.mjs");
    const db = roomDatabase(), code = "334477";
    t.after(() => db.close());
    const keys = rated ? ["A","B","C","D"] : ["A","B","C"];
    const avatars = ["cat","owl","frog","bear"], scores = [2,4,7,11];
    const go = (kind, key = "A", fields = {}, account = null) =>
      serveRoom(db, code, {kind,...fields}, key, account);
    const match = id => db.db.prepare("SELECT * FROM ranked_matches WHERE id=?").get(id);
    const finish = started => {
      if (rated) db.db.prepare("UPDATE ranked_matches SET winner=0 WHERE id=?").run(started.rankedId);
      else db.db.prepare("UPDATE server_rooms SET state=json_set(state,'$.game.phase','over') WHERE room=?").run(code);
    };
    for (const [i,key] of keys.entries()) {
      const id = "account-" + key;
      db.db.prepare("INSERT INTO accounts(id,login,login_key,salt,password_hash,avatar) VALUES (?,?,?,'','',?)")
        .run(id,key,key,avatars[i]);
      await go(i ? "join" : "create",key,{name:key},{id});
    }
    await go("join","spectator",{watch:true});
    await go("voice","B",{peer:"peer-b",joined:true,mic:true,listening:true});
    const lobby = await go("custom","A",{rated,scores});
    const [drawing, duplicate] = await Promise.all([go("start"),go("start")]);
    assert.equal(drawing.seatDraw.id, duplicate.seatDraw.id);
    assert.deepEqual(drawing.players, lobby.players);
    assert.equal("stock" in drawing.seatDraw, false);
    const started = await finishRoomSeatDraw(db, code, go, drawing);
    assert.notDeepEqual(started.players, lobby.players);
    assert.equal(started.players[started.hostSeat], "A");
    assert.equal(started.seat, started.hostSeat);
    assert.deepEqual(started.voice.map(member => member.seat), [started.players.indexOf("B")]);
    assert.equal((await go("sync","spectator")).seat, null);
    for (const [i,key] of keys.entries()) {
      const view = await go("sync",key);
      assert.equal(view.players[view.seat],key);
      assert.equal(view.avatars[view.seat],avatars[i]);
      assert.equal(view.playerIds[view.seat],"account-" + key);
      assert.equal(view.startScores[view.seat],scores[i]);
    }
    if (rated) {
      const first = match(started.rankedId);
      assert.deepEqual(JSON.parse(first.roster), started.players.map(name => "account-" + name));
      assert.deepEqual(JSON.parse(first.names), started.players);
      assert.deepEqual(JSON.parse(first.game).scores, started.startScores);
      assert.equal(first.host_seat, started.hostSeat);
      assert.equal(db.db.prepare("SELECT count(*) AS n FROM ranked_matches").get().n, 1);
    } else {
      assert.deepEqual(started.state.scores, started.startScores);
      db.db.prepare("UPDATE server_rooms SET state=json_set(state,'$.game.phase','result') WHERE room=?").run(code);
      const nextDeal = await go("advance");
      assert.equal(nextDeal.state.phase, "trump");
      assert.deepEqual(nextDeal.players, started.players);
    }
    finish(started);
    const nextLobby = await go("advance");
    assert.equal(nextLobby.seating, "random");
    assert.deepEqual(nextLobby.players, started.players);
    const next = await finishRoomSeatDraw(db, code, go, await go("start"));
    assert.notDeepEqual(next.players, started.players);
    if (rated) assert.notEqual(next.rankedId, started.rankedId);

    finish(next);
    await go("advance");
    await go("settings","A",{seating:"choose"});
    const manual = await go("start");
    assert.deepEqual(manual.players, next.players);
    finish(manual);
    assert.equal((await go("advance")).seating, "choose");
    assert.deepEqual((await go("start")).players, manual.players);
  });
}

test("the room ignores a delayed sleep after the same player returns", async () => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const database = roomDatabase();
  const oldMarker = crypto.randomUUID(), newMarker = crypto.randomUUID();
  const call = (kind, key, presence, extra = {}) => serveRoom(database, "112233", {kind, presence, ...extra}, key, null);
  try {
    await call("create", "owner", oldMarker);
    await call("join", "watcher", crypto.randomUUID(), {watch:true});
    await call("sleep", "owner", oldMarker);
    await call("sync", "owner", oldMarker);
    assert.equal((await call("sync", "watcher")).online[0], false);
    assert.equal((await call("sync", "owner", newMarker)).online[0], true);
    await call("sleep", "owner", oldMarker);
    assert.equal((await call("sync", "watcher")).online[0], true);
  } finally {database.close();}
});

test("another player can join while the host is away and bots never play the host's turn", async t => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const database = roomDatabase();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const host = crypto.randomUUID(), guest = crypto.randomUUID();
  const call = (kind, key, presence, extra = {}) => serveRoom(database, "334455", {kind, presence, ...extra}, key, null);
  try {
    await call("create", "owner", host, {name:"Host", startWithBots:true});
    await call("sleep", "owner", host);
    now += 41000;
    let view = await call("join", "guest", guest);
    assert.equal(view.manages, true);
    assert.equal(view.online[view.hostSeat], false);
    assert.equal(view.players[view.hostSeat], "Host");
    assert.notEqual(view.seat, view.hostSeat);
    assert.deepEqual(view.bots, [0,1,2,3].filter(i => i !== view.seat && i !== view.hostSeat));

    const audience = await call("join", "spectator", crypto.randomUUID(), {watch:true});
    assert.equal(audience.seat, null);
    assert.equal(audience.state.phase, "roll");
    for (let remaining = 3; remaining > 0 && view.state.turn !== view.hostSeat; remaining--) {
      now += 1500;
      view = view.state.turn === view.seat
        ? await call("action", "guest", guest, {revision:view.revision, action:{type:"roll"}})
        : await call("sync", "guest", guest);
    }
    assert.equal(view.state.turn, view.hostSeat);
    now += 120000;
    const waiting = await call("sync", "guest", guest);
    assert.equal(waiting.revision, view.revision);
    assert.equal(waiting.state.dice.rolls[view.hostSeat], null);

    const returned = crypto.randomUUID();
    view = await call("sync", "owner", returned);
    assert.equal(view.seat, view.hostSeat);
    assert.equal(view.online[view.hostSeat], true);
    const rolled = await call("action", "owner", returned, {revision:view.revision, action:{type:"roll"}});
    assert.equal(rolled.state.dice.rolls[view.hostSeat].length, 2);
  } finally {database.close();}
});

test("a new arrival chooses an exact lobby seat without displacing an away player", async () => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const database = roomDatabase();
  const call = (kind, key, extra = {}) => serveRoom(database, "443322", {kind, ...extra}, key, null);
  try {
    await call("create", "owner");
    await call("settings", "owner", {bots:false});
    assert.equal((await call("join", "guest", {watch:true})).seat, null);
    assert.equal((await call("choose-seat", "guest", {seat:3, sit:true})).seat, 3);
    await call("sleep", "guest");
    await call("join", "viewer", {watch:true});
    const taken = await call("choose-seat", "viewer", {seat:3, sit:true});
    assert.equal(taken.seat, null);
    assert.match(taken.notice, /недоступно/);
    assert.deepEqual(taken.free, [1,2]);
    assert.equal((await call("join", "guest", {watch:true})).seat, 3);
    assert.equal((await call("choose-seat", "guest", {seat:2, sit:true})).seat, 3);
    assert.equal((await call("take-seat", "viewer")).seat, 1);
  } finally {database.close();}
});

test("simultaneous claims on a bot give only the winner that bot's hand", async () => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const Game = require("../game.js");
  const database = roomDatabase();
  const room = "443323";
  const call = (kind, key, extra = {}) => serveRoom(database, room, {kind, ...extra}, key, null);
  try {
    const opened = await call("create", "owner", {startWithBots:true});
    const [target, alternative] = opened.bots;
    const state = JSON.parse(database.db.prepare("SELECT state FROM server_rooms WHERE room=?").get(room).state);
    state.game = Game.deal(null,3);
    state.due = Date.now() + 60000;
    database.db.prepare("UPDATE server_rooms SET state=? WHERE room=?").run(JSON.stringify(state), room);
    for (const key of ["first", "second"]) {
      const viewer = await call("join", key, {watch:true});
      assert.deepEqual(viewer.state.hand, []);
    }
    const views = await Promise.all(["first", "second"].map(key => call("choose-seat", key, {seat:target, sit:true})));
    const won = views.find(view => view.seat === target), lost = views.find(view => view.seat === null);
    assert.deepEqual(won.state.hand, Game.view(state.game,target).hand);
    assert.deepEqual(won.bots, opened.bots.filter(seat => seat !== target));
    assert.deepEqual(lost.state.hand, []);
    assert.match(lost.notice, /недоступно/);
    assert.equal((await call("choose-seat", views[0] === lost ? "first" : "second", {seat:alternative, sit:true})).seat, alternative);
  } finally {database.close();}
});

test("seated players can restore the same hand and turn from a checkpoint after everyone lost the table", async t => {
  const {serveRoom, roomTtl, checkpointTtl} = await import("../accounts/rooms.mjs");
  const Game = require("../game.js");
  const database = roomDatabase();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const call = (kind, key, extra = {}) => serveRoom(database, "445566", {kind, ...extra}, key, null);
  try {
    await call("create", "owner", {name:"Host"});
    await call("join", "guest", {name:"Guest"});
    const game = Game.deal(null, 0);
    game.scores = [19, 22, -3, 2];
    assert(Game.act(game, game.turn, {type:"trump", value:"h"}));
    for (let i = 0; i < 4; i++) assert(Game.act(game, game.turn, {type:"bid", value:3}));
    const row = database.db.prepare("SELECT state FROM server_rooms WHERE room = ?").get("445566");
    const state = {...JSON.parse(row.state), game, bots:false, revision:30};
    database.db.prepare("UPDATE server_rooms SET phase='playing', state=? WHERE room=?")
      .run(JSON.stringify(state), "445566");
    const player = await call("sync", "guest");
    const card = Game.legal(player.state.hand, player.state.trick)[0];
    const committed = await call("action", "guest", {revision:player.revision, action:{type:"play", value:card}});
    assert.equal(committed.state.trick[0].card, card);
    now += roomTtl + 1000;
    await serveRoom(database, "445567", {kind:"create"}, "different-owner", null);
    assert.equal(database.db.prepare("SELECT room FROM server_rooms WHERE room=?").get("445566"), undefined);
    assert.equal((await call("join", "stranger")).status, 404);
    assert.equal((await call("create", "stranger")).status, 409);

    const [restored, owner] = await Promise.all([call("join", "guest"), call("sync", "owner")]);
    assert.equal(restored.seat, player.seat);
    assert.equal(restored.revision, committed.revision);
    assert.deepEqual(restored.state, committed.state);
    assert.equal(Object.hasOwn(restored.state, "hands"), false);
    assert.equal(owner.seat, 0);
    const watcher = await call("join", "observer", {watch:true});
    assert.deepEqual(watcher.state.hand, []);
    assert.equal((await call("close", "owner")).closed, true);
    assert.equal((await call("sync", "guest")).status, 404);

    await call("create", "owner", {startWithBots:true});
    now += checkpointTtl + 1;
    assert.equal((await call("sync", "owner")).status, 404);
  } finally {database.close();}
});

test("a spectator cannot advance the game after every seated player disconnects", async t => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const database = roomDatabase();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const presence = crypto.randomUUID();
  const call = (kind, key, extra = {}) => serveRoom(database, "445599", {kind, presence, ...extra}, key, null);
  try {
    const playing = await call("create", "owner", {startWithBots:true});
    await call("sleep", "owner");
    now += 5000;
    const watched = await call("join", "viewer", {watch:true});
    assert.equal(watched.online[playing.hostSeat], false);
    assert.equal(watched.revision, playing.revision);
    assert.deepEqual(watched.state.dice, playing.state.dice);
  } finally {database.close();}
});

test("spectators can send validated emojis and stickers without an occupied seat", async t => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const database = roomDatabase();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const send = (key, kind, body = {}) => serveRoom(database, "544332", {kind, ...body}, key, null);
  try {
    await send("host", "create", {name:"Хозяин"});
    const spectator = await send("viewer", "join", {watch:true, name:"Зритель А"});
    assert.equal(spectator.seat, null);
    assert.equal((await send("unknown", "reaction", {text:"🤣"})).status, 403);
    assert.deepEqual((await send("viewer", "reaction", {text:"invalid"})).chat, []);

    const sent = await send("viewer", "reaction", {text:"🤣"});
    assert.equal(sent.seat, null);
    assert.deepEqual(sent.chat.map(({seat, name, text, reaction}) => ({seat, name, text, reaction})),
      [{seat:null, name:"Зритель А", text:"🤣", reaction:true}]);
    const throttled = await send("viewer", "sticker", {id:"nice"});
    assert.equal(throttled.chat.length, 1);

    now += 700;
    await send("viewer", "sticker", {id:"nice"});
    now += 700;
    const personal = crypto.randomUUID();
    await send("viewer", "sticker", {id:personal});
    const host = await send("host", "sync");
    assert.deepEqual(host.chat.slice(1).map(({seat, sticker}) => ({seat, sticker})),
      [{seat:null, sticker:"nice"}, {seat:null, sticker:personal}]);
    assert.deepEqual(host.players, ["Хозяин", null, null, null]);
  } finally {database.close();}
});

test("custom scores survive the dice and a full table can play without accounts when rating is off", async () => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const Game = require("../game.js");
  const database = roomDatabase();
  const call = (kind, name, body = {}) => serveRoom(database, "445511", {kind, name, ...body}, name, null);
  try {
    const created = await call("create", "owner");
    assert.equal(created.rated, true);
    for (const player of ["guest-1", "guest-2", "guest-3"]) await call("join", player);
    assert.equal((await call("start", "owner")).status, 409);
    const scores = [38, -2, 4, 12];
    assert.equal((await call("custom", "guest-1", {rated:false, scores})).status, 403);
    assert.equal((await call("custom", "owner", {rated:false, scores:[41, 0, 0, 0]})).status, 400);
    assert.equal((await call("custom", "owner", {rated:false, scores})).rated, false);
    assert.deepEqual((await call("sync", "guest-1")).startScores, scores);
    const started = await finishRoomSeatDraw(database, "445511", call, await call("start", "owner"));
    assert.equal(started.rankedId, null);
    const expected = new Map(["owner", "guest-1", "guest-2", "guest-3"].map((name, i) => [name, scores[i]]));
    assert.deepEqual(started.state.scores, started.players.map(name => expected.get(name)));
    const game = {...started.state, phase:"roll-result",
      dice:{order:[0,1,2,3], rolls:[[1,1],[2,2],[6,6],[3,3]]}};
    Game.finishDice(game);
    assert.equal(game.phase, "trump");
    assert.equal(game.turn, 2);
    assert.equal(game.dealer, 1);
    assert.deepEqual(game.scores, started.state.scores);
    assert.equal((await call("custom", "owner", {rated:true, scores})).status, 403);
  } finally {database.close();}
});

test("four verified seats keep rating enabled when seated players are away at the start", async () => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const database = roomDatabase();
  const room = "445512", players = ["first", "second", "third", "fourth"];
  const call = (kind, id, body = {}) => serveRoom(database, room, {kind, name:id, ...body}, id, {id});
  try {
    for (const id of players) database.db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,?,?)")
      .run(id, id, id, "", "");
    await call("create", players[0]);
    for (const id of players.slice(1)) await call("join", id);
    await call("sleep", players[0]);
    await call("sleep", players[3]);
    const lobby = await call("sync", players[1]);
    assert.deepEqual(lobby.online, [false,true,true,false]);
    assert.deepEqual(lobby.accountSeats, [true,true,true,true]);
    const drawing = await call("start", players[1]);
    assert.deepEqual(drawing.seatDraw.waiting,[0,1,2,3]);
    const started = await finishRoomSeatDraw(database, room, call, drawing);
    assert.equal(typeof started.rankedId, "string");
    assert.equal(started.state, null);
    assert.deepEqual(started.bots, []);
    const {roster} = database.db.prepare("SELECT roster FROM ranked_matches WHERE id=?").get(started.rankedId);
    assert.deepEqual(JSON.parse(roster).sort(), players.slice().sort());
  } finally {database.close();}
});

test("a seated account can rejoin after leaving and an explicit spectator stays outside the ranked seats", async t => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const room = "987654", database = roomDatabase();
  t.after(() => database.close());
  const verified = ["First","Second","Third","Fourth"];
  const add = database.db.prepare("INSERT INTO accounts(id,login,login_key,salt,password_hash) VALUES (?,?,?,'','')");
  const send = (kind, token, id, fields = {}) => serveRoom(database, room, {kind,name:id,...fields}, token, {id});
  for (const [i,id] of verified.entries()) {
    add.run(id,id,id.toLowerCase());
    await send(i ? "join" : "create", id, id);
  }
  await send("settings","First","First",{seating:"choose"});
  const started = await send("start","First","First");
  assert.ok(started.rankedId);
  const left = await send("leave","Second","Second");
  assert.equal(left.online[1],false);
  const watch = await send("join","explicit-viewer","Second",{watch:true,reclaim:false});
  assert.equal(watch.seat,null);
  assert.equal(watch.online[1],false);
  const rejoined = await send("join","new-token","Second",{watch:true,reclaim:true});
  assert.equal(rejoined.seat,1);
  assert.equal(rejoined.online[1],true);
  assert.equal(rejoined.playerIds[1],"Second");
  assert.equal((await send("sync","explicit-viewer","Second")).seat,null);
});

test("a confirmed ranked substitution grants the hand and moves to the spectator, and credits the original roster", async t => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const {default:worker} = await import("../accounts/worker.mjs");
  const room = "987655", database = roomDatabase();
  t.after(() => database.close());
  const players = ["First","Second","Third","Fourth","Viewer"];
  const tokens = players.map((_,i) => String(i+1).repeat(64));
  const add = database.db.prepare("INSERT INTO accounts(id,login,login_key,salt,password_hash) VALUES (?,?,?,'','')");
  const authorize = database.db.prepare("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES (?,?,?)");
  const send = (kind, player, fields = {}) => serveRoom(database, room, {kind,name:player,...fields}, player, {id:player});
  for (const [i,id] of players.entries()) {
    add.run(id,id,id.toLowerCase());
    authorize.run(createHash("sha256").update(tokens[i]).digest("hex"),id,Date.now()+60000);
    await send(i ? "join" : "create",id,{watch:i === 4});
  }
  await send("settings","First",{seating:"choose"});
  const started = await send("start","First");
  const id = started.rankedId;
  const game = require("../game.js").deal(null,0);
  const choose = database.db.prepare("UPDATE ranked_matches SET game=? WHERE id=?");
  choose.run(JSON.stringify(game),id);
  const origin = "https://game.test", env = {GAME_ORIGIN:origin, DB:database};
  function match(i, body) {
    return worker.fetch(new Request(origin+"/matches/"+id,{method:body ? "POST" : "GET",
      headers:{Origin:origin,Authorization:"Bearer "+tokens[i],"Content-Type":"application/json"},
      body:body ? JSON.stringify(body) : undefined}),env,{});
  }
  const offered = await send("substitute-offer","Viewer",{seat:1});
  assert.equal(offered.substitution.incoming,false);
  assert.equal((await (await match(4)).json()).state.hand.length,0);
  assert.equal((await send("substitute-answer","Third",{id:offered.substitution.id,accept:true})).status,409);
  const owner = await send("sync","Second");
  assert.equal(owner.substitution.from,"Viewer");
  const accepted = await send("substitute-answer","Second",{id:owner.substitution.id,accept:true});
  assert.equal(accepted.seat,null);
  assert.equal(accepted.players[1],"Viewer");
  assert.equal((await send("join","Second",{watch:true,reclaim:true})).seat,null);
  const replacement = await (await match(4)).json();
  assert.equal(replacement.seat,1);
  assert.deepEqual(replacement.state.hand,game.hands[1]);
  assert.equal((await (await match(1)).json()).state.hand.length,0);
  assert.equal((await match(1,{type:"trump",value:"s",version:replacement.version})).status,403);
  assert.equal((await (await match(4,{type:"trump",value:"s",version:replacement.version})).json()).state.trump,"s");
  database.db.prepare("UPDATE ranked_matches SET winner=1,game=json_set(game,'$.phase','over') WHERE id=?").run(id);
  const balances = database.db.prepare("SELECT id,rating FROM accounts").all();
  assert.equal(balances.find(row => row.id === "Second").rating,1025);
  assert.equal(balances.find(row => row.id === "Viewer").rating,1000);
});

test("a guest can replace a consenting player in an unrated game without resetting its hand", async t => {
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const database = roomDatabase(), room = "987656";
  t.after(() => database.close());
  const call = (kind, key, fields = {}) => serveRoom(database, room, {kind,name:key,...fields}, key, null);
  await call("create","Host");
  await call("join","Player");
  await call("join","Viewer",{watch:true});
  const Game = require("../game.js");
  const game = Game.deal(null,0);
  database.db.prepare("UPDATE server_rooms SET state=json_set(state,'$.game',json(?)),phase='playing' WHERE room=?")
    .run(JSON.stringify(game),room);
  const offer = await call("substitute-offer","Viewer",{seat:1});
  assert.ok(offer.substitution.id);
  const declined = await call("substitute-answer","Player",{id:offer.substitution.id,accept:false});
  assert.equal(declined.seat,1);
  const requested = await call("substitute-offer","Viewer",{seat:1});
  assert.equal((await call("substitute-answer","Player",{id:requested.substitution.id,accept:true})).seat,null);
  const substitute = await call("sync","Viewer");
  assert.equal(substitute.seat,1);
  assert.deepEqual(substitute.state.hand,game.hands[1]);
  assert.equal(substitute.state.number,game.number);
  assert.equal(substitute.rankedId,null);
});

test("a reported result credits the four accounts once without inventing played rounds", () => {
  const database = roomDatabase();
  const {db} = database;
  try {
    for (const id of ["a", "b", "c", "d"]) db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,?,?)")
      .run(id, id, id, "", "");
    const report = db.prepare(`INSERT INTO rating_corrections (id,played_on,winner_a,winner_b,loser_a,loser_b)
      VALUES (?, '2026-12-03', ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
    assert.throws(() => report.run("bad", "a", "b", "a", "c"), /CHECK constraint/);
    assert.equal(report.run("missing-match", "a", "b", "c", "d").changes, 1);
    assert.equal(report.run("missing-match", "a", "b", "c", "d").changes, 0);
    assert.deepEqual(db.prepare("SELECT rating,wins,losses FROM accounts ORDER BY id").all().map(Object.values),
      [[1025,1,0],[1025,1,0],[975,0,1],[975,0,1]]);
    assert.equal(db.prepare("SELECT count(*) AS rounds FROM player_match_stats").get().rounds, 0);
  } finally {database.close();}
});

test("a game socket only reads its own match and keeps other hands private", async () => {
  const {GameStream} = await import("../accounts/worker.mjs");
  const Game = require("../game.js");
  const database = roomDatabase();
  const replies = [], messages = [];
  const socket = {deserializeAttachment:() => ({scope:"/rooms/112233"}), send:raw => replies.push(JSON.parse(raw))};
  const peer = {send:raw => messages.push(JSON.parse(raw))};
  const transport = new GameStream({getWebSockets:() => [socket, peer]}, {DB:database});
  const roster = ["first", "second", "third", "fourth"], token = "ab".repeat(32);
  const game = Game.deal(null, 0);
  const createMatch = (id, room) => database.db.prepare(
    "INSERT INTO ranked_matches (id,room,host_seat,roster,names,game) VALUES (?,?,?,?,?,?)"
  ).run(id, room, 0, JSON.stringify(roster), JSON.stringify(roster), JSON.stringify(game));
  const id = crypto.randomUUID(), otherId = crypto.randomUUID(), path = "/matches/" + id;
  const call = async (path, body, token) => {
    await transport.webSocketMessage(socket, JSON.stringify({id:replies.length + 1, path, body, token}));
    return replies.at(-1);
  };
  try {
    database.db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,?,?)").run("second","second","second","","");
    database.db.prepare("INSERT INTO sessions (token_hash,account_id,expires_at) VALUES (?,?,?)")
      .run(createHash("sha256").update(token).digest("hex"), "second", Date.now() + 60000);
    createMatch(id, "112233");
    createMatch(otherId, "112244");
    assert.equal((await call("/matches/" + otherId)).status, 404);
    const spectator = await call(path);
    assert.deepEqual(spectator.payload.state.hand, []);
    assert.equal(Object.hasOwn(spectator.payload.state, "hands"), false);
    const chosen = await call(path, {version:0, type:"trump", value:"h"}, token);
    assert.equal(chosen.status, 200);
    assert.equal(chosen.payload.state.trump, "h");
    assert.deepEqual(chosen.payload.state.hand, game.hands[1]);
    assert.deepEqual(messages, [{changed:path}]);
  } finally {database.close();}
});

test("ranked recovery keeps the result and does not award the rating twice", async () => {
  const {default:worker} = await import("../accounts/worker.mjs");
  const Game = require("../game.js");
  const database = roomDatabase();
  const {db} = database, id = crypto.randomUUID(), origin = "https://etologin.github.io";
  const roster = ["first", "second", "third", "fourth"], token = "ab".repeat(32);
  const game = Game.deal(null, 0);
  const open = auth => worker.fetch(new Request(origin + "/matches/" + id, {
    headers:{Origin:origin, ...(auth ? {Authorization:"Bearer " + token} : {})}
  }), {DB:database, GAME_ORIGIN:origin});
  const remove = () => db.prepare("DELETE FROM ranked_matches WHERE id = ?").run(id);
  try {
    for (const account of roster) {
      db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,?,?)")
        .run(account, account, account, "", "");
    }
    db.prepare("INSERT INTO sessions (token_hash,account_id,expires_at) VALUES (?,?,?)")
      .run(createHash("sha256").update(token).digest("hex"), roster[0], Date.now() + 60_000);
    db.prepare("INSERT INTO ranked_matches (id,room,host_seat,roster,names,game,version) VALUES (?,?,?,?,?,?,?)")
      .run(id, "112233", 0, JSON.stringify(roster), JSON.stringify(roster), JSON.stringify(game), 3);
    remove();
    assert.equal((await open(false)).status, 404);
    const restored = await (await open(true)).json();
    assert.equal(restored.seat, 0);
    assert.equal(restored.version, 4);
    assert.deepEqual(restored.state, Game.view(game, 0));

    game.phase = "over";
    game.winningTeam = 0;
    db.prepare("UPDATE ranked_matches SET game=?, winner=0, version=version+1 WHERE id=?")
      .run(JSON.stringify(game), id);
    const balances = () => roster.map(id => db.prepare("SELECT rating,wins,losses FROM accounts WHERE id=?").get(id));
    const before = balances();
    assert.deepEqual(before.map(Object.values), [[1025,1,0],[975,0,1],[1025,1,0],[975,0,1]]);
    remove();
    const result = await (await open(true)).json();
    assert.equal(result.state.winningTeam, 0);
    assert.deepEqual(balances(), before);
    const spectator = await (await open(false)).json();
    assert.deepEqual(spectator.state.hand, []);
  } finally {database.close();}
});

test("player statistics backfill older deals, follow the dealer across redeals, and survive a restore", () => {
  const db = new DatabaseSync(":memory:");
  const migration = source("accounts/migrations/0004_player_statistics.sql");
  const schema = source("accounts/schema.sql");
  const migrationStart = schema.indexOf("CREATE TABLE IF NOT EXISTS player_match_stats");
  const roster = ["first","second","third","fourth"];
  const history = [
    {number:1,bids:[2,4,3,4],tricks:[5,1,4,3]},
    {number:3,bids:[3,2,4,3],tricks:[4,2,4,3]}
  ];
  const game = {number:4,dealer:2,history};
  try {
    db.exec(schema.slice(0, migrationStart));
    const addUser = db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,?,?)");
    roster.forEach(name => addUser.run(name,name,name,"",""));
    const addMatch = db.prepare("INSERT INTO ranked_matches (id,room,host_seat,roster,names,game) VALUES (?,?,?,?,?,?)");
    const insert = () => addMatch.run("test-match","112233",0,JSON.stringify(roster),JSON.stringify(roster),JSON.stringify(game));
    insert();
    db.exec(migration);
    const stats = account => db.prepare("SELECT * FROM player_match_stats WHERE match_id=? AND account_id=?").get("test-match",account);
    assert.equal(stats("first").rounds, 2);
    assert.equal(stats("first").bid_total, 5);
    assert.equal(stats("first").trick_total, 9);
    assert.equal(stats("first").own_bid_total, 2);
    assert.equal(stats("first").other_bid_total, 3);
    assert.equal(stats("third").own_bid_total, 4);
    assert.equal(stats("fourth").own_rounds, 0);
    db.exec("DELETE FROM ranked_matches WHERE id='test-match'");
    insert();
    assert.equal(stats("first").rounds, 2);
    history.push({number:4,bids:[3,3,3,2],tricks:[2,3,3,5]});
    db.prepare("UPDATE ranked_matches SET game=? WHERE id='test-match'").run(JSON.stringify(game));
    assert.equal(stats("fourth").rounds, 3);
    assert.equal(stats("fourth").own_bid_total, 2);
    assert.equal(stats("fourth").met_bid, 2);
  } finally {db.close();}
});

test("statistics use minimum samples, a player's own trump comparison, and a unique top bidder", async () => {
  const {playerStatistics} = await import("../accounts/statistics.mjs");
  const stats = (login, bid_total, trick_total, rounds = 10, trump = [3,9,7,bid_total-9]) => ({
    login, name:login, bid_total, trick_total, rounds, met_bid:rounds,
    own_rounds:trump[0], own_bid_total:trump[1], other_rounds:trump[2], other_bid_total:trump[3]
  });
  const rows = [
    stats("Дауки",25,39),
    stats("Муза",32,32,10,[3,8,7,24]),
    stats("Стэф",46,33),
    stats("Мало игр",15,30,2,[0,0,2,15])
  ];
  const read = () => playerStatistics({prepare:() => ({all:() => ({results:rows})})});
  const {players} = await read();
  assert.equal(players[0].bid,2.5);
  assert.equal(players[0].tricks,3.9);
  assert.deepEqual(players.map(player => player.titles),[["rat"],["sniper"],["sniper","curry"],[]]);
  rows.push(stats("Ничья",92,65,20,[5,20,15,72]));
  assert.equal((await read()).players.some(player => player.titles.includes("curry")),false);
});

test("percentage titles use exact rates starting with the tenth finished ranked game", async () => {
  const {playerStatistics} = await import("../accounts/statistics.mjs");
  const data = (login, cuts, cut_chances, games, wins, met_bid) => ({login, cuts, cut_chances, games, wins,
    title_cut_games:games, title_cuts:cuts, title_cut_chances:cut_chances, losses:games-wins, rounds:30, met_bid});
  const results = [data("leader", 20, 50, 10, 6, 20), data("more cuts", 22, 70, 12, 5, 22),
    data("nine wins", 8, 8, 9, 9, 30), data("nine losses", 0, 8, 9, 0, 0)];
  const read = () => playerStatistics({prepare:() => ({all:() => ({results})})});
  const {players, rules} = await read();
  assert.equal(rules.percentGames,10);
  assert.equal(players[0].cutRate, .4);
  assert.deepEqual(players.map(player => player.titles), [["cuts","champion"],["loser","jeweler"],[],[]]);
  results[0].title_cut_games = 9;
  assert.deepEqual((await read()).players.filter(p => p.titles.includes("cuts")).map(p => p.login), ["more cuts"]);
  results[1].title_cut_chances = 0;
  assert.equal((await read()).players.some(p => p.titles.includes("cuts")), false);
  results[1].title_cut_chances = 70;
  results[0].title_cut_games = 10;
  results.push(data("tie", 8, 20, 10, 5, 19));
  assert.equal((await read()).players.some(player => player.titles.includes("cuts")), false);
  results[2] = data("ten wins", 8, 8, 10, 10, 30);
  results[3] = data("ten losses", 0, 8, 10, 0, 0);
  assert.deepEqual((await read()).players.map(player => player.titles), [[],[],["cuts","champion","jeweler"],["loser"],[]]);
});

test("cut title progress and percentage use only fully tracked, settled ranked games", async t => {
  const {playerStatistics} = await import("../accounts/statistics.mjs");
  const database = roomDatabase(), {db} = database;
  t.after(() => database.close());
  const roster = ["a","b","c","d"];
  const account = db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,'','')");
  for (const id of roster) account.run(id,id,id);
  const insert = db.prepare("INSERT INTO ranked_matches (id,room,host_seat,roster,names,game) VALUES (?,?,0,?,?,?)");
  const finish = db.prepare("UPDATE ranked_matches SET winner=0 WHERE id=?");
  function match(id, history, {room = "112233", finished = true} = {}) {
    const game = {dealer:0, number:history.at(-1).number, history, phase:finished ? "over" : "result"};
    insert.run(id,room,JSON.stringify(roster),JSON.stringify(roster),JSON.stringify(game));
    if (finished) finish.run(id);
  }
  const hand = (number, cuts, cutChances) => ({number,bids:[3,3,3,3],tricks:[4,4,3,2],cuts,cutChances});
  const shared = [hand(1,[1,1,0,0],[1,2,1,1])];
  const excluded = hand(1,[12,0,0,0],[12,12,1,1]);
  for (let i = 1; i <= 9; i++) match("game-" + i, shared);
  match("in-progress",[excluded],{finished:false});
  match("tournament",[excluded],{room:crypto.randomUUID()});
  match("partial",[excluded,hand(3)]);
  // Two rows exist for a two-hand game, but the second recorded number does not match the played hand.
  db.prepare("INSERT INTO ranked_round_cuts (match_id,round_number,cuts,chances) VALUES ('partial',2,?,?)")
    .run(JSON.stringify(excluded.cuts),JSON.stringify(excluded.cutChances));
  db.exec(`INSERT INTO rating_corrections (id,played_on,winner_a,winner_b,loser_a,loser_b)
    VALUES ('missing-history','2026-12-10','a','c','b','d')`);

  const read = async () => {
    const stats = await playerStatistics({prepare:sql => ({all:() => ({results:db.prepare(sql).all()})})});
    return Object.fromEntries(stats.players.map(player => [player.login, player]));
  };
  let players = await read();
  assert.equal(players.a.games,11);
  assert.equal(players.a.titleCutGames,9);
  assert.equal(players.a.titleCutRate,1);
  assert.deepEqual(Object.values(players).filter(p => p.titles.includes("cuts")),[]);

  // Game ten has two played hands. Deal number two was passed and redealt without any cards being played.
  const tenth = [hand(1,[0,4,0,0],[10,8,1,1]), hand(3,[0,6,0,0],[10,10,1,1])];
  match("game-10",tenth);
  async function checkWinner() {
    players = await read();
    assert.deepEqual([players.a.titleCutGames,players.a.titleCuts,players.a.titleCutChances,players.a.titleCutRate],
      [10,9,29,9/29]);
    assert.deepEqual([players.b.titleCutGames,players.b.titleCuts,players.b.titleCutChances,players.b.titleCutRate],
      [10,19,36,19/36]);
    assert.ok(players.a.cutRate > players.b.cutRate);
    assert.deepEqual(Object.keys(players).filter(id => players[id].titles.includes("cuts")),["b"]);
  }
  await checkWinner();
  db.exec("DELETE FROM ranked_matches WHERE id='game-10'");
  await checkWinner(); // Final checkpoint.
  match("game-10",tenth);
  await checkWinner(); // Restoring and settling again cannot count twice.
  db.exec("DELETE FROM ranked_matches WHERE id='game-10'; DELETE FROM ranked_match_checkpoints WHERE id='game-10'");
  await checkWinner(); // Settled roster, per-player played-round totals and recorded cuts survive expiry.
  db.exec("DELETE FROM player_match_stats WHERE match_id='game-10'");
  players = await read();
  assert.equal(players.a.titleCutGames,9); // A receipt and some cut rows alone cannot establish completeness.
  assert.equal(players.b.titles.includes("cuts"),false);
});

test("large bid titles count completed contracts and use the first completion across matches", async () => {
  const {playerStatistics} = await import("../accounts/statistics.mjs");
  const database = roomDatabase();
  const {db} = database, roster = ["first", "second", "third", "fourth"];
  const round = (number, winningSeat, bid, completedAt) => ({number, completedAt,
    bids:roster.map((_,i) => i === winningSeat ? bid : 2), tricks:roster.map((_,i) => i === winningSeat ? bid : 0)});
  try {
    const addAccount = db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,?,?)");
    roster.forEach(login => addAccount.run(login,login,login,"",""));
    const addMatch = db.prepare("INSERT INTO ranked_matches (id,room,host_seat,roster,names,game) VALUES (?,?,0,?,?,?)");
    const insert = (id, room, history) => addMatch.run(id,room,JSON.stringify(roster),JSON.stringify(roster),
      JSON.stringify({number:history.length,dealer:0,history}));
    insert("newer", "112233", [round(1,0,11,300),round(2,0,7,310),round(3,0,7,320)]);
    const earlier = [round(1,1,11,100),round(2,2,12,110),round(3,3,13,120)];
    earlier[2].bids[0] = 7;
    insert("earlier", "tournament-id", earlier);
    db.exec("DELETE FROM ranked_matches WHERE id='earlier'");
    insert("earlier", "tournament-id", earlier);
    const result = await playerStatistics({prepare:sql => ({all:() => ({results:db.prepare(sql).all()})})});
    const get = login => result.players.find(player => player.login === login);
    assert.deepEqual(get("first").titles,["gambler"]);
    assert.equal(get("first").highBids,3);
    assert.equal(get("first").rankedRounds,3);
    assert.deepEqual(roster.slice(1).map(name => get(name).titles), [["first11"],["first12"],["first13"]]);
  } finally {database.close();}
});

test("a saved round or recovered match contributes its cut counts exactly once", async () => {
  const {playerStatistics} = await import("../accounts/statistics.mjs");
  const database = roomDatabase();
  const {db} = database, roster = ["first", "second", "third", "fourth"];
  try {
    const addAccount = db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,?,?)");
    roster.forEach(login => addAccount.run(login,login,login,"",""));
    const game = {number:1, dealer:0, history:[]};
    const addMatch = db.prepare("INSERT INTO ranked_matches (id,room,host_seat,roster,names,game) VALUES ('test-cuts','112233',0,?,?,?)");
    const save = () => db.prepare("UPDATE ranked_matches SET game=? WHERE id='test-cuts'").run(JSON.stringify(game));
    const insert = () => addMatch.run(JSON.stringify(roster), JSON.stringify(roster), JSON.stringify(game));
    insert();
    game.history.push({number:1,bids:[3,3,4,2],tricks:[3,2,5,3]}); // Older round, before cut tracking.
    game.history.push({number:2,bids:[3,3,4,2],tricks:[3,2,5,3],cuts:[1,2,4,0],cutChances:[8,8,10,9]});
    save();
    save();
    const stats = {prepare:sql => ({all:() => ({results:db.prepare(sql).all()})})};
    async function checkCoverage() {
      const player = (await playerStatistics(stats)).players.find(item => item.login === "third");
      assert.deepEqual([player.cutRounds, player.cutGames, player.cuts, player.cutChances, player.cutRate], [1,1,4,10,.4]);
    }
    await checkCoverage(); // Recorded rounds also count while the match is still in progress.
    db.exec("DELETE FROM ranked_matches WHERE id='test-cuts'");
    await checkCoverage(); // Only the checkpoint holds the roster.
    insert();
    assert.equal(db.prepare("SELECT count(*) AS n FROM ranked_round_cuts").get().n,1);
    db.exec("UPDATE ranked_matches SET winner=0 WHERE id='test-cuts'");
    await checkCoverage();
    db.exec("DELETE FROM ranked_matches WHERE id='test-cuts'");
    db.exec("DELETE FROM ranked_match_checkpoints WHERE id='test-cuts'");
    await checkCoverage(); // The settled ranked result still identifies each player's seat.
  } finally {database.close();}
});
