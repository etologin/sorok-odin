"use strict";
const GameSound = (() => {
  const button = document.getElementById("sound");
  let audio, muted = false, previous;
  try {muted = localStorage.getItem("41-muted") === "true";} catch {}

  function paint() {
    button.textContent = muted ? "Без звука" : "Звук";
    button.setAttribute("aria-pressed", String(!muted));
  }
  function unlock() {
    if (muted) return;
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    try {
      audio ??= new Context();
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
    wave.connect(level).connect(audio.destination);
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

  function update(game, seat, myTurn) {
    const remaining = game.counts.reduce((sum, count) => sum + count, 0);
    const last = previous;
    previous = {deal:game.number, remaining, myTurn};
    if (muted || audio?.state !== "running") return;
    const now = audio.currentTime + .01;
    const played = last?.deal === game.number && last.remaining > remaining;
    if (played) tone(330, 180, now, .09, .085);
    if (myTurn && (!last?.myTurn || last.deal !== game.number) && seat !== null && !document.hidden) {
      const start = played ? now + .12 : now;
      tone(523.25, 523.25, start, .23, .065);
      tone(659.25, 659.25, start + .10, .27, .050);
    }
  }
  return {update, reset() {previous = null;}};
})();
