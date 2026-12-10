"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../stickers.js"), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));

function browser(t) {
  t.mock.timers.enable({apis:["setTimeout", "Date"]});
  const document = new EventTarget();
  const requests = [];
  let Sticker;
  vm.runInNewContext(source, {
    RoomAccounts:{}, HTMLElement:EventTarget, customElements:{define(name, element) {Sticker = element;}},
    document, AbortController, Event, URL, Blob, queueMicrotask, setTimeout, clearTimeout,
    performance:{now:Date.now}, requestAnimationFrame:cb => setTimeout(cb, 16), cancelAnimationFrame:clearTimeout,
    fetch(url, {signal}) {
      const request = Promise.withResolvers();
      requests.push({...request, signal});
      return request.promise;
    }
  });
  const node = new Sticker();
  const decoded = Promise.withResolvers();
  const image = {dataset:{playOnce:"https://game.test/sticker"}, decode:() => decoded.promise};
  node.querySelector = () => image;
  node.dataset = {};
  node.isConnected = true;
  let ends = 0;
  node.addEventListener("sticker-playback-ended", () => ends++);
  return {node, document, image, decoded, requests, ends:() => ends, tick:ms => t.mock.timers.tick(ms)};
}

test("long stickers finish after downloading, decoding and their full visible playback time", async t => {
  const {node, document, image, decoded, requests, ends, tick} = browser(t);
  const playing = node.connectedCallback();
  await settle();
  tick(15000);
  assert.equal(ends(), 0);
  requests[0].resolve(new Response(new Uint8Array(3), {headers:{"X-Sticker-Duration-Ms":"8500"}}));
  await settle();
  assert.ok(image.src.startsWith("blob:"));
  tick(15000);
  assert.equal(ends(), 0);
  decoded.resolve();
  await settle();
  tick(16); tick(16); tick(2000);
  node.disconnectedCallback();
  await node.connectedCallback();
  assert.equal(requests.length, 1);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  tick(30000);
  assert.equal(ends(), 0);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  tick(16); tick(16); tick(6849);
  await settle();
  assert.equal(ends(), 0);
  tick(1);
  await playing;
  assert.equal(ends(), 1);
  node.isConnected = false;
  node.disconnectedCallback();
  await settle();
});

test("a departed sticker cancels its load and a failed send releases its own slot", async t => {
  const {node, requests, ends} = browser(t);
  const first = node.connectedCallback();
  await settle();
  node.isConnected = false;
  node.disconnectedCallback();
  await settle();
  assert.ok(requests[0].signal.aborted);
  requests[0].reject(new Error("left table"));
  await first;
  assert.equal(ends(), 0);
  node.isConnected = true;
  const second = node.connectedCallback();
  await settle();
  requests[1].resolve(new Response(null, {status:404}));
  await second;
  assert.equal(ends(), 1);
});
