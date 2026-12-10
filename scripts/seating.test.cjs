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
