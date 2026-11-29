"use strict";

const assert = require("node:assert/strict");
const {EventEmitter} = require("node:events");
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

test("the room ignores a delayed sleep after the same player returns", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(source("accounts/schema.sql"));
  const {serveRoom} = await import("../accounts/rooms.mjs");
  const database = {prepare(sql) {
    return {bind(...args) {
      const query = db.prepare(sql);
      return {first:() => query.get(...args), run:() => ({meta:query.run(...args)})};
    }};
  }};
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
  } finally {db.close();}
});
