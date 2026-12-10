import {createServer, STATUS_CODES} from "node:http";
import {isIP} from "node:net";
import {timingSafeEqual} from "node:crypto";
import {pipeline} from "node:stream/promises";
import {WebSocketServer} from "ws";
import worker, {GameStream, gameStreamScope} from "../worker.mjs";
import {openDatabase} from "./database.mjs";
import {connectGateway} from "./gateway.mjs";

// The Cloudflare and Node runtimes expose the same comparison in different APIs.
if (!crypto.subtle.timingSafeEqual) {
  crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const {SOROK_DB, SOROK_PORT = "8741", SOROK_TRUST_PROXY, GAME_ORIGIN = "https://etologin.github.io",
  SOROK_GATEWAY_URL, SOROK_GATEWAY_KEY} = process.env;
const gateway = SOROK_GATEWAY_URL ? connectGateway(SOROK_GATEWAY_URL, SOROK_GATEWAY_KEY, GAME_ORIGIN) : null;
const DB = gateway ? null : openDatabase(SOROK_DB);
const streams = new Map();
const sockets = new WebSocketServer({noServer:true, maxPayload:12_288});
const context = {waitUntil: promise => promise.catch(console.error)};

function createRateLimiter(limit) {
  const counts = new Map();
  let minute = -1;
  return {limit({key}) {
    const current = Math.floor(Date.now() / 60_000);
    if (minute !== current) {
      minute = current;
      counts.clear();
    }
    const count = counts.get(key) ?? 0;
    if (count >= limit || counts.size >= 8192 && !count) return {success:false};
    counts.set(key, count + 1);
    return {success:true};
  }};
}

const env = {DB, GAME_ORIGIN, AUTH_LIMIT:createRateLimiter(12), ROOM_LIMIT:createRateLimiter(20),
  VAPID_PUBLIC_KEY:process.env.VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY:process.env.VAPID_PRIVATE_KEY,
  GAME_STREAM:{getByName:scope => ({async fetch(_url, options) {
    streams.get(scope)?.stream.notify(options.body);
    return new Response(null, {status:204});
  }})}};

function sourceIp(request) {
  const forwarded = SOROK_TRUST_PROXY === "1" && request.headers["x-forwarded-for"]?.split(",").at(-1).trim();
  return isIP(forwarded || "") ? forwarded : request.socket.remoteAddress;
}

async function bodyOf(request, pathname) {
  const limit = pathname === "/stickers" ? 10_000_000 : 8192;
  if (Number(request.headers["content-length"]) > limit) return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({destroyOnReturn:false})) {
    bytes += chunk.length;
    if (bytes > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const server = createServer({headersTimeout:10_000, requestTimeout:30_000}, async (request, reply) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/health") {
      const ok = !gateway || gateway.connected;
      reply.writeHead(ok ? 200 : 503, {"Cache-Control":"no-store", "Content-Type":"application/json"}).end(JSON.stringify({ok}));
      return;
    }
    const headers = new Headers(request.headers);
    if (headers.get("Origin") !== GAME_ORIGIN) {reply.writeHead(403).end();return;}
    headers.delete("cf-connecting-ip");
    headers.set("CF-Connecting-IP", sourceIp(request));
    const input = {method:request.method, headers};
    if (request.method === "POST") {
      input.body = await bodyOf(request, url.pathname);
      if (input.body === null) {
        reply.writeHead(413, {"Access-Control-Allow-Origin":GAME_ORIGIN, "Content-Type":"application/json", Connection:"close"});
        reply.end(JSON.stringify({error:"Слишком большой запрос."}));
        return;
      }
    }
    if (gateway) {
      reply.setHeader("Access-Control-Allow-Origin", GAME_ORIGIN);
      reply.setHeader("Vary", "Origin");
      reply.setHeader("Cache-Control", "no-store");
      if (request.method === "OPTIONS") {
        reply.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        reply.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        reply.setHeader("Access-Control-Max-Age", "600");
        reply.writeHead(204).end();
        return;
      }
      const result = await gateway.request(url.pathname + url.search, request.method, headers, input.body);
      if (result?.type) reply.setHeader("Content-Type", result.type);
      if (result?.cache) reply.setHeader("Cache-Control", result.cache);
      if (result) reply.writeHead(result.status).end(Buffer.from(result.data, "base64"));
      else reply.writeHead(503, {"Content-Type":"application/json"}).end(JSON.stringify({error:"Резервный сервер временно недоступен."}));
      return;
    }
    const response = await worker.fetch(new Request(url,input), env, context);
    reply.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(response.body, reply);
    else reply.end();
  } catch (error) {
    if (error.code !== "ECONNRESET" && error.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error(error.message);
    if (!reply.headersSent) reply.writeHead(500);
    reply.end();
  }
});

server.on("upgrade", async (request, socket, head) => {
  const reject = status => socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n\r\n`);
  if (request.headers.origin !== GAME_ORIGIN) {reject(403); return;}
  if (gateway) {reject(503);return;}
  try {
    const scope = gameStreamScope(new URL(request.url, "http://127.0.0.1").pathname);
    if (!scope) {reject(404); return;}
    const members = new Set();
    const entry = streams.get(scope) ?? {members, stream:new GameStream({getWebSockets:() => [...members]}, env)};
    const status = await entry.stream.upgradeStatus(scope);
    if (status !== 101) {reject(status); return;}
    if (socket.destroyed) return;
    const active = streams.get(scope) ?? entry;
    if (active.members.size >= 48 || sockets.clients.size >= 256) {reject(429); return;}
    sockets.handleUpgrade(request, socket, head, client => {
      const ip = sourceIp(request);
      client.deserializeAttachment = () => ({scope, ip});
      client.alive = true;
      streams.set(scope, active);
      active.members.add(client);
      client.on("pong", () => {client.alive = true;});
      client.on("error", () => client.terminate());
      client.on("close", () => {
        active.members.delete(client);
        if (!active.members.size) streams.delete(scope);
      });
      client.on("message", (data, binary) => {
        active.stream.webSocketMessage(client, binary ? data : data.toString()).catch(() => client.close(1011));
      });
    });
  } catch {reject(500);}
});

setInterval(() => {
  for (const client of sockets.clients) {
    if (!client.alive) client.terminate();
    else {client.alive = false; client.ping();}
  }
}, 30_000).unref();

server.listen(Number(SOROK_PORT), "127.0.0.1", () => console.log(`Game server listening on 127.0.0.1:${SOROK_PORT}`));
