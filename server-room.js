"use strict";
const ServerRoom = (() => {
  function connect(room, first, events) {
    let stopped = false, ready = false, recovering = false, busy = 0, audio, voiceStatus;
    let retryAt = 0, nextPollAt = 0, lastChange = 0, previous, rateLimited = false, failures = 0;
    let stream, changed = false;
    const path = "/rooms/" + room;
    let presence = crypto.randomUUID(), suspended = false;
    let queue = Promise.resolve();
    const token = first.token;
    const online = () => navigator.onLine !== false;
    const api = (message, keepalive, marker = presence) => RoomAccounts.room(room, {...message, token, presence:marker}, keepalive);

    function connectionLost(message) {
      recovering = true;
      events.status(message, true);
    }

    function schedulePoll(snapshot) {
      const now = performance.now(), game = snapshot.state;
      if (!previous || snapshot.revision !== previous.revision || snapshot.rankedId !== previous.rankedId) lastChange = now;
      previous = snapshot;
      const idle = now - lastChange;
      let delay;
      if (snapshot.seatDraw?.endsAt) delay = Math.max(350, snapshot.seatDraw.endsAt - snapshot.chatTime + 100);
      else if (stream?.connected) delay = game && !game.pause && (["trick", "roll-result"].includes(game.phase) || snapshot.bots?.includes(game.turn)) ? 1100 : 18000;
      else if (snapshot.rankedId) delay = 6500;
      else if (!game || game.pause) delay = idle > 30000 ? 12000 : 4500;
      else if (["trick", "roll-result"].includes(game.phase) || snapshot.bots?.includes(game.turn)) delay = 1500;
      else if (idle > 90000) delay = 15000;
      else if (idle > 20000) delay = 6500;
      else delay = game.turn === snapshot.seat || snapshot.seat === null ? 4500 : 1900;
      if (voiceStatus?.joined && !snapshot.voice?.some(peer => peer.id !== audio?.id)) delay = Math.min(delay, 4000);
      nextPollAt = changed ? 0 : now + delay;
    }

    function request(message, action = false) {
      const scheduledPresence = presence;
      busy++;
      const result = queue.then(async () => {
        if (stopped || action && (recovering || suspended || !online() || scheduledPresence !== presence)) return false;
        const marker = presence;
        try {
          changed = false;
          const snapshot = await api(message, false, marker);
          if (stopped) return false;
          const returning = recovering;
          ready = true;
          recovering = rateLimited = false;
          retryAt = failures = 0;
          if (snapshot.players) {
            stream ??= RoomAccounts.gameStream?.(path, updated => {
              if (updated === null || updated === path) {
                changed = true;
                nextPollAt = 0;
                if (updated === null) retryAt = 0;
                poll();
              }
              events.change?.(updated);
            });
            schedulePoll(snapshot);
            events.update(snapshot);
          }
          if (!online()) offline();
          else if (suspended && marker === presence) api({kind:"sleep"}, true, marker).catch(() => {});
          else if (returning) advertise();
          return true;
        } catch (error) {
          if (stopped) return false;
          const rejoin = error.status === 403 && ready && !["leave", "close"].includes(message.kind);
          if (rejoin) ready = false;
          const missing = error.status === 404 && error.code !== "room-gone";
          if (rejoin || missing || !error.status || error.status >= 500 || error.status === 408 || error.status === 429 || error.code === "room-busy") {
            rateLimited = error.status === 429;
            retryAt = performance.now() + (rateLimited ? 30000 : Math.min(60000, 1000 * 2 ** failures));
            failures = Math.min(failures + 1, 6);
            connectionLost(error.message);
          } else if (error.status === 404 || !ready) {
            events.fail(error.message, error.status === 404);
          } else {
            events.status(error.message, false);
          }
          return false;
        }
      }).finally(() => {busy--;});
      queue = result.catch(() => {});
      return result;
    }
    function poll() {
      if (!stopped && !busy && !suspended && !document.hidden && online() && performance.now() >= Math.max(retryAt, nextPollAt)) {
        request(ready ? {kind:"sync"} : first);
      }
    }
    function sleep() {
      if (stopped || suspended) return;
      suspended = true;
      if (ready && online()) api({kind:"sleep"}, true).catch(() => {});
    }
    function wake() {
      if (stopped || document.hidden) return;
      if (suspended) presence = crypto.randomUUID();
      suspended = false;
      if (!rateLimited) retryAt = 0;
      nextPollAt = 0;
      poll();
    }
    function onVisibility() {
      if (document.hidden) sleep();
      else wake();
    }
    function offline() {
      if (!stopped) connectionLost("Интернет отключён. Восстанавливаем подключение к столу…");
    }
    function advertise() {
      if (!stopped && ready && !recovering && voiceStatus && online() && !suspended) request({...voiceStatus, peer:audio?.id}, true);
    }
    const timer = setInterval(poll, 350);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", wake);
    window.addEventListener("offline", offline);
    window.addEventListener("pagehide", sleep);
    window.addEventListener("pageshow", wake);
    if (online()) onVisibility();
    else offline();
    return {
      cloud:true,
      get connected() {return stream?.connected === true;},
      get id() {return audio?.id;},
      call: (id, stream) => audio?.call(id, stream),
      advertiseVoice(joined, mic, listening) {
        voiceStatus = {kind:"voice", joined, mic, listening};
        if (joined && !audio) audio = RoomNetwork.voicePeer({call:events.call, ready:advertise});
        advertise();
        if (!joined) {audio?.stop(); audio = null;}
      },
      send(message) {
        if (!ready || stopped || recovering || suspended || !online()) return false;
        request(message, true);
        return true;
      },
      exit(close) {return request({kind:close ? "close" : "leave"});},
      stop() {
        stopped = true;
        stream?.close();
        clearInterval(timer);
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("online", wake);
        window.removeEventListener("offline", offline);
        window.removeEventListener("pagehide", sleep);
        window.removeEventListener("pageshow", wake);
        audio?.stop();
      }
    };
  }
  return {connect};
})();
