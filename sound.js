"use strict";
const GameSound = (() => {
  const button = document.getElementById("sound");
  const cardCues = Array.from({length:10}, (_, i) => `card-move-${i + 1}`);
  const cutCues = ["cutCombo", "cutSword", "cutKatana"];
  const cues = {
    diceA:"dice-roll-1.wav", diceB:"dice-roll-2.wav",
    limit:"bass-boost-drop.mp3", loss:"epic-fail-funny.mp3",
    winA:"counter-terrorists-win.mp3", winB:"terrorist-wins.mp3",
    cutFirst:"katana-3-stab.mp3", cutCombo:"fruit-ninja-combo.mp3", cutSword:"espada-som.mp3", cutKatana:"katana-schwing.mp3",
    ...Object.fromEntries(cardCues.map(key => [key, `${key}.wav`]))
  };
  const buffers = new Map(), voices = new Set();
  let audio, output, previous, lastCardCue, forced = false, muted = false, nextLoad = 0;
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
      }
      if (buffers.size < Object.keys(cues).length && Date.now() >= nextLoad) {
        nextLoad = Date.now() + 30000;
        for (const [key, file] of Object.entries(cues)) {
          if (buffers.has(key)) continue;
          fetch("assets/" + file).then(response => {
            if (!response.ok) throw new Error("Sound unavailable");
            return response.arrayBuffer();
          }).then(data => audio.decodeAudioData(data)).then(buffer => buffers.set(key, buffer)).catch(() => {});
        }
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

  function playCue(key, start, volume) {
    const buffer = buffers.get(key);
    if (!buffer) return 0;
    const voice = audio.createBufferSource();
    voice.buffer = buffer;
    const gain = audio.createGain();
    gain.gain.value = volume;
    voice.connect(gain).connect(output);
    voices.add(voice);
    voice.onended = () => {voices.delete(voice); voice.disconnect(); gain.disconnect();};
    voice.start(start);
    return buffer.duration;
  }
  function muteForTrump(next) {
    if (next === forced) return;
    forced = next;
    paint();
  }
  function playCardCue(start) {
    const ready = cardCues.filter(key => buffers.has(key));
    if (!ready.length) {
      tone(330, 180, start, .09, .085);
      return .09;
    }
    const choices = ready.length > 1 ? ready.filter(key => key !== lastCardCue) : ready;
    lastCardCue = choices[Math.floor(Math.random() * choices.length)];
    return playCue(lastCardCue, start, .50);
  }
  function playMoveCue(game, start) {
    const completed = game.played ?? [];
    const onTable = game.trick?.length > 0;
    const trick = onTable ? game.trick : completed.at(-1) ?? [];
    const cue = FortyOne.cutSound(trick, onTable ? completed : completed.slice(0, -1), game.trump);
    if (cue === "first") return playCue("cutFirst", start, .42) || playCardCue(start);
    if (cue === "high") {
      const ready = cutCues.filter(key => buffers.has(key));
      if (ready.length) return playCue(ready[Math.floor(Math.random() * ready.length)], start, .42);
    }
    return playCardCue(start);
  }
  function update(game, seat, myTurn) {
    const remaining = game.counts.reduce((sum, count) => sum + count, 0);
    const diceRound = game.dice?.round;
    const diceRolls = game.dice?.rolls.filter(Boolean).length ?? 0;
    const last = previous;
    previous = {deal:game.number, phase:game.phase, remaining, diceRound, diceRolls, myTurn, scores:[...game.scores]};
    const reached = last && game.scores.some((score, i) => last.scores[i] < 30 && score >= 30);
    const outcome = last && last.phase !== "over" && game.phase === "over" && seat !== null
      ? (game.winningTeam === seat % 2 ? "win" : "loss") : null;
    if (muted || forced || audio?.state !== "running" || document.hidden) return outcome;
    const now = audio.currentTime + .01;
    const played = last?.deal === game.number && last.remaining > remaining;
    const cardDuration = played ? playMoveCue(game, now) : 0;
    const rolled = last && diceRolls > (last.diceRound === diceRound ? last.diceRolls : 0);
    let diceDuration = 0;
    if (rolled) {
      const first = (diceRound + diceRolls) % 2 ? "diceB" : "diceA";
      diceDuration = playCue(first, now, .50) || playCue(first === "diceA" ? "diceB" : "diceA", now, .50);
    }
    const firstWin = outcome === "win" && Math.random() < .5 ? "winA" : "winB";
    const victory = buffers.has(firstWin) ? firstWin : firstWin === "winA" ? "winB" : "winA";
    const finish = outcome ? playCue(outcome === "win" ? victory : "loss", now, .70) : 0;
    if (reached) playCue("limit", now + (finish ? finish + .1 : .05), .45);
    if (myTurn && (!last?.myTurn || last.deal !== game.number || last.phase === "trump") && seat !== null) {
      const delay = cardDuration ? Math.min(cardDuration + .02, .26) : Math.min(diceDuration, .55);
      const start = now + delay;
      tone(523.25, 523.25, start, .23, .065);
      tone(659.25, 659.25, start + .10, .27, .050);
    }
    return outcome;
  }
  return {
    update, muteForTrump,
    reset() {
      previous = null;
      for (const voice of voices) voice.stop();
      voices.clear();
      muteForTrump(false);
    }
  };
})();
