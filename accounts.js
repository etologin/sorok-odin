"use strict";
const RoomAccounts = (() => {
  const service = document.querySelector('meta[name="accounts-endpoint"]')?.content.trim();
  const key = "41-account-session";
  const isStickerId = id => typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
  let profile = null, token, profileRevision = 0;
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

  async function call(path, body, authenticated = true, options = {}) {
    if (!service) throw new Error("Аккаунты пока недоступны.");
    const headers = {};
    if (authenticated && token) headers.Authorization = "Bearer " + token;
    const file = body instanceof Blob;
    if (body !== undefined) headers["Content-Type"] = file ? "application/octet-stream" : "application/json";
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeout ?? 8000);
    try {
      const response = await fetch(service + path, {
        method:options.method ?? (body === undefined ? "GET" : "POST"), headers, body:file ? body : JSON.stringify(body),
        credentials:"omit", cache:"no-store", signal:controller.signal, keepalive:options.keepalive
      });
      const payload = await response.json().catch(() => null);
      if (response.ok && payload) return payload;
      const error = new Error(payload?.error || "Сервис аккаунтов временно недоступен.");
      error.status = response.status;
      error.code = payload?.code;
      throw error;
    } catch (error) {
      if (error.status) throw error;
      throw new Error("Связь с сервисом аккаунтов прервалась. Попробуй ещё раз.");
    } finally {
      clearTimeout(timeout);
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
    stickerUrl(id) {return service && isStickerId(id) ? service + "/stickers/" + id + "/image" : "";},
    async stickers() {return (await call("/stickers")).stickers;},
    async saveSticker(file) {
      const name = file.name.replace(/\.[^.]+$/, "").slice(0,32);
      return (await call("/stickers?name=" + encodeURIComponent(name), file, true, {timeout:120000})).sticker;
    },
    removeSticker(id) {return call("/stickers/" + id, undefined, true, {method:"DELETE"});},
    async tables() {return (await call("/tables?server=1", undefined, false)).tables;},
    async room(room, body, keepalive = false) {
      const path = "/rooms/" + room;
      const authenticated = ["create", "join", "account"].includes(body.kind);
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
    match(id, watch) {return call("/matches/" + id, undefined, !watch);},
    move(id, body) {return call("/matches/" + id, body);},
    async seat(id, ticket) {return (await call("/matches/" + id + "/seat", {ticket})).seat;}
  };
})();
