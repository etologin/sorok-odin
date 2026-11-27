"use strict";
const GameSound = (() => {
  const button = document.getElementById("sound");
  let audio, output, announcement, previous, forced = false, muted = false;
  try {muted = localStorage.getItem("41-muted") === "true";} catch {}

  function paint() {
    button.textContent = muted || forced ? "Без звука" : "Звук";
    button.setAttribute("aria-pressed", String(!muted && !forced));
    button.disabled = forced;
    button.title = forced ? "Звук на паузе до выбора козыря" : "";
    if (output) output.gain.value = muted || forced ? 0 : 1;
  }
  function unlock() {
    if (muted) return;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    try {
      if (!audio) {
        audio = new Context();
        output = audio.createGain();
        output.connect(audio.destination);
        paint();
        fetch("assets/obyzon.wav").then(response => {
          if (!response.ok) throw new Error("Announcement unavailable");
          return response.arrayBuffer();
        }).then(data => audio.decodeAudioData(data)).then(buffer => {announcement = buffer;}).catch(() => {});
      }
      if (audio.state !== "running") audio.resume().catch(() => {});
    } catch {}
  }
  function tone(frequency, endFrequency, start, length, volume) {
    const wave = audio.createOscillator();
    const level = audio.createGain();
    wave.type = "sine";
    wave.frequency.setValueAtTime(frequency, start);
    wave.frequency.exponentialRampToValueAtTime(endFrequency, start + length);
    level.gain.setValueAtTime(.001, start);
    level.gain.exponentialRampToValueAtTime(volume, start + .018);
    level.gain.exponentialRampToValueAtTime(.001, start + length);
    wave.connect(level).connect(output);
    wave.start(start);
    wave.stop(start + length);
  }
  button.onclick = () => {
    muted = !muted;
    try {localStorage.setItem("41-muted", String(muted));} catch {}
    paint();
    unlock();
  };
  document.addEventListener("pointerdown", unlock, {passive:true});
  document.addEventListener("keydown", unlock);
  paint();

  function brass(frequency, slide, start, length, volume) {
    const wave = audio.createOscillator();
    const filter = audio.createBiquadFilter();
    const level = audio.createGain();
    wave.type = "sawtooth";
    wave.frequency.setValueAtTime(frequency, start);
    wave.frequency.exponentialRampToValueAtTime(slide, start + length * .82);
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(600, start);
    filter.frequency.linearRampToValueAtTime(1250, start + length * .24);
    filter.frequency.linearRampToValueAtTime(400, start + length);
    level.gain.setValueAtTime(.001, start);
    level.gain.exponentialRampToValueAtTime(volume, start + .075);
    level.gain.setValueAtTime(volume * .7, start + length * .57);
    level.gain.exponentialRampToValueAtTime(.001, start + length);
    wave.connect(filter).connect(level).connect(output);
    wave.start(start);
    wave.stop(start + length);
  }
  function ending(win, start) {
    const notes = win ? [196, 247, 294, 392] : [233, 213, 196, 147];
    notes.forEach((frequency, i) => {
      const length = i === 3 ? .59 : .24;
      brass(frequency, frequency * (win ? 1.025 : .94), start + i * .22, length, .12);
    });
  }
  function celebrateLimit(start) {
    if (!announcement) {
      brass(123.47, 155.56, start, .40, .14);
      return .5;
    }
    const voice = audio.createBufferSource();
    voice.buffer = announcement;
    voice.connect(output);
    voice.start(start);
    return announcement.duration + .10;
  }
  function muteForTrump(next) {
    if (next === forced) return;
    forced = next;
    paint();
  }
  function update(game, seat, myTurn) {
    const remaining = game.counts.reduce((sum, count) => sum + count, 0);
    const last = previous;
    previous = {deal:game.number, phase:game.phase, remaining, myTurn, scores:[...game.scores]};
    const reached = last && game.scores.some((score, i) => last.scores[i] < 30 && score >= 30);
    const outcome = last && last.phase !== "over" && game.phase === "over" && seat !== null
      ? (game.winningTeam === seat % 2 ? "win" : "loss") : null;
    if (muted || forced || audio?.state !== "running" || document.hidden) return outcome;
    const now = audio.currentTime + .01;
    const played = last?.deal === game.number && last.remaining > remaining;
    if (played) tone(330, 180, now, .09, .085);
    const celebration = reached ? celebrateLimit(now + .05) : 0;
    if (outcome) ending(outcome === "win", now + celebration);
    if (myTurn && (!last?.myTurn || last.deal !== game.number || last.phase === "trump") && seat !== null) {
      const start = played ? now + .12 : now;
      tone(523.25, 523.25, start, .23, .065);
      tone(659.25, 659.25, start + .10, .27, .050);
    }
    return outcome;
  }
  return {update, muteForTrump, reset() {previous = null; muteForTrump(false);}};
})();
