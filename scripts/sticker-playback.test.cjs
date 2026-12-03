"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {crc32} = require("node:zlib");

test("single playback disables both GIF loop extension names while preserving image data", async () => {
  const {playStickerOnce} = await import("../accounts/sticker-playback.mjs");
  const header = Buffer.from("47494638396101000100800000000000ff0000", "hex");
  const application = name => Buffer.concat([Buffer.of(0x21, 0xff, 11), Buffer.from(name), Buffer.of(3, 1, 0, 0, 0)]);
  const frame = Buffer.from("21f90400140000002c0000000001000100000202440100", "hex");
  const gif = Buffer.concat([header, application("NETSCAPE2.0"), frame, application("ANIMEXTS1.0"), frame, Buffer.of(0x3b)]);
  const expected = Buffer.concat([header, application("XETSCAPE2.0"), frame, application("XNIMEXTS1.0"), frame, Buffer.of(0x3b)]);
  assert.deepEqual(playStickerOnce(gif, "image/gif"), expected);
});

test("single playback updates an APNG play count and its checksum", async () => {
  const {playStickerOnce} = await import("../accounts/sticker-playback.mjs");
  const png = Buffer.from("89504e470d0a1a0a000000086163544c000000020000000000000000", "hex");
  playStickerOnce(png, "image/png");
  assert.equal(png.readUInt32BE(20), 1);
  assert.equal(png.readUInt32BE(24), crc32(png.subarray(12, 24)));
});

test("single playback updates the WebP ANIM count and leaves ordinary images intact", async () => {
  const {playStickerOnce} = await import("../accounts/sticker-playback.mjs");
  const webp = Buffer.from("524946461200000057454250414e494d06000000aabbccdd0000", "hex");
  assert.deepEqual(playStickerOnce(webp, "image/webp"), Buffer.from("524946461200000057454250414e494d06000000aabbccdd0100", "hex"));
  const png = Buffer.from("89504e470d0a1a0a000000004944415400000000", "hex");
  assert.deepEqual(playStickerOnce(Buffer.from(png), "image/png"), png);
});
