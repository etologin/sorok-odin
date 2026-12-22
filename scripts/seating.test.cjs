"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Game = require("../game.js");

test("a full table samples all changed circular seatings and treats each seat equally", t => {
  let draw = 0;
  t.mock.method(crypto, "getRandomValues", bytes => {bytes[0] = draw++; return bytes;});
  const people = ["A", "B", "C", "D"];
  const orders = new Set(), seatsForA = [0,0,0,0];
  for (let i = 0; i < 20; i++) {
    const order = Game.seatOrder(people);
    assert.deepEqual([...order].sort(), [0,1,2,3]);
    assert.ok(order.some((old, seat) => old !== (order[0] + seat) % 4));
    orders.add(order.join(""));
    seatsForA[order.indexOf(0)]++;
  }
  assert.equal(orders.size, 20);
  assert.deepEqual(seatsForA, [5,5,5,5]);
});

test("random seating moves people even when several empty places are indistinguishable", () => {
  for (const occupants of [["A",null,null,null], ["A",null,"C",null], [null,"B","C","D"]]) {
    for (let i = 0; i < 30; i++) {
      const order = Game.seatOrder(occupants);
      assert.deepEqual([...order].sort(), [0,1,2,3]);
      assert.notDeepEqual(order.map(seat => occupants[seat]), occupants);
    }
  }
  assert.deepEqual(Game.seatOrder([null,null,null,null]), [0,1,2,3]);
});

function seatDraw(cards) {
  const draw = Game.startSeatDraw();
  draw.stock = [...cards].reverse();
  for (let i = 0; i < 4; i++) Game.drawSeatCard(draw, i);
  return draw;
}

test("only a tie across the pair boundary requires new cards", () => {
  const settled = seatDraw(["c14","h14","s2","d2"]);
  assert.deepEqual(settled.high,[0,1]);
  assert.deepEqual(settled.waiting,[]);
  const draw = seatDraw(["c14","h7","s7","d2","h3","c5","h6"]);
  assert.deepEqual(draw.waiting,[1,2]);
  assert.deepEqual(draw.cards,["c14","h7","s7","d2"]);
  Game.drawSeatCard(draw, 0);
  Game.drawSeatCard(draw, 1);
  Game.drawSeatCard(draw, 2);
  assert.deepEqual(draw.high,[0,2]);
  assert.deepEqual(draw.cards,["c14","h3","c5","d2"]);
  const order = Game.seatOrder(["A","B","C","D"], draw.high);
  assert.equal((order.indexOf(0) + 2) % 4, order.indexOf(2));
});

test("a three-way boundary tie redraws only the tied players", () => {
  const draw = seatDraw(["c14","h7","s7","d7","d5","h3","c5","s6","h2"]);
  assert.deepEqual(draw.waiting,[1,2,3]);
  for (const seat of [...draw.waiting]) Game.drawSeatCard(draw,seat);
  assert.deepEqual(draw.waiting,[1,3]);
  for (const seat of [...draw.waiting]) Game.drawSeatCard(draw,seat);
  assert.deepEqual(draw.high,[0,1]);
});
