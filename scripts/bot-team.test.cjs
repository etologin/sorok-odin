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
    const same = Game.view(other, other.turn);
    assert.deepEqual(Bot.teamFeatures(view), Bot.teamFeatures(same));
    assert.deepEqual(Bot.teamFeatures(view, undefined, 172), Bot.teamFeatures(same, undefined, 172));
    const decision = choose(view);
    assert.deepEqual(decision, choose(same));
    assert(Game.act(game, game.turn, decision));
  }
  check();
  while (game.phase === "bid") {
    if (game.bids.filter(bid => bid !== null).length < 3) check();
    else Game.act(game, game.turn, {type:"bid", value:13});
  }
  check();
  while (game.played.length < 8) {
    if (game.phase === "trick") Game.collect(game, ["A", "B", "C", "D"]);
    else {
      const card = Game.legal(game.hands[game.turn], game.trick).at(-1);
      assert(Game.act(game, game.turn, {type:"play", value:card}));
    }
  }
  check();
});

test("partnership inputs encode public leads, discards and the support contract needed to stay positive", () => {
  const trickFrom = ([seat, ...cards]) => cards.map((card, offset) => ({seat:(seat + offset) % 4, card}));
  const view = {
    hand:["c14", "s4"], turn:0, dealer:1, phase:"play", trump:"s", trick:[{seat:3, card:"s2"}],
    played:[
      [2, "d6", "d10", "d2", "d3"], [3, "h12", "h2", "h3", "c4"], [3, "c11", "c2", "c6", "c3"]
    ].map(trickFrom), tricks:[0, 0, 0, 3], bids:[3, 3, 3, 3], scores:[38, 31, 1, 14]
  };
  const actual = Bot.teamFeatures(view, undefined, 172);
  assert.deepEqual([...actual.slice(156)], [0, 0, 0, 1, 2, 0, 0, 0, 4, 0, 0, 0, -15, 7, 15, -7]);
});

test("the public card memory records completed tricks, the table, and failures to follow suit", () => {
  const played = [[{seat:0, card:"c14"}, {seat:1, card:"c3"}, {seat:2, card:"h3"}, {seat:3, card:"c7"}]];
  const trick = [{seat:0, card:"s12"}];
  const view = {hand:["c4"], turn:1, dealer:3, phase:"play", trump:"h", played, trick,
    tricks:[0, 0, 1, 0], bids:[3, 3, 3, 3], scores:[1, 24, 20, 3]};
  const observed = Bot.teamFeatures(view);
  for (const card of ["c14", "c3", "h3", "c7", "s12"]) assert.equal(observed[52 + Game.deck.indexOf(card)], 16);
  assert.equal(observed[52 + Game.deck.indexOf("c13")], 0);
  assert.equal(observed[Game.deck.indexOf("c4")], 16);
  assert.equal(observed[104 + 4 + Game.suits.indexOf("c")], 16);
  assert.equal(observed[104 + 4 + Game.suits.indexOf("h")], 0);
});

test("bidding accounts for the partner's score and bid with the same hand", () => {
  const view = {
    hand:["c13", "c4", "h9", "h4", "s13", "s8", "s5", "s2", "d14", "d13", "d11", "d4", "d2"],
    turn:0, dealer:0, phase:"bid", trump:"h", counts:[13, 13, 13, 13],
    played:[], trick:[], tricks:[0, 0, 0, 0], bids:[null, 3, 3, 3], scores:[0, 4, 39, 5]
  };
  assert.equal(choose(view).value, 2);
  assert.equal(choose({...view, scores:[0, 4, 10, 5]}).value, 3);
  assert.equal(choose({...view, bids:[null, 3, 6, 3]}).value, 3);
});

test("the last bidder preserves a redeal when opening gives the opponents the better stakes", () => {
  const view = {
    hand:["c13", "c4", "h9", "h4", "s13", "s8", "s5", "s2", "d14", "d13", "d11", "d4", "d2"],
    turn:3, dealer:3, phase:"bid", trump:"h", counts:[13, 13, 13, 13],
    played:[], trick:[], tricks:[0, 0, 0, 0], bids:[4, 2, 2, null], scores:[6, 24, 8, 29]
  };
  assert.equal(choose(view).value, 2);
  assert.equal(choose({...view, scores:[0, 0, 0, 0]}).value, 2);
  assert.equal(choose({...view, bids:[3, 2, 3, null]}).value, 2);
});

test("a strong hand can open the deal when the pair can finish the match", () => {
  const view = {
    hand:["h14", "h13", "h12", "h10", "h8", "c14", "c5", "c3", "s14", "s5", "s3", "d14", "d4"],
    turn:3, dealer:3, phase:"bid", trump:"h", counts:[13, 13, 13, 13],
    played:[], trick:[], tricks:[0, 0, 0, 0], bids:[3, 2, 2, null], scores:[10, 12, 10, 37]
  };
  const {value} = choose(view);
  assert(value >= 4);
  assert.equal(Game.matchWinner([13, 14, 12, 37 + Game.value(value)]), 1);
});

test("the bot takes a decisive trick to stop an opponent reaching 41", () => {
  const hand = ["s14", "s7"], trick = ["s12", "s5", "s9"].map((card, seat) => ({card, seat}));
  const unused = new Set([...hand, ...trick.map(item => item.card), "s2", "s3", "s4"]);
  const played = [], leftovers = [];
  for (const suit of Game.suits) {
    const cards = Game.deck.filter(card => Game.suit(card) === suit && !unused.has(card));
    while (cards.length >= 4) played.push(cards.splice(0, 4).map((card, seat) => ({card, seat})));
    leftovers.push(...cards);
  }
  played.push(leftovers.map((card, seat) => ({card, seat})));
  const view = {
    hand, trick, played, turn:3, dealer:0, phase:"play", trump:"h", counts:[1, 1, 1, 2],
    tricks:[5, 2, 2, 2], bids:[6, 2, 2, 2], scores:[35, 10, 12, 19]
  };
  assert.deepEqual(choose(view), {type:"play", value:"s14"});
});

test("the bot cashes a safe ace after opponents have twice been allowed to win that suit", () => {
  const trickFrom = ([seat, ...cards]) => cards.map((card, offset) => ({seat:(seat + offset) % 4, card}));
  const played = [
    [1, "s14", "s3", "s7", "s2"], [1, "s4", "s13", "s8", "d2"], [2, "d10", "d14", "d5", "d3"],
    [3, "c13", "c3", "c4", "c10"], [3, "h12", "h5", "h10", "h3"], [3, "h4", "h13", "c6", "h6"],
    [1, "d13", "d8", "d9", "d6"], [1, "d4", "s5", "d12", "d11"], [3, "c2", "c5", "c9", "h7"]
  ].map(trickFrom);
  const view = {
    hand:["c14", "c8", "c7", "h14"], trick:trickFrom([1, "c11", "h9", "c12"]),
    played, turn:0, dealer:0, phase:"play", trump:"c", counts:[4, 3, 3, 3],
    tricks:[0, 4, 1, 4], bids:[3, 3, 3, 3], scores:[9, 35, 4, 34]
  };
  assert.deepEqual(choose(view), {type:"play", value:"c14"});
});
