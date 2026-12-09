const assert = require("node:assert/strict");
const test = require("node:test");
const Game = require("../game.js");

function afterTrick(tricks, bids, scores = [0,0,0,0]) {
  const game = Game.deal(null, 0);
  const remaining = 13 - tricks.reduce((total, count) => total + count, 0);
  return Object.assign(game, {tricks, bids, scores, phase:"trick",
    trick:game.hands.map((hand, seat) => ({seat, card:hand[remaining]})),
    hands:game.hands.map(hand => hand.slice(0, remaining))});
}
const names = ["A","B","C","D"];

test("the party clock starts with the dice and spans every deal until the winning score", () => {
  const game = Game.startDice();
  assert.ok(Number.isFinite(game.startedAt));
  const started = game.startedAt - 180000;
  game.startedAt = started;
  game.dice.rolls = [[6,6], [2,3], [1,1], [2,2]];
  game.phase = "roll-result";
  Game.finishDice(game);
  assert.equal(game.startedAt, started);
  const next = Game.deal(game);
  assert.equal(Game.view(next, null).startedAt, started);
  const final = afterTrick([4,3,3,3], [4,3,3,3], [40,0,0,0]);
  final.startedAt = started;
  Game.collect(final, names);
  assert.equal(final.phase, "over");
  assert.equal(Game.view(final, 1).finishedAt, final.history.at(-1).completedAt);
  assert.ok(final.finishedAt > started);
});

test("cuts count overtaking the current opponent by rank or trump, including a later overcut", () => {
  const trick = (first, cards) => cards.map((card, i) => ({seat:(first + i) % 4, card}));
  const tricks = [trick(0, ["c9","c10","c7","c11"]), trick(2, ["h12","h13","s2","s5"]), trick(1, ["c12","h14","c9","c13"])];
  assert.deepEqual(Game.cutStats(tricks, "s"), {cuts:[2,2,0,1], cutChances:[2,2,2,1]});
  assert.deepEqual(tricks.map(plays => Game.winner(plays, "s")), [3,1,0]);
});

test("the first ruff of a suit on its opening lead plays the stab at any seat", () => {
  const trick = (cards, first = 0) => cards.map((card, i) => ({seat:(first + i) % 4, card}));
  const earlier = [trick(["h7", "h8", "h9", "c10"])];
  assert.equal(Game.cutSound(trick(["s7"]), earlier, "s"), null);
  assert.equal(Game.cutSound(trick(["c7", "s7"]), earlier, "s"), "first");
  assert.equal(Game.cutSound(trick(["c7", "c8", "s7"], 3), earlier, "s"), "first");
  assert.equal(Game.cutSound(trick(["c12", "c9", "d10", "s12"]), earlier, "s"), "first");
  assert.equal(Game.cutSound(trick(["c7", "c8"]), earlier, "s"), null);
  assert.equal(Game.cutSound(trick(["s7", "s8"]), earlier, "s"), null);
  assert.equal(Game.cutSound(trick(["c7", "s7", "s8"]), earlier, "s"), null);
  assert.equal(Game.cutSound(trick(["c7", "s12", "s13"]), earlier, "s"), "high");
  assert.equal(Game.cutSound(trick(["c12", "c13"]), earlier, "s"), "high");
  assert.equal(Game.cutSound(trick(["h5", "s7"]), earlier, "s"), null);
  assert.equal(Game.cutSound(trick(["h5", "h6"]), earlier, "s"), null);
  assert.equal(Game.cutSound(trick(["h12", "d3", "h13"]), earlier, "s"), "high");
  assert.equal(Game.cutSound(trick(["h13", "s12"]), earlier, "s"), "high");
  assert.equal(Game.cutSound(trick(["h13", "d14"]), earlier, "s"), null);
});

test("по домам scores a completed set of contracts once and reveals every remaining hand", () => {
  const game = afterTrick([3,3,3,2], [3,3,3,2]);
  assert.equal(Game.view(game, null).revealedHands, undefined);
  Game.collect(game, names);
  assert.equal(game.phase, "result");
  assert.equal(game.earlyFinish, "homes");
  assert.deepEqual(game.scores, [3,3,3,2]);
  const view = Game.view(game, null);
  assert.deepEqual(view.revealedHands, game.hands);
  assert.deepEqual(view.counts, [2,2,2,2]);
  Game.collect(game, names);
  assert.equal(game.history.length, 1);
  assert.deepEqual(game.history[0].cuts, Game.cutStats(game.played, game.trump).cuts);
  const next = Game.deal(game);
  assert.equal(Game.view(next, null).revealedHands, undefined);
  assert.deepEqual(next.scores, [3,3,3,2]);
});

test("a guaranteed winning pair finishes before the remaining cards are played", () => {
  const game = afterTrick([4,2,2,1], [4,3,2,3], [39,12,5,10]);
  Game.collect(game, names);
  assert.equal(game.phase, "over");
  assert.equal(game.earlyFinish, "win");
  assert.equal(game.winningTeam, 0);
  assert.deepEqual(game.scores, [43,9,7,7]);
  assert.deepEqual(Game.view(game, 1).revealedHands, game.hands);
});

test("по домам can close the game with a winning pair", () => {
  const game = afterTrick([4,3,2,2], [4,3,2,2], [39,0,5,0]);
  Game.collect(game, names);
  assert.equal(game.earlyFinish, "homes");
  assert.equal(game.phase, "over");
  assert.equal(game.winningTeam, 0);
  assert.equal(Game.view(game, null).revealedHands.length, 4);
});

test("keeps hands hidden if a remaining contract can reverse the leading result", () => {
  const game = afterTrick([4,3,2,0], [4,4,2,4], [39,40,4,16]);
  Game.collect(game, names);
  assert.equal(game.phase, "play");
  assert.equal(game.winningTeam, null);
  assert.deepEqual(game.scores, [39,40,4,16]);
  assert.equal(Game.view(game, 0).revealedHands, undefined);
  assert.equal(Game.view(game, null).revealedHands, undefined);
});

test("opponent contracts that need the same remaining tricks cannot jointly overturn a win", () => {
  const game = afterTrick([4,2,2,2], [4,4,2,4], [39,39,3,3]);
  Game.collect(game, names);
  assert.equal(game.phase, "over");
  assert.equal(game.winningTeam, 0);
});
