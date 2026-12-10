"use strict";

const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {DatabaseSync} = require("node:sqlite");
const test = require("node:test");

const names = ["a","b","c","d","e","f","g","h","organizer"];
const gameNames = names.slice(0, 8);

async function tournament(t, pairing) {
  const {createTournament, listTournaments, manageTournament, readTournament, listTournamentHistory} =
    await import("../accounts/tournaments.mjs");
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  database.exec(readFileSync(require.resolve("../accounts/schema.sql"), "utf8"));
  const add = database.prepare("INSERT INTO accounts(id,login,login_key,salt,password_hash) VALUES (?,?,?,'','')");
  for (const name of names) add.run(name, name, name);
  const db = {
    prepare(sql) {
      return {bind(...args) {
        const stmt = database.prepare(sql);
        return {first:() => stmt.get(...args), all:() => ({results:stmt.all(...args)}), run:() => ({meta:stmt.run(...args)})};
      }};
    },
    batch(statements) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(stmt => stmt.run());
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    }
  };
  const organizer = {id:"organizer"};
  const created = await createTournament(db, organizer, {title:"Кубок", semi:3, final:5, pairing});
  assert.equal(created.status, 201);
  const {id} = await created.json();
  return {
    database, id,
    change: (name, type, fields = {}) => manageTournament(db, id, {id:name}, {type,...fields}),
    read: name => readTournament(db, id, name ? {id:name} : null),
    list: name => listTournaments(db, true, name),
    history: name => listTournamentHistory(db, null, name)
  };
}

test("manual registration claims a slot, preserves its pair and can move before start", async t => {
  const {database, id, change, read, list} = await tournament(t);
  // An older open tournament had two accepted players and a pending invitation.
  const legacy = JSON.parse(database.prepare("SELECT state FROM tournaments WHERE id=?").get(id).state);
  delete legacy.pairing;
  delete legacy.slots;
  legacy.teams = [{id:"legacy",players:[{id:"a",login:"a"},{id:"b",login:"b"}]}];
  legacy.invites = [{id:"pending", players:[{id:"c",login:"c"},{id:"d",login:"d"}]}];
  database.prepare("UPDATE tournaments SET state=? WHERE id=?").run(JSON.stringify(legacy),id);
  assert.deepEqual((await read()).slots, ["a","b",null,null,null,null,null,null]);
  assert.equal((await list("a")).tournaments[0].participants, 2);
  assert.deepEqual((await list("c")).tournaments, []);
  assert.equal((await change("c","join")).status, 400);
  const results = await Promise.all([change("c","join",{seat:2}),change("d","join",{seat:2})]);
  assert.equal(results.filter(result => result.phase === "registration").length, 1);
  const takenBy = (await read()).slots[2];
  const other = takenBy === "c" ? "d" : "c";
  await change(other,"join",{seat:3});
  assert.equal((await change(other,"join",{seat:2})).status, 409);
  assert.equal((await read(other)).mySeat, 3);
  assert.equal((await change(other,"join",{seat:5})).mySeat, 5);
  assert.equal((await read()).slots[3], null);
  await change(other,"leave");
  assert.deepEqual((await list(other)).tournaments, []);
  assert.equal((await change("organizer","start")).status, 409);
  for (const [i,name] of gameNames.entries()) {
    if ((await read(name)).mySeat !== i) {
      if ((await read()).slots[i]) await change((await read()).slots[i],"leave");
      await change(name,"join",{seat:i});
    }
  }
  const started = await change("organizer","start");
  assert.deepEqual(started.teams.map(team => team.players), [["a","b"],["c","d"],["e","f"],["g","h"]]);
  assert.equal((await change("a","leave")).status, 409);
});

test("random registration pairs all eight once and retains both players through the finals and awards", async t => {
  const {database, id, change, read, list, history} = await tournament(t, "random");
  for (const name of gameNames.slice(0,7)) await change(name,"join");
  assert.equal((await change("b","join")).mySeat, 1);
  assert.equal((await list("b")).tournaments[0].participants, 7);
  assert.equal((await change("organizer","start")).status, 409);
  assert.equal((await change("h","join")).slots.filter(Boolean).length, 8);
  assert.equal((await change("organizer","join")).status, 409);
  assert.equal((await change("a","start")).status, 403);
  t.mock.method(Math, "random", () => 0);
  const starts = await Promise.all([change("organizer","start"),change("organizer","start")]);
  const started = starts.find(result => result.phase === "active");
  assert.equal(starts.filter(result => result.phase === "active").length, 1);
  assert.deepEqual(started.teams.map(team => team.players), [["b","c"],["d","e"],["f","g"],["h","a"]]);
  assert.deepEqual(started.series.map(series => series.bestOf), [3,3]);
  assert.equal((await read("a")).myTeam, started.teams[3].id);
  assert.equal((await list("a")).tournaments[0].participants, 8);
  assert.deepEqual((await list("missing")).tournaments, []);
  const matches = () => database.prepare("SELECT roster FROM ranked_matches WHERE room=?").all(id);
  assert.equal(matches().length, 2);
  const advance = database.prepare("UPDATE ranked_matches SET winner=0, game=json_set(game,'$.finishedAt',123456) WHERE id=?");
  let current = started;
  for (let i=0; i<5; i++) {
    for (const series of current.series.filter(series => !series.winner)) advance.run(series.games.at(-1).id);
    current = await read("a");
  }
  assert.equal(current.phase, "finished");
  assert.deepEqual(current.teams, started.teams);
  assert.deepEqual(current.series.map(series => series.bestOf), [3,3,5,3]);
  for (const row of matches()) {
    const players = JSON.parse(row.roster);
    for (const index of [0,1]) {
      assert.ok(started.teams.some(team => team.players.includes(players[index]) && team.players.includes(players[index+2])));
    }
  }
  const awards = database.prepare("SELECT COUNT(*) AS players FROM tournament_awards WHERE tournament_id=?").get(id).players;
  assert.equal(awards, 8);
  assert.equal((await history("a")).tournaments.length, 1);
  assert.equal((await history("missing")).tournaments.length, 0);
});
