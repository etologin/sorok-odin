"use strict";
const RoomAccounts = (() => {
  const service = document.querySelector('meta[name="accounts-endpoint"]')?.content.trim();
  const reserve = document.querySelector('meta[name="accounts-reserve"]')?.content.trim();
  const key = "41-account-session";
  const isStickerId = id => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
  const streams = new Map();
  let profile = null, token, profileRevision = 0, primaryRetryAt = 0;
  const currentService = () => reserve && Date.now() < primaryRetryAt ? reserve : service;
  try {token = localStorage.getItem(key);} catch {}

  function save(next) {
    token = next;
    try {
      if (token) localStorage.setItem(key, token);
      else localStorage.removeItem(key);
    } catch {}
  }

  function clearSession(session) {
    if (token !== session) return;
    save(null);
    profile = null;
  }

  function apiError(status, payload) {
    const error = new Error(payload?.error || "Сервис аккаунтов временно недоступен.");
    error.status = status;
    error.code = payload?.code;
    if (Number.isFinite(payload?.retryAt)) error.retryAt = payload.retryAt;
    return error;
  }

  function gameStream(path, changed) {
    if (!service || typeof WebSocket !== "function") return null;
    streams.get(path)?.close();
    const url = new URL(service + "/stream" + path);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const pending = new Map();
    let socket, timer, handshake, failures = 0, sequence = 0, stopped = false;

    function connect() {
      if (stopped || socket || document.hidden || navigator.onLine === false) return;
      clearTimeout(timer);
      if (currentService() !== service) {
        timer = setTimeout(connect, primaryRetryAt - Date.now() + Math.random() * 1000);
        return;
      }
      const next = socket = new WebSocket(url);
      let opened = false;
      handshake = setTimeout(() => next.close(), 5000);
      next.onopen = () => {
        clearTimeout(handshake);
        opened = true;
        failures = 0;
        primaryRetryAt = 0;
        changed(null);
      };
      next.onmessage = ({data}) => {
        let message;
        try {message = JSON.parse(data);} catch {return;}
        if (message.changed) changed(message.changed);
        else pending.get(message.id)?.finish(message.status, message.payload);
      };
      next.onclose = () => {
        if (next !== socket) return;
        socket = null;
        clearTimeout(handshake);
        for (const request of pending.values()) request.finish(503);
        if (!stopped) {
          timer = setTimeout(connect, Math.min(60000, 2000 * 2 ** failures++) + Math.random() * 1000);
          if (opened) changed(null);
        }
      };
    }

    const stream = {
      get connected() {return socket?.readyState === WebSocket.OPEN;},
      request(path, body, token, timeout) {
        return new Promise((resolve, reject) => {
          const id = ++sequence;
          const deadline = setTimeout(() => {finish(503); socket?.close();}, timeout ?? 8000);
          function finish(status, payload) {
            clearTimeout(deadline);
            pending.delete(id);
            if (status >= 200 && status < 300) resolve(payload);
            else reject(apiError(status, payload));
          }
          pending.set(id, {finish});
          try {socket.send(JSON.stringify({id, path, body, token}));} catch {finish(503);}
        });
      },
      close() {
        stopped = true;
        clearTimeout(timer);
        clearTimeout(handshake);
        document.removeEventListener("visibilitychange", connect);
        window.removeEventListener("online", connect);
        socket?.close();
        for (const request of pending.values()) request.finish(503);
        if (streams.get(path) === stream) streams.delete(path);
      }
    };
    streams.set(path, stream);
    document.addEventListener("visibilitychange", connect);
    window.addEventListener("online", connect);
    connect();
    return stream;
  }

  async function httpCall(base, path, body, authenticated, options) {
    const headers = {};
    if (authenticated && token) headers.Authorization = "Bearer " + token;
    const file = body instanceof Blob;
    if (body !== undefined) headers["Content-Type"] = file ? "application/octet-stream" : "application/json";
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeout ?? 8000);
    try {
      const response = await fetch(base + path, {
        method:options.method ?? (body === undefined ? "GET" : "POST"), headers, body:file ? body : JSON.stringify(body),
        credentials:"omit", cache:"no-store", signal:controller.signal, keepalive:options.keepalive
      });
      const payload = await response.json().catch(() => null);
      if (response.ok && payload) return payload;
      const error = apiError(response.status, payload);
      error.unavailable = response.status >= 500 || !payload && (response.ok || response.status === 429);
      throw error;
    } catch (error) {
      if (error.status) throw error;
      const failure = new Error("Связь с сервисом аккаунтов прервалась. Попробуй ещё раз.");
      failure.unavailable = true;
      throw failure;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function call(path, body, authenticated = true, options = {}) {
    if (!service) throw new Error("Аккаунты пока недоступны.");
    const replayable = (options.method ?? (body === undefined ? "GET" : "POST")) === "GET" ||
      path === "/login" || /^\/rooms\/\d{6}\/notifications$/.test(path) ||
      path.startsWith("/rooms/") && ["create", "join", "sync"].includes(body?.kind);
    const stream = streams.get(options.stream ?? path);
    if (stream?.connected && body?.kind !== "create") {
      try {return await stream.request(path, body, authenticated ? token : undefined, options.timeout);}
      catch (error) {if (!reserve || !replayable || error.status < 500) throw error;}
    }
    const first = currentService();
    try {return await httpCall(first, path, body, authenticated, options);}
    catch (error) {
      if (!reserve || !error.unavailable || navigator.onLine === false) throw error;
      const second = first === service ? reserve : service;
      primaryRetryAt = first === service ? Date.now() + 60_000 : 0;
      if (!replayable) throw error;
      try {return await httpCall(second, path, body, authenticated, options);}
      catch (failure) {
        if (second === service && failure.unavailable) primaryRetryAt = Date.now() + 60_000;
        throw failure;
      }
    }
  }

  async function refresh() {
    if (!token) return null;
    const session = token, revision = profileRevision;
    try {
      const {profile:current} = await call("/me");
      if (token === session && revision === profileRevision) profile = current;
    } catch (error) {
      if (error.status === 401) clearSession(session);
      else throw error;
    }
    return profile;
  }

  return {
    enabled:Boolean(service),
    gameStream,
    get profile() {return profile;},
    get signedIn() {return Boolean(token);},
    refresh,
    async signIn(login, password, register) {
      const result = await call(register ? "/register" : "/login", {login, password}, false);
      save(result.token);
      profile = result.profile;
    },
    async signOut() {
      try {await call("/logout", {});} catch (error) {if (error.status !== 401) throw error;}
      save(null);
      profile = null;
    },
    async saveProfile(name, avatar) {
      const session = token;
      const {profile:updated} = await call("/me", {name, avatar});
      if (token === session) {profile = updated; profileRevision++;}
      return updated;
    },
    async leaders() {return (await call("/leaders", undefined, false)).players;},
    async playerProfile(id) {return (await call("/players/" + encodeURIComponent(id), undefined, false)).profile;},
    matchHistory(after, playerId) {
      const path = playerId ? "/players/" + encodeURIComponent(playerId) + "/matches" : "/me/matches";
      return call(path + (after ? "?after=" + encodeURIComponent(after) : ""), undefined, !playerId);
    },
    statistics() {return call("/statistics", undefined, false);},
    async tournamentLeaders() {return (await call("/tournaments/leaders", undefined, false)).players;},
    async tournaments(mine = false) {
      return (await call("/tournaments?view=current" + (mine ? "&scope=mine" : ""), undefined, mine)).tournaments;
    },
    tournamentHistory(after, mine = false) {
      const params = new URLSearchParams();
      if (after) params.set("after", after);
      if (mine) params.set("scope", "mine");
      const query = params.toString();
      return call("/tournaments/history" + (query ? "?" + query : ""), undefined, mine);
    },
    tournament(id) {return call("/tournaments/" + id);},
    createTournament(body) {return call("/tournaments", body);},
    changeTournament(id, body) {return call("/tournaments/" + id, body);},
    isStickerId,
    stickerUrl(id) {return service && isStickerId(id) ? currentService() + "/stickers/" + id + "/image" : "";},
    async stickers() {return (await call("/stickers")).stickers;},
    async saveSticker(file) {
      const name = file.name.replace(/\.[^.]+$/, "").slice(0,32);
      return (await call("/stickers?name=" + encodeURIComponent(name), file, true, {timeout:120000})).sticker;
    },
    removeSticker(id) {return call("/stickers/" + id, undefined, true, {method:"DELETE"});},
    async tables() {return (await call("/tables?server=1", undefined, false)).tables;},
    notificationKey() {return call("/notifications/key", undefined, false);},
    roomNotifications(room, body) {return call("/rooms/" + room + "/notifications", body, false);},
    async room(room, body, keepalive = false) {
      const path = "/rooms/" + room;
      const authenticated = ["create", "join", "account", "substitute-offer", "substitute-answer"].includes(body.kind);
      const session = token;
      try {return await call(path, body, authenticated, {keepalive});}
      catch (error) {
        if (!authenticated || !session || error.status !== 401) throw error;
        clearSession(session);
        return call(path, body, authenticated, {keepalive});
      }
    },
    async table(room) {return (await call("/tables/" + room, undefined, false)).table;},
    publishTable(body) {return call("/tables", body, false, {keepalive:true});},
    closeTable(room, key) {return call("/tables/close", {room, key}, false);},
    async ticket(room) {return (await call("/ticket", {room})).ticket;},
    createMatch(body) {return call("/matches", body);},
    match(id, watch, room) {return call("/matches/" + id, undefined, !watch, {stream:room ? "/rooms/" + room : undefined});},
    move(id, body, room) {return call("/matches/" + id, body, true, {stream:room ? "/rooms/" + room : undefined});},
    async seat(id, ticket) {return (await call("/matches/" + id + "/seat", {ticket})).seat;}
  };
})();
