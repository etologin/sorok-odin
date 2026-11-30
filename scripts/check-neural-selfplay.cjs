"use strict";

const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const {resolve} = require("node:path");
const Game = require("../game.js");
const Bot = require("../bot.js");

const [generator, ...flags] = process.argv.slice(2);
if (!generator) throw new Error("Usage: node scripts/check-neural-selfplay.cjs <compiled simulator> [--score-play|--partnership]");
const featureCount = flags.includes("--partnership") ? 172 : 156;

const names = ["A", "B", "C", "D"];
let decisions = 0;
for (let index = 0; index < 30; index++) {
  const text = execFileSync(resolve(generator), ["trace", String(100071 + index * 9157), ...flags], {
    encoding:"utf8", maxBuffer:64 * 1024 * 1024
  });
  let game = null;
  for (const line of text.trim().split(/\r?\n/)) {
    const [kind, ...fields] = line.split(" ");
    const data = fields.map(Number);
    if (kind === "D") {
      const [dealer, ...deck] = data;
      game = Game.deal(game, dealer);
      assert.equal(game.dealer, dealer);
      game.hands = names.map((_, seat) => deck.slice(seat * 13, (seat + 1) * 13).map(id => Game.deck[id]));
    } else if (kind === "A") {
      const [seat, phase, action, ...features] = data;
      assert.equal(seat, game.turn);
      const view = Game.view(game, seat);
      assert.equal(Object.hasOwn(view, "hands"), false);
      assert.deepEqual(features, Array.from(Bot.teamFeatures(view, undefined, featureCount)));
      const type = ["trump", "bid", "play"][phase];
      const value = phase === 0 ? Game.suits[action - 52] : phase === 1 ? action - 55 : Game.deck[action];
      assert(Game.act(game, seat, {type, value}));
      if (game.phase === "trick") Game.collect(game, names);
      decisions++;
    } else {
      assert.equal(kind, "S");
      assert.equal(game.winningTeam ?? -1, data[0]);
      assert.deepEqual(game.scores, data.slice(1));
    }
  }
  assert.equal(game.phase, "over");
}
console.log(`Self-play rules and public neural inputs match the game for ${decisions} decisions`);
