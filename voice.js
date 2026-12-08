"use strict";
const RoomVoice = (() => {
  function create(transport, changed, speakingChanged = () => {}) {
    const calls = new Map(), offers = new Map();
    let context, outgoing, microphone, source, retry;
    let roster = [], ownSeat = null, forcedSeat = null, waiting = false;
    let wantsMic = false, micRequest = 0, error = "";
    let listening = false, playbackBlocked = false, reportQueued = false;
    let micMeter, meterTimer, speakers = new Set();

    function makeMeter(input) {
      try {
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        input.connect(analyser);
        return {input, analyser, samples:new Float32Array(analyser.fftSize), until:0};
      } catch {return null;}
    }
    function dropMeter(meter) {
      if (meter) meter.input.disconnect(meter.analyser);
    }
    function setSpeakers(next) {
      if (next.size === speakers.size && [...next].every(id => speakers.has(id))) return;
      speakers = next;
      speakingChanged();
    }
    function measureSpeakers() {
      const now = performance.now(), next = new Set();
      if (context?.state !== "running" || document.hidden) {setSpeakers(next); return;}
      function sample(id, meter, ready) {
        if (!meter || !id) return;
        if (!ready) {meter.until = 0; return;}
        meter.analyser.getFloatTimeDomainData(meter.samples);
        let energy = 0;
        for (const value of meter.samples) energy += value * value;
        if (energy / meter.samples.length > .014 ** 2) meter.until = now + 240;
        if (meter.until > now) next.add(id);
      }
      sample(transport.id(), micMeter, microphone?.getAudioTracks().some(track => track.enabled && !track.muted && track.readyState === "live"));
      for (const [id, link] of calls) sample(id, link.meter, link.audio && !link.audio.muted && trackReady(link));
      setSpeakers(next);
    }

    function trackReady(link) {
      return link.ice !== "disconnected" && link.stream?.getAudioTracks().some(track =>
        track.readyState === "live" && !track.muted && track.enabled);
    }

    function reportListening() {
      if (reportQueued) return;
      reportQueued = true;
      queueMicrotask(() => {
        reportQueued = false;
        const audible = [...calls.values()].filter(link => link.audio && !link.audio.muted && trackReady(link));
        const ready = audible.some(({audio}) => !audio.paused && audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
        const blocked = audible.some(link => link.blocked && link.audio.paused);
        if (ready === listening && blocked === playbackBlocked) return;
        listening = ready;
        playbackBlocked = blocked;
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
        if (!link.blocked) playRemote(link);
      }
      reportListening();
    }
    function playRemote(link) {
      const {audio} = link;
      if (!audio?.paused || !audio.srcObject || link.pendingPlay) return;
      const attempt = audio.play();
      link.pendingPlay = attempt;
      attempt.then(() => {
        link.blocked = false;
        reportListening();
      }).catch(error => {
        if (error.name === "NotAllowedError") {
          link.blocked = true;
          reportListening();
        }
      }).finally(() => {if (link.pendingPlay === attempt) link.pendingPlay = null;});
    }
    function removeCall(id, expected) {
      const link = calls.get(id);
      if (!link || expected && link !== expected) return;
      calls.delete(id);
      clearTimeout(link.deadline);
      link.events?.abort();
      dropMeter(link.meter);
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
        if (calls.get(id) !== link) return;
        removeCall(id, link);
        schedule();
      }
      function checkStream() {
        if (calls.get(id) !== link) return;
        if (trackReady(link)) {
          clearTimeout(link.deadline);
          link.deadline = null;
        } else link.deadline ??= setTimeout(reconnect, 12000);
        reportListening();
      }
      call.on("close", reconnect);
      call.on("error", reconnect);
      call.on("iceStateChanged", state => {
        link.ice = state;
        if (state === "failed" || state === "closed") reconnect();
        else checkStream();
      });
      call.on("stream", stream => {
        if (!context || calls.get(id) !== link || !stream?.getAudioTracks().length || link.stream === stream) return;
        link.events?.abort();
        dropMeter(link.meter);
        link.stream = stream;
        try {link.meter = makeMeter(context.createMediaStreamSource(stream));} catch {link.meter = null;}
        link.events = new AbortController();
        for (const track of stream.getAudioTracks()) for (const event of ["mute", "unmute", "ended"]) {
          track.addEventListener(event, checkStream, {signal:link.events.signal});
        }
        if (!link.audio) {
          link.audio = new Audio();
          link.audio.autoplay = true;
          link.audio.muted = true;
          link.audio.setAttribute("playsinline", "");
          link.audio.hidden = true;
          for (const event of ["playing", "pause", "waiting", "loadeddata", "volumechange", "ended"]) {
            link.audio.addEventListener(event, reportListening);
          }
          document.body.append(link.audio);
        }
        link.audio.srcObject = stream;
        refreshMute();
        checkStream();
      });
      link.deadline = setTimeout(reconnect, 12000);
      if (answering) {
        try {call.answer(outgoing.stream);} catch {reconnect();}
      }
    }
    function schedule() {
      clearTimeout(retry);
      const ownId = transport.id();
      if (context && !waiting && roster.some(p => p.id === ownId) && roster.some(p => ownId < p.id && !calls.has(p.id))) {
        retry = setTimeout(reconcile, 2800);
      }
    }
    function discardOffer(id) {
      const offer = offers.get(id);
      if (!offer) return;
      offers.delete(id);
      clearTimeout(offer.timer);
      offer.call.close();
    }
    function reconcile() {
      if (!context) return;
      const ownId = transport.id();
      for (const id of calls.keys()) if (!roster.some(p => p.id === id)) removeCall(id);
      if (ownId && !waiting) {
        for (const [id, offer] of offers) {
          if (id >= ownId) discardOffer(id);
          else if (roster.some(p => p.id === id)) {
            offers.delete(id);
            clearTimeout(offer.timer);
            attach(offer.call, true);
          }
        }
        if (roster.some(p => p.id === ownId)) {
          for (const {id} of roster) {
            if (ownId >= id || calls.has(id)) continue;
            const call = transport.call(id, outgoing.stream);
            if (call) attach(call, false);
          }
        }
      }
      refreshMute();
      schedule();
    }
    function receive(call) {
      const ownId = transport.id();
      const id = call.peer;
      if (!context || waiting || !ownId || id >= ownId || calls.has(id) || offers.has(id)) {
        call.close();
        return;
      }
      if (roster.some(p => p.id === id)) attach(call, true);
      // The offer and the room's voice roster travel through different connections.
      else if (offers.size < 24) offers.set(id, {call, timer:setTimeout(() => discardOffer(id), 3500)});
      else call.close();
    }
    function resumeAudio() {
      if (context?.state === "suspended" || context?.state === "interrupted") context.resume().catch(() => {});
      for (const link of calls.values()) playRemote(link);
    }
    document.addEventListener("click", resumeAudio);
    document.addEventListener("visibilitychange", () => {if (!document.hidden) resumeAudio();});
    window.addEventListener("online", () => {resumeAudio(); reconcile();});

    function releaseMic() {
      wantsMic = false;
      micRequest++;
      source?.disconnect();
      source = null;
      micMeter = null;
      microphone?.getTracks().forEach(track => track.stop());
      microphone = null;
    }
    function stop() {
      error = "";
      clearTimeout(retry);
      clearInterval(meterTimer);
      releaseMic();
      const old = context;
      context = null;
      for (const id of offers.keys()) discardOffer(id);
      for (const id of calls.keys()) removeCall(id);
      outgoing?.stream.getTracks().forEach(track => track.stop());
      outgoing = null;
      setSpeakers(new Set());
      reportListening();
      old?.close().catch(() => {});
    }
    function toggle() {
      if (context) stop();
      else {
        error = "";
        try {
          const Context = window.AudioContext || window.webkitAudioContext;
          context = new Context();
          outgoing = context.createMediaStreamDestination();
          meterTimer = setInterval(measureSpeakers, 80);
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
        micMeter = makeMeter(source);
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
      toggle, toggleMicrophone, resumeAudio, update, receive, stop,
      speaking(id) {return speakers.has(id);},
      get active() {return Boolean(context);},
      get microphoneOn() {return wantsMic;},
      get microphoneReady() {return Boolean(microphone?.getAudioTracks().some(track => track.readyState === "live"));},
      get listening() {return listening;},
      get playbackBlocked() {return playbackBlocked;},
      get forcedMute() {return ownSeat !== null && ownSeat === forcedSeat;},
      get error() {return error;}
    };
  }
  return {create};
})();
