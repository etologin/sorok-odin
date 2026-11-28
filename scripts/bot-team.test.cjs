"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Game = require("../game.js");
const Bot = require("../bot.js");
require("../bot-model.js");

function choose(view) {
  const random = Math.random;
  let seed = 15831;
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  try {
    return Bot.choose(view, {model:globalThis.FortyOneBotModel, sampleLimit:12});
  } finally {
    Math.random = random;
  }
}

test("a bot that met its bid leaves the trick to its partner", () => {
  const view = {
    hand:["s14", "s2"], turn:3, phase:"play", trump:"h", dealer:3,
    trick:[{seat:0, card:"s3"}, {seat:1, card:"s12"}, {seat:2, card:"s11"}], played:[],
    counts:[1, 1, 1, 2], tricks:[3, 1, 5, 2], bids:[4, 3, 8, 2], scores:[8, -5, 21, 35]
  };
  assert.deepEqual(choose(view), {type:"play", value:"s2"});
});

test("changing hidden cards does not change a bot's decision", () => {
  const game = Game.deal(null, 0);
  function check() {
    const view = Game.view(game, game.turn);
    const other = structuredClone(game);
    const partner = (game.turn + 2) % 4, opponent = (game.turn + 1) % 4;
    [other.hands[partner], other.hands[opponent]] = [other.hands[opponent], other.hands[partner]];
    assert.notDeepEqual(other.hands, game.hands);
    assert.equal(Object.hasOwn(view, "hands"), false);
    const decision = choose(view);
    assert.deepEqual(decision, choose(Game.view(other, other.turn)));
    assert(Game.act(game, game.turn, decision));
  }
  check();
  while (game.phase === "bid") {
    if (game.bids.filter(bid => bid !== null).length < 3) check();
    else Game.act(game, game.turn, {type:"bid", value:13});
  }
  check();
});

test("bidding accounts for the partner's score and bid with the same hand", () => {
  const view = {
    hand:["c14", "c8", "c5", "c4", "h14", "h13", "h11", "h9", "h7", "s6", "d10", "d5", "d4"],
    turn:0, dealer:0, phase:"bid", trump:"h", counts:[13, 13, 13, 13],
    played:[], trick:[], tricks:[0, 0, 0, 0], bids:[null, 3, 3, 3], scores:[0, 4, 39, 5]
  };
  assert.equal(choose(view).value, 4);
  assert.equal(choose({...view, scores:[0, 4, 10, 5]}).value, 5);
  assert.equal(choose({...view, bids:[null, 3, 6, 3]}).value, 5);
});
