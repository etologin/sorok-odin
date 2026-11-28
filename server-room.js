"use strict";
const ServerRoom = (() => {
  function connect(room, first, events) {
    let stopped = false, ready = false, busy = 0, audio, voiceStatus;
    let queue = Promise.resolve();
    const token = first.token;
    const api = (message, keepalive) => RoomAccounts.room(room, {...message, token}, keepalive);

    function request(message) {
      busy++;
      const result = queue.then(async () => {
        if (stopped) return false;
        try {
          const snapshot = await api(message);
          if (stopped) return false;
          ready = true;
          if (snapshot.players) events.update(snapshot);
          return true;
        } catch (error) {
          if (stopped) return false;
          if (message.kind === "sync" && error.status === 403) {
            ready = false;
            return false;
          }
          if (error.status === 404 || (!ready && error.status && error.status < 500)) events.fail(error.message, error.status === 404);
          else events.status(error.message);
          return false;
        }
      }).finally(() => {busy--;});
      queue = result.catch(() => {});
      return result;
    }
    function poll() {
      if (!stopped && !busy && !document.hidden) request(ready ? {kind:"sync"} : first);
    }
    function onVisibility() {
      if (document.hidden) {
        if (ready && !stopped) api({kind:"sleep"}, true).catch(() => {});
      } else poll();
    }
    function advertise() {
      if (!stopped && ready && voiceStatus) request({...voiceStatus, peer:audio?.id});
    }
    const timer = setInterval(poll, 1150);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", poll);
    request(first);
    return {
      cloud:true,
      get id() {return audio?.id;},
      call: (id, stream) => audio?.call(id, stream),
      advertiseVoice(joined, mic, listening) {
        voiceStatus = {kind:"voice", joined, mic, listening};
        if (joined && !audio) audio = RoomNetwork.voicePeer({call:events.call, ready:advertise});
        advertise();
        if (!joined) {audio?.stop(); audio = null;}
      },
      send(message) {if (!ready || stopped) return false; request(message); return true;},
      exit(close) {return request({kind:close ? "close" : "leave"});},
      stop() {
        stopped = true;
        clearInterval(timer);
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("online", poll);
        audio?.stop();
      }
    };
  }
  return {connect};
})();
