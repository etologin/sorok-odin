"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {DatabaseSync} = require("node:sqlite");
const test = require("node:test");

const sql = name => readFileSync(join(__dirname, "../accounts", name), "utf8");
const roster = ["a", "b", "c", "d"];
function database(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(sql("schema.sql"));
  return db;
}
function seed(db, ratings) {
  const add = db.prepare("INSERT INTO accounts (id,login,login_key,salt,password_hash,rating) VALUES (?,?,?,'','',?)");
  for (const [id, points] of Object.entries(ratings)) add.run(id,id,id,points);
}
function start(db, id, players = roster, room = "112233") {
  const names = JSON.stringify(players);
  db.prepare("INSERT INTO ranked_matches (id,room,host_seat,roster,names,game) VALUES (?,?,0,?,?,'{}')")
    .run(id, room, names, names);
}
function finish(db, id, winner) {
  db.prepare("UPDATE ranked_matches SET winner=?, version=version+1 WHERE id=?").run(winner,id);
}
function balances(db) {
  return db.prepare("SELECT rating,wins,losses FROM accounts ORDER BY id").all().map(Object.values);
}
function ratingChanges(db, matchId) {
  const row = db.prepare("SELECT balances FROM match_rating_changes WHERE match_id=?").get(matchId);
  return row && JSON.parse(row.balances);
}
function correct(db, id, winners, losers) {
  db.prepare(`INSERT INTO rating_corrections (id,played_on,winner_a,winner_b,loser_a,loser_b)
    VALUES (?, '2026-12-10', ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`).run(id,...winners,...losers);
}

for (const [label, ratings, winner, delta] of [
  ["differently rated partners with equal team totals", {a:1800,b:1000,c:200,d:1000}, 0, 25],
  ["favorite pair wins", {a:1800,b:1100,c:1000,d:900}, 0, 15],
  ["underdog pair wins", {a:1800,b:1100,c:1000,d:900}, 1, 35],
  ["round only the final points, keeping fractional pair averages", {a:1041,b:1000,c:1000,d:1000}, 0, 24],
  ["round half a point up", {a:1040,b:1000,c:1000,d:1000}, 0, 25],
  ["overwhelming favorite still earns one point", {a:2200,b:4,c:2200,d:12}, 0, 1],
  ["loser's balance stops at zero", {a:1200,b:1,c:800,d:1999}, 0, 25],
]) {
  test("team Elo: " + label, t => {
    const db = database(t);
    seed(db, ratings);
    start(db, "match");
    finish(db, "match", winner);
    const expected = roster.map((id, seat) => seat % 2 === winner
      ? [ratings[id] + delta,1,0] : [Math.max(0,ratings[id] - delta),0,1]);
    assert.deepEqual(balances(db), expected);
    const changes = roster.map((id, i) => [ratings[id], expected[i][0]]);
    assert.deepEqual(ratingChanges(db, "match"), changes);
    finish(db, "match", winner);
    assert.deepEqual(balances(db), expected);
    assert.deepEqual(ratingChanges(db, "match"), changes);
  });
}

test("overlapping matches settle from the current team ratings exactly once", t => {
  const db = database(t);
  seed(db, {a:1000,b:1000,c:1000,d:1000,e:1000,f:1000});
  start(db, "first");
  start(db, "second", ["a","d","e","f"]);
  finish(db, "first", 0);
  finish(db, "second", 0); // Averages of 1012.5 and 987.5: 24.375 rounds to 24.
  assert.deepEqual(ratingChanges(db, "first"), [[1000,1025],[1000,975],[1000,1025],[1000,975]]);
  const second = [[1025,1049],[975,951],[1000,1024],[1000,976]];
  assert.deepEqual(ratingChanges(db, "second"), second);
  const settled = [[1049,2,0],[975,0,1],[1025,1,0],[951,0,2],[1024,1,0],[976,0,1]];
  assert.deepEqual(balances(db), settled);
  db.exec("DELETE FROM ranked_matches WHERE id='second'");
  start(db, "second", ["a","d","e","f"]);
  finish(db, "second", 0);
  assert.deepEqual(balances(db), settled);
  assert.deepEqual(ratingChanges(db, "second"), second);
});

test("the final match response returns each seat's own persisted rating change to a spectator", async t => {
  const {default:worker} = await import("../accounts/worker.mjs");
  const game = require("../game.js").deal(null, 0);
  const db = database(t), id = crypto.randomUUID(), names = JSON.stringify(roster);
  const origin = "https://example.org";
  const env = {GAME_ORIGIN:origin, DB:{prepare(sql) {
    return {bind:(...args) => ({first:() => db.prepare(sql).get(...args)})};
  }}};
  const read = async () => {
    const response = await worker.fetch(new Request("https://game.test/matches/" + id, {headers:{Origin:origin}}), env, {});
    assert.equal(response.status, 200);
    return response.json();
  };
  seed(db, {a:1000,b:0,c:1000,d:2000});
  db.prepare("INSERT INTO ranked_matches (id,room,host_seat,roster,names,game) VALUES (?,'112233',0,?,?,?)")
    .run(id, names, names, JSON.stringify(game));
  assert.equal((await read()).state.ratingChanges, undefined);
  db.prepare("UPDATE ranked_matches SET winner=0, game=? WHERE id=?")
    .run(JSON.stringify({...game, phase:"over", winningTeam:0}), id);
  const first = await read();
  assert.equal(first.seat, null);
  assert.deepEqual(first.state.ratingChanges, [
    {before:1000,after:1025,delta:25}, {before:0,after:0,delta:0},
    {before:1000,after:1025,delta:25}, {before:2000,after:1975,delta:-25}
  ]);
  correct(db, "other-game", ["a","c"], ["b","d"]);
  assert.deepEqual((await read()).state.ratingChanges, first.state.ratingChanges);
  db.prepare("DELETE FROM match_rating_changes WHERE match_id=?").run(id); // Old results have no snapshot.
  assert.equal((await read()).state.ratingChanges, undefined);
});

test("a manual correction uses the same pair Elo and can be retried", t => {
  const db = database(t);
  seed(db, {a:1800,b:1100,c:1000,d:900});
  correct(db, "reported", ["b","d"], ["a","c"]);
  correct(db, "reported", ["b","d"], ["a","c"]);
  assert.deepEqual(balances(db), [[1765,0,1],[1135,1,0],[965,0,1],[935,1,0]]);
});

test("tournament games and placement awards stay separate from ordinary Elo", t => {
  const db = database(t);
  const id = crypto.randomUUID();
  seed(db, {a:1800,b:1100,c:1000,d:900});
  const before = balances(db);
  db.prepare("INSERT INTO tournaments (id,owner_id,title,phase,state,created_at) VALUES (?,'a','Cup','active','{}',1)").run(id);
  start(db, "semi", roster, id);
  finish(db, "semi", 1);
  assert.equal(ratingChanges(db, "semi"), undefined);
  const award = db.prepare("INSERT INTO tournament_awards (tournament_id,account_id,place,points) VALUES (?,?,?,?)");
  for (const [i, points] of [200,100,50,25].entries()) award.run(id,roster[i],i + 1,points);
  assert.deepEqual(balances(db), before);
  start(db, "regular");
  finish(db, "regular", 0);
  assert.deepEqual(db.prepare("SELECT points FROM tournament_awards ORDER BY place").all().map(r => r.points), [200,100,50,25]);
});

test("upgrading the previous flat and Elo ratings preserves past results, corrections and ongoing games", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  // Build the pre-Elo rating and recovery schema using the original migrations.
  const fresh = database(t);
  for (const table of ["accounts", "ranked_matches", "server_rooms", "tournaments"]) {
    db.exec(fresh.prepare("SELECT sql FROM sqlite_schema WHERE name=? AND type='table'").get(table).sql);
  }
  for (const migration of ["0001_tournament_rating", "0003_game_checkpoints", "0005_rating_corrections"]) {
    db.exec(sql("migrations/" + migration + ".sql"));
  }
  seed(db, {a:1800,b:1100,c:1000,d:900,e:1099});
  db.exec("UPDATE accounts SET wins=9, losses=12 WHERE id='e'");
  start(db, "old");
  finish(db, "old", 0);
  start(db, "archived");
  finish(db, "archived", 1);
  db.exec("DELETE FROM ranked_matches WHERE id='archived'");
  correct(db, "manual-before", ["a","c"], ["b","d"]);
  start(db, "ongoing");
  const old = [[1825,2,1],[1075,1,2],[1025,2,1],[875,1,2],[1099,9,12]];
  assert.deepEqual(balances(db), old);
  db.exec(sql("migrations/0008_team_elo.sql"));
  assert.deepEqual(balances(db), old);
  correct(db, "manual-before", ["a","c"], ["b","d"]);
  for (const [id, winner] of [["old",0],["archived",1]]) {
    db.prepare("DELETE FROM ranked_matches WHERE id=?").run(id);
    start(db, id);
    finish(db, id, winner);
  }
  assert.deepEqual(balances(db), old);
  finish(db, "ongoing", 1); // Underdog team 1950 defeats team 2850: 30, from the imported balances.
  const elo = [[1795,2,2],[1105,2,2],[995,2,2],[905,2,2],[1099,9,12]];
  assert.deepEqual(balances(db), elo);

  start(db, "in-progress");
  const receipts = () => db.prepare("SELECT * FROM rating_results ORDER BY source, result_id").all();
  const saved = receipts();
  db.exec(sql("migrations/0009_pair_average_rating.sql"));
  db.exec(sql("migrations/0011_match_rating_changes.sql"));
  db.exec(sql("migrations/0011_match_rating_changes.sql"));
  assert.equal(ratingChanges(db, "ongoing"), undefined);
  assert.deepEqual(receipts(), saved);
  assert.deepEqual(balances(db), elo);
  db.exec("DELETE FROM ranked_matches WHERE id='ongoing'");
  start(db, "ongoing");
  finish(db, "ongoing", 1);
  correct(db, "manual-before", ["a","c"], ["b","d"]);
  assert.deepEqual(balances(db), elo);
  finish(db, "in-progress", 1); // Existing balance averages of 1005 versus 1395: underdogs earn 35.
  assert.deepEqual(balances(db), [[1760,2,3],[1140,3,2],[960,2,3],[940,3,2],[1099,9,12]]);
  assert.deepEqual(ratingChanges(db, "in-progress"), [[1795,1760],[1105,1140],[995,960],[905,940]]);
  correct(db, "manual-after", ["a","c"], ["b","d"]); // 1360 versus 1040: favorites earn 17.
  assert.deepEqual(balances(db), [[1777,3,3],[1123,3,3],[977,3,3],[923,3,3],[1099,9,12]]);
});
