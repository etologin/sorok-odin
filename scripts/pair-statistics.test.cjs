"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {DatabaseSync} = require("node:sqlite");
const test = require("node:test");

test("completed ranked partnerships include both sides, swapped seats, archives and reported results", async t => {
  const {playerStatistics} = await import("../accounts/statistics.mjs");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(join(__dirname, "../accounts/schema.sql"), "utf8"));
  const statistics = () => playerStatistics({prepare:sql => ({all:() => ({results:db.prepare(sql).all()})})});
  const account = db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash) VALUES (?,?,?,'','')");
  for (const login of ["a","b","c","d","e","never-played"]) account.run(login,login,login);
  const match = db.prepare("INSERT INTO ranked_matches (id,room,host_seat,roster,names,game) VALUES (?,?,0,?,?,'{}')");
  const finish = db.prepare("UPDATE ranked_matches SET winner=? WHERE id=?");
  function start(id, roster, room = "112233") {
    match.run(id,room,JSON.stringify(roster),JSON.stringify(roster));
  }
  const first = ["a","b","c","d"];
  start("unfinished", first);
  start("tournament", first, crypto.randomUUID());
  finish.run(0,"tournament");
  assert.deepEqual((await statistics()).pairs,[]);

  start("one",first);
  finish.run(0,"one");
  db.exec("DELETE FROM ranked_matches WHERE id='one'");
  start("two",["b","c","e","a"]);
  finish.run(0,"two"); // B/E win, C/A lose.
  finish.run(0,"two"); // Re-delivery.
  const correction = db.prepare(`INSERT OR IGNORE INTO rating_corrections (id,played_on,winner_a,winner_b,loser_a,loser_b)
    VALUES ('reported','2026-12-10','c','a','d','b')`);
  correction.run();
  correction.run();
  db.exec("UPDATE accounts SET display_name='Дон' WHERE id='a'");
  const pairs = (await statistics()).pairs;
  assert.deepEqual(pairs.map(p => [p.players.map(i => i.login).join("/"),p.games,p.wins,p.losses,p.winRate]),
    [["a/c",3,2,1,2/3],["b/d",2,0,2,0],["b/e",1,1,0,1]]);
  assert.deepEqual(pairs[0].players,[{login:"a",name:"Дон"},{login:"c",name:"c"}]);
});
