"use strict";
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {readFileSync} = require("node:fs");
const {DatabaseSync} = require("node:sqlite");
const test = require("node:test");

const read = filename => readFileSync(require.resolve("../accounts/" + filename), "utf8");
const origin = "https://game.test";
const roster = ["a","b","c","d"];

async function setup(t) {
  const {default:worker} = await import("../accounts/worker.mjs");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(read("schema.sql"));
  const tokens = new Map();
  for (const [i,id] of [...roster,"other"].entries()) {
    db.prepare("INSERT INTO accounts(id, login, login_key, salt, password_hash) VALUES (?,?,?,'','')").run(id,id,id);
    const token = (1 + i).toString().repeat(64);
    tokens.set(id, token);
    db.prepare("INSERT INTO sessions(token_hash, account_id, expires_at) VALUES (?,?,?)")
      .run(createHash("sha256").update(token).digest("hex"),id,Date.now() + 60_000);
  }
  const env = {GAME_ORIGIN:origin, DB:{prepare(sql) {
    const statement = db.prepare(sql);
    return {bind:(...args) => ({first:() => statement.get(...args), all:() => ({results:statement.all(...args)})})};
  }}};
  const get = async (id, after = null, extra = {}, path = "/me/matches") => {
    const url = new URL(origin + path);
    if (after !== null) url.searchParams.set("after", after);
    for (const [key,value] of Object.entries(extra)) url.searchParams.set(key, value);
    const headers = {Origin:origin};
    if (id) headers.Authorization = "Bearer " + tokens.get(id);
    return worker.fetch(new Request(url, {headers}), env, {});
  };
  function match(id, winner, finishedAt, room = "123456") {
    db.prepare("INSERT INTO ranked_matches(id,room,host_seat,roster,names,game) VALUES (?,?,0,?,?,?)")
      .run(id,room,JSON.stringify(roster),JSON.stringify(["A","B","C","D"]),JSON.stringify({finishedAt}));
    if (winner !== null) db.prepare("UPDATE ranked_matches SET winner=? WHERE id=?").run(winner,id);
  }
  function correction(id) {
    db.prepare("INSERT INTO rating_corrections(id,played_on,winner_a,winner_b,loser_a,loser_b) VALUES (?,'2026-12-10','a','c','b','d')").run(id);
  }
  return {db, get, match, correction};
}

test("private ranked history keeps opponents, original names, real capped losses, reports and stable pages", async t => {
  const {db,get,match,correction} = await setup(t);
  assert.equal((await get(null)).status, 401);
  assert.equal((await get("a", "bad")).status, 400);
  match("unfinished", null, null);
  match("tournament", 1, 1000, crypto.randomUUID());
  db.exec("UPDATE accounts SET rating=1 WHERE id='b'");
  correction("reported");
  const entry = (await (await get("b")).json()).matches[0];
  assert.deepEqual(entry,{id:"reported",source:"correction",playedAt:null,playedOn:"2026-12-10",partner:"d",opponents:["c","a"],won:false,delta:-1});
  const stamp = Date.UTC(2026,11,11);
  for (let i=0; i<23; i++) match("g" + String(i).padStart(2,"0"), 0, stamp);
  db.exec("UPDATE accounts SET display_name='Renamed' WHERE id='a'");
  const first = await (await get("b")).json();
  assert.equal(first.matches.length,20);
  assert.deepEqual(first.matches[0],{id:"g22",source:"match",playedAt:stamp,playedOn:null,partner:"D",opponents:["C","A"],won:false,delta:0});
  match("another",1,stamp + 100);
  const second = await (await get("b",first.next)).json();
  assert.deepEqual(second.matches.map(r=>r.id),["g02","g01","g00","reported"]);
  assert.equal(second.next,null);
  assert.deepEqual(await (await get("other",null,{account:"b"})).json(), {matches:[],next:null});
  assert.deepEqual(await (await get("other",first.next)).json(), {matches:[],next:null});
});

test("history backfill imports checkpoints once and only assigns provable legacy debits", async t => {
  const {db,get,match,correction} = await setup(t);
  // Emulate the upgrade from before the personal ledger, including one demonstrably incomplete account.
  db.exec("DROP TRIGGER record_ranked_history; DROP TRIGGER record_match_rating_changes");
  match("undated-old", 0);
  correction("old-report");
  db.exec("UPDATE accounts SET losses=losses+3 WHERE id='d'");
  db.exec("DELETE FROM ranked_matches WHERE id='undated-old'");
  db.exec(read("migrations/0011_match_rating_changes.sql"));
  db.exec("UPDATE accounts SET rating=2 WHERE id='a'");
  match("with-snapshot", 1, 2000); // A's exact capped loss stays known even with an imported balance.
  const before = db.prepare("SELECT rating,wins,losses FROM accounts ORDER BY id").all();
  const migration = read("migrations/0012_ranked_match_history.sql");
  db.exec(migration);
  db.exec(migration);
  const history = async id => (await (await get(id)).json()).matches;
  const losses = await history("b");
  const loss = losses.find(m => m.id === "undated-old");
  assert.deepEqual([loss.playedAt, loss.playedOn, loss.delta, loss.partner], [null,null,-25,"D"]);
  assert.equal(losses.find(m => m.id === "old-report").delta, -24);
  assert.equal(losses.length, 3);
  assert.equal((await history("a")).find(m => m.id === "with-snapshot").delta,-2);
  assert.equal((await history("d")).find(m => m.id === "undated-old").delta,null);
  assert.deepEqual(db.prepare("SELECT rating,wins,losses FROM accounts ORDER BY id").all(),before);
});

test("a public profile shows the selected player's results to a guest and to another player", async t => {
  const {db,get} = await setup(t);
  const player = crypto.randomUUID(), empty = crypto.randomUUID();
  const account = db.prepare("INSERT INTO accounts(id,login,login_key,salt,password_hash,rating) VALUES (?,?,?,'','',?)");
  account.run(player,"visible","visible",5);
  account.run(empty,"empty","empty",1000);
  const players = JSON.stringify(["a",player,"c","d"]);
  const names = JSON.stringify(["Анна","Борис","Вера","Дима"]);
  const insert = db.prepare("INSERT INTO ranked_matches(id,room,host_seat,roster,names,game) VALUES (?,?,0,?,?,?)");
  const finish = db.prepare("UPDATE ranked_matches SET winner=? WHERE id=?");
  const stamp = Date.UTC(2026,11,11);
  for (let i = 0; i < 21; i++) {
    insert.run("public-"+i,"123456",players,names,JSON.stringify({finishedAt:stamp + i}));
    finish.run(i % 2,"public-"+i);
  }
  insert.run("public-tournament",crypto.randomUUID(),players,names,JSON.stringify({finishedAt:stamp + 25}));
  finish.run(1,"public-tournament");
  const path = `/players/${player}/matches`;
  const first = await (await get(null,null,{},path)).json();
  assert.equal(first.matches.length,20);
  assert.ok(first.next);
  assert.equal(first.matches[0].won,false);
  assert.deepEqual(first.matches[0].opponents,["Вера","Анна"]);
  assert.equal(first.matches[0].partner,"Дима");
  assert.equal(first.matches[1].won,true);
  assert.ok(first.matches[1].delta > 0);
  assert.deepEqual(await (await get("a",null,{},path)).json(),first);
  const second = await (await get(null,first.next,{},path)).json();
  assert.equal(second.next,null);
  assert.deepEqual(second.matches.map(({id,delta}) => [id,delta]),[["public-0",-5]]);
  assert.deepEqual(await (await get(null,null,{},`/players/${empty}/matches`)).json(),{matches:[],next:null});
  assert.equal((await get(null,null,{},`/players/${crypto.randomUUID()}/matches`)).status,404);
});
