"use strict";
const RoomVoice = (() => {
  function create(transport, changed) {
    const calls = new Map();
    let context, outgoing, microphone, source, retry;
    let roster = [], ownSeat = null, forcedSeat = null, waiting = false;
    let wantsMic = false, micRequest = 0, error = "";
    let listening = false, reportQueued = false;

    function reportListening() {
      if (reportQueued) return;
      reportQueued = true;
      queueMicrotask(() => {
        reportQueued = false;
        const ready = [...calls.values()].some(({audio}) => audio?.srcObject
          && audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !audio.paused && !audio.muted);
        if (ready === listening) return;
        listening = ready;
        changed();
      });
    }

    function refreshMute() {
      const choosing = forcedSeat !== null && ownSeat === forcedSeat;
      const enabled = wantsMic && !waiting && !choosing;
      microphone?.getAudioTracks().forEach(track => {track.enabled = enabled;});
      for (const [id, link] of calls) {
        if (!link.audio) continue;
        const peer = roster.find(p => p.id === id);
        link.audio.muted = waiting || choosing || (forcedSeat !== null && peer?.seat === forcedSeat);
        playRemote(link.audio);
      }
      reportListening();
    }
    function playRemote(audio) {
      if (audio.paused && audio.srcObject) audio.play().then(reportListening).catch(() => {});
    }
    function removeCall(id, expected) {
      const link = calls.get(id);
      if (!link || expected && link !== expected) return;
      calls.delete(id);
      clearTimeout(link.deadline);
      if (link.audio) {
        link.audio.pause();
        link.audio.srcObject = null;
        link.audio.remove();
      }
      link.call.close();
      reportListening();
    }
    function attach(call, answering) {
      const id = call.peer;
      const link = {call};
      calls.set(id, link);
      function reconnect() {
        removeCall(id, link);
        schedule();
      }
      call.on("close", reconnect);
      call.on("error", reconnect);
      call.on("stream", stream => {
        if (!context || calls.get(id) !== link || !stream.getAudioTracks().length) return;
        clearTimeout(link.deadline);
        if (!link.audio) {
          link.audio = new Audio();
          link.audio.autoplay = true;
          link.audio.muted = true;
          link.audio.setAttribute("playsinline", "");
          link.audio.hidden = true;
          for (const event of ["playing", "pause", "waiting", "ended"]) link.audio.addEventListener(event, reportListening);
          document.body.append(link.audio);
        }
        if (link.audio.srcObject !== stream) link.audio.srcObject = stream;
        refreshMute();
      });
      link.deadline = setTimeout(reconnect, 12000);
      if (answering) call.answer(outgoing.stream);
    }
    function schedule() {
      clearTimeout(retry);
      if (context && !waiting && roster.some(p => transport.id() < p.id && !calls.has(p.id))) {
        retry = setTimeout(reconcile, 2800);
      }
    }
    function reconcile() {
      if (!context) return;
      const ownId = transport.id();
      for (const id of calls.keys()) if (!roster.some(p => p.id === id)) removeCall(id);
      if (ownId && !waiting) {
        for (const {id} of roster) {
          if (ownId >= id || calls.has(id)) continue;
          const call = transport.call(id, outgoing.stream);
          if (call) attach(call, false);
        }
      }
      refreshMute();
      schedule();
    }
    function receive(call) {
      const ownId = transport.id();
      if (!context || waiting || !ownId || call.peer >= ownId || calls.has(call.peer) || !roster.some(p => p.id === call.peer)) {
        call.close();
        return;
      }
      attach(call, true);
    }
    function resumeAudio() {
      if (context?.state === "suspended" || context?.state === "interrupted") context.resume().catch(() => {});
      for (const link of calls.values()) if (link.audio) playRemote(link.audio);
    }
    document.addEventListener("click", resumeAudio);
    document.addEventListener("visibilitychange", () => {if (!document.hidden) resumeAudio();});

    function releaseMic() {
      wantsMic = false;
      micRequest++;
      source?.disconnect();
      source = null;
      microphone?.getTracks().forEach(track => track.stop());
      microphone = null;
    }
    function stop() {
      error = "";
      clearTimeout(retry);
      releaseMic();
      const old = context;
      context = null;
      for (const id of calls.keys()) removeCall(id);
      outgoing?.stream.getTracks().forEach(track => track.stop());
      outgoing = null;
      old?.close().catch(() => {});
    }
    function toggle() {
      if (context) stop();
      else {
        error = "";
        try {
          const Audio = window.AudioContext || window.webkitAudioContext;
          context = new Audio();
          outgoing = context.createMediaStreamDestination();
          resumeAudio();
          reconcile();
        } catch {
          stop();
          error = "Голосовой чат недоступен в этом браузере.";
        }
      }
      changed();
    }
    async function toggleMicrophone() {
      if (!context) return;
      error = "";
      if (wantsMic) {
        releaseMic();
        changed();
        return;
      }
      wantsMic = true;
      const request = ++micRequest;
      changed();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true, noiseSuppression:true}});
        if (request !== micRequest || !context) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        microphone = stream;
        stream.getAudioTracks().forEach(track => track.addEventListener("ended", () => {
          if (microphone !== stream) return;
          releaseMic();
          changed();
        }, {once:true}));
        refreshMute();
        source = context.createMediaStreamSource(stream);
        source.connect(outgoing);
      } catch {
        if (request !== micRequest) return;
        releaseMic();
        error = "Микрофон недоступен. Проверь разрешение на микрофон.";
      }
      changed();
    }
    function update(peers, seat, choosing, reconnecting) {
      roster = peers;
      ownSeat = seat;
      forcedSeat = choosing;
      waiting = reconnecting;
      reconcile();
    }
    return {
      toggle, toggleMicrophone, update, receive, stop,
      get active() {return Boolean(context);},
      get microphoneOn() {return wantsMic;},
      get microphoneReady() {return Boolean(microphone?.getAudioTracks().some(track => track.readyState === "live"));},
      get listening() {return listening;},
      get forcedMute() {return ownSeat !== null && ownSeat === forcedSeat;},
      get error() {return error;}
    };
  }
  return {create};
})();
