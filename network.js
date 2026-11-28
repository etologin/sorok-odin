"use strict";
const RoomNetwork = (() => {
  const prefix = "sorok-odin-etologin-v2-";
  const dialTimeout = 12000;
  const heartbeatInterval = 4500;
  const heartbeatTimeout = 45000;
  const directServers = [
    {urls: "stun:stun.l.google.com:19302"},
    {urls: "stun:stun.cloudflare.com:3478"}
  ];
  const iceConfig = {iceServers: directServers};
  const relayEndpoint = document.querySelector('meta[name="turn-endpoint"]')?.content.trim();
  let relayExpiresAt = 0, refreshAfter = 0, relayRequest;

  async function prepareIce() {
    if (!relayEndpoint) return;
    const now = Date.now();
    if (now >= relayExpiresAt) iceConfig.iceServers = directServers;
    if (now < refreshAfter) return;
    relayRequest ??= (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        const response = await fetch(relayEndpoint, {
          method:"POST", credentials:"omit", cache:"no-store", signal:controller.signal
        });
        if (!response.ok) throw new Error("TURN service unavailable");
        const {iceServers, expiresIn} = await response.json();
        const relay = iceServers.flatMap(server => {
          const urls = [server?.urls].flat().filter(url => typeof url === "string" && /^turns?:/.test(url));
          return urls.length && typeof server.username === "string" && server.username
            && typeof server.credential === "string" && server.credential
            ? [{urls, username:server.username, credential:server.credential}] : [];
        });
        if (!relay.length || !Number.isFinite(expiresIn) || expiresIn <= 0) throw new Error("Invalid TURN response");
        const lifetime = expiresIn * 1000;
        relayExpiresAt = Date.now() + lifetime;
        refreshAfter = relayExpiresAt - Math.min(10 * 60 * 1000, lifetime / 10);
        iceConfig.iceServers = [...directServers, ...relay];
      } catch {
        // Keep valid credentials during an issuer outage, or use direct connection.
        refreshAfter = Date.now() + 30000;
      } finally {
        clearTimeout(timeout);
      }
    })();
    await relayRequest;
    relayRequest = null;
  }
  function makePeer(id) {
    return new window.Peer(id, {secure: true, config:iceConfig});
  }

  // Data channels can remain marked open after a phone loses its network.
  function watch(connection, onMessage, onLost) {
    let lastSeen = Date.now(), timer, probeTimer, stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearTimeout(probeTimer);
      connection.close();
    }
    function lost() {
      if (stopped) return;
      stop();
      onLost();
    }
    function send(message) {
      if (stopped || !connection.open) return false;
      try {
        connection.send(message);
        return true;
      } catch {
        lost();
        return false;
      }
    }
    connection.on("data", message => {
      if (stopped || !message || typeof message !== "object") return;
      lastSeen = Date.now();
      clearTimeout(probeTimer);
      if (message.kind === "ping") send({kind: "pong"});
      else if (message.kind !== "pong") onMessage(message);
    });
    connection.on("error", lost);
    connection.on("close", lost);
    timer = setInterval(() => {
      if (!document.hidden && Date.now() - lastSeen > heartbeatTimeout) lost();
      else send({kind: "ping"});
    }, heartbeatInterval);
    function probe() {
      if (!send({kind:"ping"})) {lost(); return;}
      clearTimeout(probeTimer);
      probeTimer = setTimeout(() => {if (!document.hidden) lost();}, 5500);
    }
    return {send, stop, probe};
  }

  function host(code, events, returning) {
    let peer, peerId, retry, deadline, opened = false, opening = false, stopped = false;
    const transient = ["network", "server-error", "socket-error", "socket-closed"];
    function ready(id) {
      clearTimeout(deadline);
      clearTimeout(retry);
      opened = true;
      peerId = id;
      events.ready();
    }
    function signalLost() {
      if ((!opened && !returning) || stopped || retry || !peer) return;
      events.status("Связь с сервером комнат восстанавливается…");
      retry = setTimeout(() => {
        retry = null;
        if (stopped) return;
        if (peer.destroyed) open();
        else if (peer.disconnected) {
          peer.reconnect();
          signalLost();
        }
      }, 2500);
    }
    async function open() {
      if (opening || stopped) return;
      opening = true;
      await prepareIce();
      opening = false;
      if (stopped) return;
      let current;
      try {current = makePeer(prefix + code);}
      catch {events.fail("Не удалось запустить сетевую игру. Открой сайт в браузере."); return;}
      peer = current;
      if (!opened && !deadline) deadline = setTimeout(() => events.fail("Сервер комнат не ответил. Попробуй ещё раз."), dialTimeout);
      current.on("open", ready);
      current.on("call", connection => events.call(connection));
      current.on("connection", conn => {
        if (stopped || peer !== current) {conn.close(); return;}
        conn.on("open", () => {
          if (stopped || peer !== current) conn.close();
          else events.accept(conn);
        });
      });
      current.on("disconnected", signalLost);
      current.on("error", error => {
        if (stopped || peer !== current) return;
        if (error.type === "unavailable-id") {
          if (returning || opened) signalLost();
          else events.fail("Код комнаты уже занят. Создай комнату ещё раз.");
        } else if (transient.includes(error.type)) {
          signalLost();
        } else if (!opened) events.fail("Не удалось открыть комнату. Проверь интернет и попробуй снова.");
      });
    }
    open();
    const refresh = relayEndpoint ? setInterval(prepareIce, 60000) : null;
    function wake() {
      if (document.hidden) return;
      prepareIce();
      if (peer?.disconnected || peer?.destroyed) signalLost();
    }
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return {
      get id() {return peerId;},
      call: (id, stream) => peer?.open ? peer.call(id, stream) : null,
      stop() {
        stopped = true;
        document.removeEventListener("visibilitychange", wake);
        window.removeEventListener("online", wake);
        clearTimeout(retry);
        clearTimeout(deadline);
        clearInterval(refresh);
        peer?.destroy();
      }
    };
  }

  function guest(code, identity, events, returning) {
    let peer, peerId, link, deadline, retry, failures = 0, opening = false, stopped = false;
    let joined = returning;
    let resync = false, request = 0, pending, requestTimer;
    function wake() {
      if (document.hidden || stopped) return;
      prepareIce();
      if (link) {link.probe(); return;}
      if (!peer) {
        clearTimeout(retry);
        open();
      }
    }
    function closeAttempt() {
      clearTimeout(deadline);
      clearTimeout(requestTimer);
      deadline = null;
      pending = null;
      const old = peer;
      peer = null;
      peerId = null;
      link?.stop();
      link = null;
      old?.destroy();
    }
    function failed(current, reason) {
      if (stopped || current !== peer) return;
      closeAttempt();
      if (++failures >= 2 && !joined) {events.fail(reason); return;}
      events.status(joined ? "Восстанавливаем связь с комнатой…" : "Пробуем подключиться снова…");
      retry = setTimeout(open, Math.min(10000, failures * 1000));
    }
    async function open() {
      if (opening || stopped) return;
      opening = true;
      await prepareIce();
      opening = false;
      if (stopped) return;
      let current;
      try {current = makePeer();}
      catch {events.fail("Не удалось запустить сетевую игру. Открой сайт в браузере."); return;}
      peer = current;
      current.on("call", connection => events.call(connection));
      const timedOut = "Стол не ответил. Проверь, что ведущий в комнате, и попробуй другую сеть.";
      deadline = setTimeout(() => failed(current, timedOut), dialTimeout);
      current.on("error", error => {
        if (link && ["network", "server-error", "socket-error", "socket-closed", "peer-unavailable", "webrtc"].includes(error.type)) return;
        failed(current, error.type === "peer-unavailable"
          ? "Комната недоступна. Проверь код и попроси ведущего открыть стол."
          : timedOut);
      });
      current.on("open", id => {
        if (current !== peer) return;
        peerId = id;
        const conn = current.connect(prefix + code, {reliable: true, serialization: "json", metadata: identity});
        if (!conn) {failed(current, timedOut); return;}
        conn.on("error", () => {if (!link) failed(current, timedOut);});
        conn.on("close", () => {if (!link) failed(current, timedOut);});
        conn.on("open", () => {
          if (current !== peer) {conn.close(); return;}
          link = watch(conn, message => {
            if (message.kind === "reject" || message.kind === "closed") {
              events.fail(message.reason, message.kind === "closed");
            } else if (message.kind === "avatar-photo") {
              events.photo(message.seat, message.image);
            } else if (message.kind === "room") {
              clearTimeout(deadline);
              resync = message.resync === true;
              if (pending !== null && message.ack === pending) {
                clearTimeout(requestTimer);
                pending = null;
              }
              joined = true;
              failures = 0;
              events.update(message);
            }
          }, () => failed(current, timedOut));
        });
      });
    }
    open();
    const refresh = relayEndpoint ? setInterval(prepareIce, 60000) : null;
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return {
      get id() {return peerId;},
      call: (id, stream) => peer?.open ? peer.call(id, stream) : null,
      advertiseVoice(joined, mic, listening) {
        identity.voice = joined;
        identity.mic = mic;
        identity.listening = listening;
        link?.send({kind:"voice", joined, mic, listening});
      },
      ratingTicket(ticket) {
        identity.ratingTicket = ticket;
        return link?.send({kind:"rating-ticket", ticket});
      },
      send(message) {
        const tracked = resync && ["action", "sync", "pause-game", "take-seat", "choose-seat"].includes(message.kind);
        if (!tracked) return link?.send(message);
        const current = peer, id = ++request;
        const unresponsive = "Стол перестал отвечать. Восстанавливаем связь.";
        if (!link?.send({...message, request:id})) {failed(current, unresponsive); return false;}
        pending = id;
        clearTimeout(requestTimer);
        requestTimer = setTimeout(() => {
          // An action uses its original revision, so retrying a lost move cannot apply it twice.
          const retryMessage = message.kind === "action" ? message : {kind:"sync"};
          if (!link?.send({...retryMessage, request:id})) {failed(current, unresponsive); return;}
          requestTimer = setTimeout(() => failed(current, unresponsive), 4000);
        }, 2200);
        return true;
      },
      stop() {
        stopped = true;
        document.removeEventListener("visibilitychange", wake);
        window.removeEventListener("online", wake);
        clearTimeout(retry);
        clearInterval(refresh);
        closeAttempt();
      }
    };
  }

  return {host, guest, watch};
})();
