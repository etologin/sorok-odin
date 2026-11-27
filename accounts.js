"use strict";
const RoomAccounts = (() => {
  const service = document.querySelector('meta[name="accounts-endpoint"]')?.content.trim();
  const key = "41-account-session";
  let profile = null, token;
  try {token = localStorage.getItem(key);} catch {}

  function save(next) {
    token = next;
    try {
      if (token) localStorage.setItem(key, token);
      else localStorage.removeItem(key);
    } catch {}
  }

  async function call(path, body, authenticated = true) {
    if (!service) throw new Error("Аккаунты пока недоступны.");
    const headers = {};
    if (authenticated && token) headers.Authorization = "Bearer " + token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const response = await fetch(service + path, {
        method:body === undefined ? "GET" : "POST", headers, body:JSON.stringify(body),
        credentials:"omit", cache:"no-store", signal:controller.signal
      });
      const payload = await response.json().catch(() => null);
      if (response.ok && payload) return payload;
      const error = new Error(payload?.error || "Сервис аккаунтов временно недоступен.");
      error.status = response.status;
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
    const session = token;
    try {
      const {profile:current} = await call("/me");
      if (token === session) profile = current;
    } catch (error) {
      if (error.status === 401 && token === session) {save(null); profile = null;}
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
    async leaders() {return (await call("/leaders", undefined, false)).players;},
    async tables() {return (await call("/tables", undefined, false)).tables;},
    publishTable(body) {return call("/tables", body, false);},
    closeTable(room, key) {return call("/tables/close", {room, key}, false);},
    async ticket(room) {return (await call("/ticket", {room})).ticket;},
    createMatch(body) {return call("/matches", body);},
    match(id, watch) {return call("/matches/" + id, undefined, !watch);},
    move(id, body) {return call("/matches/" + id, body);},
    async seat(id, ticket) {return (await call("/matches/" + id + "/seat", {ticket})).seat;}
  };
})();
