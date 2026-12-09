"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Game = require("../game.js");
const TrickDisplay = require("../trick-display.js");

function newGame() {
  return {...Game.deal(null, 3), phase:"play", trump:"s", bids:[5, 5, 5, 5], turn:0,
    hands:["14", "2", "3", "4"].map(rank => ["c", "d", "h"].map(suit => suit + rank))};
}
function play(game, suit) {
  const seat = game.turn;
  const card = game.hands[seat].find(card => card[0] === suit);
  assert.equal(Game.act(game, seat, {type:"play", value:card}), true);
}
const snapshot = (game, seat) => structuredClone(Game.view(game, seat));

function screen(t, seat) {
  const frames = new Map();
  let serial = 0, latest, showing;
  const previousDocument = global.document;
  global.document = {hidden:false};
  global.requestAnimationFrame = callback => {frames.set(++serial, callback); return serial;};
  global.cancelAnimationFrame = id => frames.delete(id);
  t.after(() => {
    if (previousDocument) global.document = previousDocument;
    else delete global.document;
    delete global.requestAnimationFrame;
    delete global.cancelAnimationFrame;
  });
  t.mock.timers.enable({apis:["setTimeout"]});
  const display = TrickDisplay.create(Game, () => paint(latest));
  function paint(data) {
    latest = data;
    if (!latest) {
      if (!display.beforeLobby()) {
        display.reset();
        showing = null;
      }
      return;
    }
    showing = display.view(latest, seat);
    display.painted();
  }
  function frame() {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback();
  }
  return {paint, frame, display, get showing() {return showing;}};
}

test("a late full trick gets two seconds after paint even when collection or the next move arrives immediately", t => {
  const page = screen(t, 0), game = newGame();
  for (let i = 0; i < 3; i++) play(game, "c");
  page.paint(snapshot(game, 0));
  play(game, "c");
  page.paint(snapshot(game, 0));
  const full = structuredClone(game.trick);
  Game.collect(game);
  play(game, "d");
  page.paint(snapshot(game, 0));
  assert.deepEqual(page.showing.trick, full);
  assert.ok(page.showing.hand.includes("d14"));
  t.mock.timers.tick(8000);
  page.frame();
  t.mock.timers.tick(500);
  page.frame();
  t.mock.timers.tick(1500);
  page.paint(snapshot(game, 0));
  t.mock.timers.tick(499);
  assert.equal(page.display.holding, true);
  t.mock.timers.tick(1);
  assert.equal(page.display.holding, false);
  assert.deepEqual(page.showing.trick, game.trick);
  assert.ok(!page.showing.hand.includes("d14"));
});

test("a coalesced snapshot replays each unseen completed trick and waits before showing the result", t => {
  const page = screen(t, null), game = newGame();
  page.paint(snapshot(game, null));
  for (const suit of ["c", "d", "h"]) {
    for (let move = 0; move < 4; move++) play(game, suit);
    Game.collect(game);
  }
  assert.equal(game.phase, "result");
  page.paint(snapshot(game, null));
  for (let i = 0; i < 3; i++) {
    assert.equal(page.showing.phase, "trick");
    assert.deepEqual(page.showing.trick, game.played[i]);
    assert.deepEqual(page.showing.tricks, [i + 1, 0, 0, 0]);
    assert.deepEqual(page.showing.counts, Array(4).fill(2 - i));
    assert.deepEqual(page.showing.hand, []);
    assert.deepEqual(page.showing.scores, [0, 0, 0, 0]);
    page.frame(); page.frame();
    t.mock.timers.tick(2000);
  }
  assert.equal(page.showing.phase, "result");
  assert.deepEqual(page.showing.scores, game.scores);
});

test("a new viewer starts live, and a fresh deal can convey the last missing fourth card", t => {
  const page = screen(t, 0), game = newGame();
  for (const suit of ["c", "d"]) {
    for (let move = 0; move < 4; move++) play(game, suit);
    Game.collect(game);
  }
  for (let move = 0; move < 3; move++) play(game, "h");
  page.paint(snapshot(game, 0));
  assert.equal(page.display.holding, false);
  play(game, "h"); Game.collect(game);
  const next = Game.deal(game);
  page.paint(snapshot(next, 0));
  assert.deepEqual(page.showing.trick, game.played[2]);
  assert.deepEqual(page.showing.hand, []);
  assert.deepEqual(page.showing.counts, [0, 0, 0, 0]);
  page.frame(); page.frame(); t.mock.timers.tick(2000);
  assert.equal(page.showing.number, next.number);
  assert.equal(page.showing.hand.length, 13);
});

test("background time does not consume the display window and leaving a table cancels its pending repaint", t => {
  const page = screen(t, 0), game = newGame();
  for (let i = 0; i < 4; i++) play(game, "c");
  page.paint(snapshot(game, 0));
  page.frame(); page.frame(); t.mock.timers.tick(300);
  document.hidden = true;
  page.display.suspend();
  Game.collect(game);
  for (let i = 0; i < 4; i++) play(game, "d");
  Game.collect(game);
  page.paint(snapshot(game, 0));
  t.mock.timers.tick(8000);
  document.hidden = false;
  page.display.painted();
  page.frame(); page.frame(); t.mock.timers.tick(1999);
  assert.deepEqual(page.showing.trick, game.played[1]);
  page.display.reset();
  const anotherTable = snapshot(newGame(), 0);
  page.paint(anotherTable);
  t.mock.timers.tick(2000);
  assert.equal(page.showing, anotherTable);
  assert.equal(page.display.holding, false);
});

test("an incoming lobby waits for the visible fourth card; explicitly leaving cancels the hold", t => {
  const page = screen(t, 0), game = newGame();
  for (let i = 0; i < 4; i++) play(game, "c");
  page.paint(snapshot(game, 0));
  page.frame(); page.frame(); t.mock.timers.tick(100);
  page.paint(null);
  t.mock.timers.tick(1899);
  assert.deepEqual(page.showing.trick, game.trick);
  page.paint(null);
  t.mock.timers.tick(1);
  assert.equal(page.showing, null);
  page.paint(snapshot(game, 0));
  page.display.reset();
  page.paint(null);
  assert.equal(page.showing, null);
});

test("advancing past multiple unseen tricks shows the final four and the true remaining counts without a stale hand", t => {
  const page = screen(t, 0), game = newGame();
  game.bids = [2, 0, 0, 0];
  play(game, "c"); play(game, "c");
  page.paint(snapshot(game, 0));
  for (const suit of ["c", "c", "d", "d", "d", "d"]) {
    play(game, suit);
    if (game.phase === "trick") Game.collect(game);
  }
  assert.equal(game.earlyFinish, "homes");
  const next = Game.deal(game);
  page.paint(snapshot(next, 0));
  assert.deepEqual(page.showing.trick, game.played[1]);
  assert.deepEqual(page.showing.tricks, [2, 0, 0, 0]);
  assert.deepEqual(page.showing.counts, [1, 1, 1, 1]);
  assert.deepEqual(page.showing.hand, []);
  page.frame(); page.frame(); t.mock.timers.tick(2000);
  assert.equal(page.showing.number, next.number);
  assert.equal(page.showing.hand.length, 13);
});
