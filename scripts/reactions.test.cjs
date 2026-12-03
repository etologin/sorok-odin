"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const reactions = require("../reactions.js");
const catalog = require("../assets/emoji-catalog.json");

test("the room accepts default reactions and all emoji in the picker", () => {
  for (const emoji of reactions.defaults.keys()) assert.ok(reactions.valid(emoji), emoji);
  for (const [emoji] of Object.values(catalog.groups).flat()) assert.ok(reactions.valid(emoji), emoji);
});

test("a room reaction rejects text, adjacent emoji, and incomplete sequences", () => {
  for (const invalid of [null, {}, "", "2", "😃😃", "😃\n", "😃 hi", "🇰", "👍\u200D", "🏽", "<img>", "👍".repeat(32)]) {
    assert.equal(reactions.valid(invalid), false, String(invalid));
  }
});
