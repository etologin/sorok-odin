"use strict";
const RoomNetwork = (() => {
  const prefix = "sorok-odin-etologin-v2-";
  const dialTimeout = 12000;
  const relayDialTimeout = 16500;
  const heartbeatInterval = 4500;
  const heartbeatTimeout = 45000;
  const probeTimeout = 9000;
  const directServers = [
    {urls: "stun:stun.l.google.com:19302"},
    {urls: "stun:stun.cloudflare.com:3478"}
  ];
  const iceConfig = {iceServers: directServers};
  const tcpRelayConfig = {iceServers:[], iceTransportPolicy:"relay"};
  const relayEndpoint = document.querySelector('meta[name="turn-endpoint"]')?.content.trim();
  let relayExpiresAt = 0, refreshAfter = 0, relayRequest;

  async function prepareIce() {
    if (!relayEndpoint) return;
    const now = Date.now();
    if (now >= relayExpiresAt) {
      iceConfig.iceServers = directServers;
      tcpRelayConfig.iceServers = [];
    }
    if (now < refreshAfter) return;
    relayRequest ??= (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        const response = await fetch(relayEndpoint, {
          method:"POST", credentials:"omit", cache:"no-store", signal:controller.signal
        });
        if (!response.ok) {
          refreshAfter = Date.now() + (response.status === 429 ? 30000 : 10000);
          return;
        }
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
        tcpRelayConfig.iceServers = relay.map(server => ({...server,
          urls:server.urls.filter(url => /^turns:/.test(url) || /[?&]transport=tcp(?:&|$)/.test(url))
        })).filter(server => server.urls.length);
      } catch {
        // Keep valid credentials during an issuer outage, or use direct connection.
        refreshAfter = Date.now() + (Date.now() < relayExpiresAt ? 30000 : 10000);
      } finally {
        clearTimeout(timeout);
      }
    })();
    await relayRequest;
    relayRequest = null;
  }
  function makePeer(id, useRelay = false) {
    return new window.Peer(id, {secure: true, config:useRelay ? tcpRelayConfig : iceConfig});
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
    connection.on("iceStateChanged", state => {
      if (state === "disconnected" && !document.hidden) probe();
      else if (state === "connected" || state === "completed") clearTimeout(probeTimer);
    });
    timer = setInterval(() => {
      if (!document.hidden && Date.now() - lastSeen > heartbeatTimeout) lost();
      else send({kind: "ping"});
    }, heartbeatInterval);
    function probe() {
      if (!send({kind:"ping"})) {lost(); return;}
      clearTimeout(probeTimer);
      probeTimer = setTimeout(() => {if (!document.hidden) lost();}, probeTimeout);
    }
    return {send, stop, probe};
  }

  function host(code, events, returning) {
    let peer, peerId, retry, deadline, handshake, opened = false, opening = false, stopped = false, recovering = false;
    const transient = ["network", "server-error", "socket-error", "socket-closed"];
    function ready(current, id) {
      if (stopped || peer !== current) return;
      clearTimeout(deadline);
      clearTimeout(retry);
      clearTimeout(handshake);
      deadline = retry = handshake = null;
      opened = true;
      recovering = false;
      peerId = id;
      events.ready();
    }
    function watchHandshake(current) {
      clearTimeout(handshake);
      handshake = setTimeout(() => {
        if (stopped || peer !== current || current.open) return;
        if (opened && !current.destroyed) current.disconnect();
        else current.destroy();
        signalLost(current);
      }, dialTimeout);
    }
    function signalLost(current = peer) {
      if (stopped || !current || peer !== current || retry) return;
      if ((opened || returning) && !recovering) {
        recovering = true;
        events.status("Связь с сервером комнат восстанавливается…");
      }
      retry = setTimeout(() => {
        retry = null;
        if (stopped || peer !== current) return;
        if (current.destroyed) open();
        else if (current.disconnected) {
          try {
            watchHandshake(current);
            current.reconnect();
          } catch {
            current.destroy();
            signalLost(current);
          }
        }
      }, 1700);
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
      if (!opened && !returning && !deadline) {
        deadline = setTimeout(() => events.fail("Сервер комнат не ответил. Попробуй ещё раз."), dialTimeout * 2 + 3000);
      }
      watchHandshake(current);
      current.on("open", id => ready(current, id));
      current.on("call", connection => events.call(connection));
      current.on("connection", conn => {
        if (stopped || peer !== current) {conn.close(); return;}
        conn.on("open", () => {
          if (stopped || peer !== current) conn.close();
          else events.accept(conn);
        });
      });
      current.on("disconnected", () => signalLost(current));
      current.on("close", () => signalLost(current));
      current.on("error", error => {
        if (stopped || peer !== current) return;
        if (error.type === "unavailable-id") {
          if (returning || opened) signalLost(current);
          else events.fail("Код комнаты уже занят. Создай комнату ещё раз.");
        } else if (transient.includes(error.type)) {
          signalLost(current);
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
      get reachable() {return peer?.open === true;},
      call: (id, stream) => peer?.open ? peer.call(id, stream) : null,
      stop() {
        stopped = true;
        document.removeEventListener("visibilitychange", wake);
        window.removeEventListener("online", wake);
        clearTimeout(retry);
        clearTimeout(deadline);
        clearTimeout(handshake);
        clearInterval(refresh);
        peer?.destroy();
      }
    };
  }

  function guest(code, identity, events, returning) {
    let peer, peerId, link, deadline, retry, signalRetry, failures = 0, opening = false, stopped = false;
    let joined = returning, checkingTable = false;
    let resync = false, request = 0, pending, requestTimer;
    function wake() {
      if (document.hidden || stopped) return;
      prepareIce();
      if (link) {
        link.probe();
        if (peer?.disconnected) reconnectSignal(peer);
        return;
      }
      if (!peer) {
        clearTimeout(retry);
        open();
      }
    }
    function closeAttempt() {
      clearTimeout(deadline);
      clearTimeout(requestTimer);
      clearTimeout(signalRetry);
      signalRetry = null;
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
      if (stopped || !current || current !== peer) return;
      closeAttempt();
      if (++failures >= 3 && !joined) {
        if (!events.wait) {events.fail(reason); return;}
        checkingTable = true;
        events.wait().then(available => {
          checkingTable = false;
          if (stopped) return;
          if (available) retry = setTimeout(open, Math.min(12000, 3000 + failures * 750));
          else events.fail(reason);
        }).catch(() => {
          checkingTable = false;
          if (!stopped) events.fail(reason);
        });
        return;
      }
      events.status(joined ? "Восстанавливаем связь с комнатой…" : "Пробуем подключиться снова…");
      retry = setTimeout(open, Math.min(10000, failures * 1000));
    }
    function reconnectSignal(current) {
      if (signalRetry || stopped || current !== peer) return;
      signalRetry = setTimeout(() => {
        signalRetry = null;
        if (stopped || current !== peer || !current.disconnected || current.destroyed) return;
        try {current.reconnect();} catch {}
      }, 1700);
    }
    async function open() {
      if (opening || stopped || peer || checkingTable) return;
      opening = true;
      await prepareIce();
      opening = false;
      if (stopped) return;
      const useRelay = failures % 3 === 1 && tcpRelayConfig.iceServers.length > 0;
      if (useRelay) events.status(joined ? "Возвращаемся за стол через ретранслятор…" : "Подключаемся через ретранслятор…");
      let current;
      try {current = makePeer(undefined, useRelay);}
      catch {events.fail("Не удалось запустить сетевую игру. Открой сайт в браузере."); return;}
      peer = current;
      current.on("call", connection => events.call(connection));
      const timedOut = "Стол не ответил. Проверь, что ведущий в комнате, и попробуй подключиться снова.";
      deadline = setTimeout(() => failed(current, timedOut), useRelay ? relayDialTimeout : dialTimeout);
      current.on("disconnected", () => {
        if (link) reconnectSignal(current);
        else failed(current, timedOut);
      });
      current.on("close", () => failed(current, timedOut));
      current.on("error", error => {
        if (link && ["network", "server-error", "socket-error", "socket-closed", "peer-unavailable", "webrtc"].includes(error.type)) return;
        failed(current, error.type === "peer-unavailable"
          ? "Ведущий пока недоступен. Попробуй подключиться снова."
          : timedOut);
      });
      current.on("open", id => {
        if (current !== peer) return;
        peerId = id;
        if (link) return;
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

  function voicePeer(events) {
    let peer, retry, deadline, opening = false, stopped = false, restart = false, failures = 0;
    const available = () => !stopped && !document.hidden && navigator.onLine !== false;
    const signallingErrors = new Set(["network", "server-error", "socket-error", "socket-closed", "disconnected"]);
    function recover(current, replace = false) {
      if (stopped || peer !== current) return;
      restart ||= replace;
      if (!available() || retry) return;
      retry = setTimeout(wake, Math.min(8000, 1600 * 2 ** failures));
      failures = Math.min(failures + 1, 3);
    }
    function watchOpening(current) {
      clearTimeout(deadline);
      deadline = setTimeout(() => {if (!current.open) recover(current, true);}, dialTimeout);
    }
    async function open() {
      if (opening || !available()) return;
      opening = true;
      try {
        await prepareIce();
        if (!available()) return;
        const current = peer = makePeer();
        watchOpening(current);
        current.on("open", () => {
          if (stopped || peer !== current) return;
          clearTimeout(deadline);
          clearTimeout(retry);
          retry = null;
          restart = false;
          failures = 0;
          events.ready();
        });
        current.on("call", call => {if (stopped || peer !== current) call.close(); else events.call(call);});
        current.on("error", error => {if (signallingErrors.has(error.type) || !current.open) recover(current, true);});
        current.on("disconnected", () => recover(current));
        current.on("close", () => recover(current, true));
      } catch {
        recover(peer, true);
      } finally {
        opening = false;
      }
    }
    function wake() {
      clearTimeout(retry);
      retry = null;
      if (!available() || opening) return;
      if (!peer || peer.destroyed || restart) {
        clearTimeout(deadline);
        const previous = peer;
        peer = null;
        restart = false;
        previous?.destroy();
        open();
      } else if (peer.disconnected) {
        try {peer.reconnect(); watchOpening(peer);} catch {recover(peer, true);}
      }
    }
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    const refresh = relayEndpoint ? setInterval(() => {if (available()) prepareIce();}, 60000) : null;
    wake();
    return {
      get id() {return peer?.open ? peer.id : null;},
      call: (id, stream) => peer?.open ? peer.call(id, stream) : null,
      stop() {
        stopped = true;
        clearTimeout(retry);
        clearTimeout(deadline);
        clearInterval(refresh);
        window.removeEventListener("online", wake);
        document.removeEventListener("visibilitychange", wake);
        peer?.destroy();
      }
    };
  }

  return {host, guest, watch, voicePeer};
})();
