"use strict";

const test = require("node:test"), assert = require("node:assert/strict");
const {readFileSync} = require("node:fs"), vm = require("node:vm");
const {join} = require("node:path");
const scope = "https://table.example/41/";
const source = name => readFileSync(join(__dirname, "..", name),"utf8");
const cacheKey = scope + ".push-binding";

function storage() {
  const items = new Map();
  const cache = {
    async match(key) {return items.get(key)?.clone();},
    async put(key, value) {items.set(key, value);},
    async delete(key) {return items.delete(key);}
  };
  return {open:async () => cache};
}
function pageFixture(timers = {setTimeout,clearTimeout}) {
  const calls = [], preferences = new Map(), caches = storage(), win = new EventTarget();
  const navigator = {userAgent:"Chrome", serviceWorker:new EventTarget()};
  const endpoint = "https://push.example/123";
  let subscription = null, prompts = 0;
  const Notification = {permission:"default", async requestPermission() {
    prompts++;
    return this.permission = "granted";
  }};
  const registration = {pushManager:{
    async getSubscription() {return subscription;},
    async subscribe(options) {
      assert.equal(options.userVisibleOnly,true);
      assert.equal(options.applicationServerKey.length,65);
      subscription = {endpoint, toJSON:() => ({endpoint,keys:{auth:"a",p256dh:"b"}}),
        async unsubscribe() {subscription = null; return true;}};
      return subscription;
    }
  },getNotifications:async () => []};
  Object.assign(navigator.serviceWorker,{register:async () => registration,ready:Promise.resolve(registration)});
  Object.assign(win,{isSecureContext:true,caches,PushManager:{},Notification});
  const document = new EventTarget();
  document.querySelector = () => ({content:"https://api.example"});
  const localStorage = {getItem:key => preferences.get(key),setItem:(k,v) => preferences.set(k,v)};
  const api = {notificationKey:async () => ({publicKey:Buffer.alloc(65,7).toString("base64url")}),
    roomNotifications:async (code,body) => {calls.push({code,...body}); return {ok:true};}};
  const context = vm.createContext({window:win,localStorage,navigator,Notification,document,location:{href:scope},
    URL,Event,RoomAccounts:api,caches,Response,atob,Uint8Array,...timers});
  const client = vm.runInContext(source("table-notifications.js") + "\nTableNotifications",context);
  async function idle() {
    for (let i = 0; i < 30 && client.status().busy; i++) await new Promise(resolve=>setImmediate(resolve));
    assert.equal(client.status().busy,false);
  }
  return {client, calls, api, caches, idle, Notification, preferences, registration, get prompts() {return prompts;},
    get sub() {return subscription;}};
}
test("push is opt-in, binds the current seat token once, follows another room and unsubscribes",async () => {
  const f = pageFixture(), {client,calls} = f;
  client.bind("123456","old-token"); client.bind("123456","old-token");
  assert.equal(calls.length,0);
  assert.equal(f.prompts,0);
  await client.toggle();
  assert.equal(client.status().enabled,true); assert.equal(f.prompts,1);
  assert.deepEqual(calls.map(c=>[c.code,c.token,c.enabled]),[["123456","old-token",true]]);
  assert.equal(calls[0].subscription.endpoint,f.sub.endpoint);
  const cache=await f.caches.open();
  assert.equal((await (await cache.match(cacheKey)).json()).room,"123456");
  client.bind("123456","old-token");
  client.bind("654321","new-token"); await f.idle();
  assert.deepEqual(calls.map(c=>[c.code,c.enabled]),[["123456",true],["654321",true]]);
  assert.equal((await (await cache.match(cacheKey)).json()).token,"new-token");
  await client.toggle();
  assert.equal(client.status().enabled,false); assert.equal(f.sub,null);
  assert.equal(await cache.match(cacheKey),undefined);
  assert.equal(calls.at(-1).code,"654321"); assert.equal(calls.at(-1).enabled,false);
});
test("leaving during subscription does not reactivate a departed room",async () => {
  const {client, api, idle} = pageFixture();
  let release, started;
  const arrival = new Promise(resolve => {started = resolve;});
  const requests = [];
  api.roomNotifications = async (room, payload) => {
    requests.push(payload.enabled);
    if (payload.enabled) {started(); await new Promise(resolve => {release = resolve;});}
  };
  client.bind("123456","token");
  const pending = client.toggle();
  await arrival;
  client.unbind();
  release(); await pending; await idle();
  assert.deepEqual(requests,[true,false]);
  assert.equal(client.status().enabled,false);
});
test("a denied permission neither prompts on bind nor registers the table",async () => {
  const f=pageFixture();
  f.Notification.permission="denied";
  f.client.bind("123456","token");
  await f.client.toggle();
  assert.equal(f.client.status().available,false);
  assert.match(f.client.status().message,/настройках сайта/);
  assert.equal(f.prompts,0);assert.equal(f.calls.length,0);
});
test("a slow browser provider releases the UI and a retry reuses the same subscription request",async () => {
  const f=pageFixture({setTimeout:(fn,ms) => setTimeout(fn,ms===30000?15:ms),clearTimeout});
  const manager=f.registration.pushManager, subscribe=manager.subscribe;
  let calls=0, finish;
  manager.subscribe=async options=>{calls++; await new Promise(r=>{finish=r;}); return subscribe(options);};
  f.client.bind("123456","token");
  const registration=f.client.toggle();
  assert.match(f.client.status().message,/Настраиваем/);
  await registration;
  assert.equal(f.client.status().busy,false); assert.match(f.client.status().message,/долго отвечает/);
  assert.equal(f.calls.length,0);
  const retry=f.client.toggle();
  finish(); await retry;
  assert.equal(calls,1);assert.equal(f.client.status().enabled,true);assert.equal(f.calls.length,1);
});

function workerFixture() {
  const listeners = {}, notifications = [], list=[], opened=[], caches = storage();
  const self = {addEventListener:(name,fn) => {listeners[name]=fn;},registration:{scope,
    async getNotifications(query) {return notifications.filter(n=>!n.closed && n.tag===query.tag);},
    async showNotification(title,options) {notifications.push({...options,title,close(){this.closed=true;}});}
  },clients:{matchAll:async () => list,openWindow:async href => {opened.push(href);}}};
  vm.runInNewContext(source("notification-sw.js"),{self,URL,caches,Response,setTimeout,clearTimeout,MessageChannel});
  function dispatch(type, data) {
    let result;
    listeners[type]({...data,waitUntil:work => {result = work;}});
    return result;
  }
  function client(room,visibilityState) {
    const c={url:scope,visibilityState,postMessage:(_,ports) => {ports[0].postMessage({room});},
      async focus(){this.focused=true;}};
    list.push(c);
    return c;
  }
  return {notifications,opened,client,
    async bind(room){await (await caches.open()).put(cacheKey,new Response(JSON.stringify({room})));},
    push:(room,kind,id) => dispatch("push",{data:{json:() => ({room,kind,id,at:Date.now()})}}),
    click:notice => dispatch("notificationclick",{notification:notice})};
}
test("a hidden or closed table receives a push and a click reopens the correct game URL",async () => {
  const w=workerFixture(); await w.bind("123456");
  w.client("654321","visible");
  await w.push("123456","resumed","id-1");
  assert.equal(w.notifications[0].body,"Перекур закончился. Игра продолжается.");
  assert.equal(w.notifications[0].silent,false);
  await w.push("123456","resumed","id-1");
  assert.equal(w.notifications.length,1);
  await w.click(w.notifications[0]);
  assert.deepEqual(w.opened,[scope+"?room=123456&notice=1"]);
  await w.push("654321","full","id-2"); await w.push("../unsafe","full","id-3");
  assert.equal(w.notifications.length,1);
});
test("only a visible tab actually at the same table dismisses the quiet foreground notification",async () => {
  const w=workerFixture(); await w.bind("123456");
  const same=w.client("123456","visible");
  await w.push("123456","started","id-4");
  assert.match(w.notifications[0].body,/Игра началась/);
  assert.equal(w.notifications[0].silent,true); assert.equal(w.notifications[0].closed,true);
  same.visibilityState="hidden";
  await w.push("123456","full","id-5"); await w.click(w.notifications[1]);
  assert.equal(same.focused,true); assert.equal(w.opened.length,0);
});
