"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {crc32} = require("node:zlib");

const gifHeader = Buffer.from("47494638396101000100800000000000ff0000", "hex");
const gifImage = Buffer.from("2c0000000001000100000202440100", "hex");
const gifControl = delay => Buffer.of(0x21, 0xf9, 4, 0, delay & 255, delay >>> 8, 0, 0);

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

test("GIF duration includes every displayed image with its own delay, including the last", async () => {
  const {prepareStickerPlayback} = await import("../accounts/sticker-playback.mjs");
  const comment = Buffer.from([0x21, 0xfe, 5, 0x2c, 0x21, 0xf9, 0x3b, 0, 0]);
  const gif = Buffer.concat([gifHeader, gifControl(1), gifImage, gifControl(32), comment, gifImage,
    gifImage, gifControl(700), gifImage, Buffer.of(0x3b)]);
  assert.equal(prepareStickerPlayback(gif, "image/gif").durationMs, 100 + 320 + 100 + 7000);
  assert.equal(prepareStickerPlayback(Buffer.concat([gifHeader, gifImage, Buffer.of(0x3b)]), "image/gif").durationMs, 0);
});

test("APNG duration follows fractional delays and frame controls on both sides of IDAT", async () => {
  const {prepareStickerPlayback} = await import("../accounts/sticker-playback.mjs");
  function chunk(type, payload) {
    const buffer = Buffer.alloc(12 + payload.length);
    buffer.writeUInt32BE(payload.length);
    buffer.write(type, 4);
    payload.copy(buffer, 8);
    buffer.writeUInt32BE(crc32(buffer.subarray(4, buffer.length - 4)), buffer.length - 4);
    return buffer;
  }
  function control(numerator, denominator) {
    const frame = Buffer.alloc(26);
    frame.writeUInt16BE(numerator, 20);
    frame.writeUInt16BE(denominator, 22);
    return chunk("fcTL", frame);
  }
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("acTL", Buffer.alloc(8)),
    control(1, 3), chunk("IDAT", Buffer.alloc(8)), control(225, 0), chunk("fdAT", Buffer.alloc(8)),
    control(0, 100), chunk("IEND", Buffer.alloc(0))]);
  assert.equal(prepareStickerPlayback(png, "image/png").durationMs, Math.ceil(1000 / 3 + 2250 + 100));
});

test("animated WebP duration uses the complete little-endian 24-bit frame delay across padded chunks", async () => {
  const {prepareStickerPlayback} = await import("../accounts/sticker-playback.mjs");
  function chunk(type, payload) {
    const buffer = Buffer.alloc(8 + payload.length + (payload.length & 1));
    buffer.write(type);
    buffer.writeUInt32LE(payload.length, 4);
    payload.copy(buffer, 8);
    return buffer;
  }
  function frame(duration) {
    const payload = Buffer.alloc(16);
    payload.writeUIntLE(duration, 12, 3);
    return chunk("ANMF", payload);
  }
  const webp = Buffer.concat([Buffer.from("RIFF0000WEBP"), chunk("ANIM", Buffer.alloc(6)),
    frame(0), chunk("EXIF", Buffer.alloc(3)), frame(0x12345), frame(25)]);
  webp.writeUInt32LE(webp.length - 8, 4);
  assert.equal(prepareStickerPlayback(webp, "image/webp").durationMs, 100 + 0x12345 + 25);
});

test("the public one-shot response exposes full animation duration for old inline and chunked stickers", async () => {
  const {stickerImage} = await import("../accounts/stickers.mjs");
  const gif = Buffer.concat([gifHeader, gifControl(25), gifImage, gifControl(900), gifImage, Buffer.of(0x3b)]);
  for (const inline of [true, false]) {
    const sticker = {mime:"image/gif", bytes:gif.length, image:inline ? gif.toString("base64") : ""};
    const chunks = [gif.subarray(0, 23), gif.subarray(23)].map(bytes => ({data:bytes.toString("base64")}));
    const db = {prepare:() => ({bind:() => ({first:async () => sticker, all:async () => ({results:chunks})})})};
    const response = await stickerImage(db, "stored-id", true);
    assert.equal(response.headers.get("X-Sticker-Duration-Ms"), "9250");
    assert.equal(response.headers.get("Access-Control-Expose-Headers"), "X-Sticker-Duration-Ms");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), gif);
    const normal = await stickerImage(db, "stored-id");
    assert.equal(normal.headers.has("X-Sticker-Duration-Ms"), false);
    assert.deepEqual(Buffer.from(await normal.arrayBuffer()), gif);
  }
});
