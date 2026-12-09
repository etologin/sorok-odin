"use strict";

// Network snapshots may skip the entire "trick" phase. Build the missing table
// from public plays and the viewer's own hand, independently of game authority.
const TrickDisplay = (() => {
  function completedTable(game, view, plays, index, seat) {
    const trick = plays[index], played = plays.slice(0, index);
    const later = plays.slice(index + 1).flat();
    if (view.trick.length < 4) later.push(...view.trick);
    const hand = [...view.hand];
    const counts = [...view.counts], tricks = [0, 0, 0, 0];
    for (const move of later) {
      counts[move.seat]++;
      if (move.seat === seat) hand.push(move.card);
    }
    const turn = game.winner(trick, view.trump);
    for (const cards of played) tricks[game.winner(cards, view.trump)]++;
    tricks[turn]++;
    const scores = view.scores.map((score, i) => score - (view.delta?.[i] ?? 0));
    return {...view, phase:"trick", turn, trick, played, hand:hand.sort(game.compareCards),
      counts, tricks, scores, delta:[], revealedHands:undefined, earlyFinish:undefined, winningTeam:null};
  }

  function create(game, repaint) {
    let previous, viewer, seen = 0, frame, timer, suspended = false;
    const pending = [];

    function cancelClock() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
      frame = timer = undefined;
    }
    function reset() {
      cancelClock();
      pending.length = 0;
      previous = undefined;
      seen = 0;
      suspended = false;
    }
    function view(table, seat) {
      if (seat !== viewer || previous && (table.number < previous.number ||
          table.startedAt && previous.startedAt && table.startedAt !== previous.startedAt)) reset();
      viewer = seat;
      const played = table.played ?? [];
      if (previous && previous.number !== table.number) {
        const summary = table.history?.at(-1), last = table.previousDealLastTrick;
        // Another player can advance the deal before this client gets the final snapshot.
        const missing = summary?.number === previous.number ? summary.tricks.reduce((sum, n) => sum + n, 0) - seen : 0;
        if (missing > 0 && last?.length === 4) {
          // With multiple lost tricks the remaining counts are known, but the surviving cards may not be.
          const hand = missing === 1 ? previous.hand.filter(card => !last.some(move => move.card === card)) : [];
          const remaining = previous.counts.map((count, seat) => count - missing +
            Number(previous.trick.length < 4 && previous.trick.some(move => move.seat === seat)));
          const played = previous.trick.length === 4 ? [...(previous.played ?? []), previous.trick] : previous.played;
          pending.push({...previous, phase:"trick", trick:last, turn:game.winner(last, previous.trump),
            played, counts:remaining, hand, tricks:summary.tricks, revealedHands:undefined});
        }
        seen = 0;
      } else if (!previous) {
        // Joining mid-game should start at the live table.
        seen = played.length;
      }
      const plays = table.trick.length === 4 ? [...played, table.trick] : played;
      while (seen < plays.length) {
        pending.push(completedTable(game, table, plays, seen, seat));
        seen++;
      }
      if (suspended && table !== previous) {
        // On returning from the background catch up to the latest complete trick.
        if (pending.length > 1) {
          cancelClock();
          pending.splice(0, pending.length - 1);
        }
        suspended = document.hidden;
      }
      previous = table;
      return pending.length ? {...pending[0], pause:table.pause} : table;
    }
    function painted() {
      if (!pending.length || frame !== undefined || timer !== undefined || document.hidden) return;
      // The first frame submits the cards for paint. Start counting on the next
      // frame so a busy event loop cannot consume the display time before paint.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = undefined;
          timer = setTimeout(() => {
            timer = undefined;
            pending.shift();
            repaint();
          }, game.trickDisplayDelay);
        });
      });
    }
    function suspend() {
      cancelClock();
      suspended = true;
    }
    function beforeLobby() {
      if (!pending.length) return false;
      pending.length = 1;
      return true;
    }
    return {view, painted, reset, suspend, beforeLobby, get holding() {return pending.length > 0;}};
  }
  return {create};
})();
if (typeof module !== "undefined") module.exports = TrickDisplay;
