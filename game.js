"use strict";
const FortyOne = (() => {
  const suits = ["c", "h", "s", "d"];
  const symbols = { s: "♠", h: "♥", c: "♣", d: "♦" };
  const suitNames = { c: "Крести", h: "Черви", s: "Пики", d: "Буби" };
  const next = seat => (seat + 1) % 4;
  const suit = card => card[0];
  const rank = card => Number(card.slice(1));
  const compareCards = (a, b) => suits.indexOf(suit(a)) - suits.indexOf(suit(b)) || rank(b) - rank(a);
  const face = card => ({ 11: "J", 12: "Q", 13: "K", 14: "A" }[rank(card)] || String(rank(card)));
  const value = bid => bid * (bid >= 10 ? 3 : bid >= 7 ? 2 : 1);
  const minBid = score => Math.min(13, Math.max(2, Math.floor(score / 10)));

  function shuffle(items) {
    const shuffled = [...items];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }
  function deal(old) {
    const dealer = old ? next(old.dealer) : Math.floor(Math.random() * 4);
    const deck = shuffle(suits.flatMap(s => Array.from({length: 13}, (_, i) => s + (i + 2))));
    const hands = Array.from({length: 4}, (_, i) => deck.slice(i * 13, i * 13 + 13).sort(compareCards));
    return { hands, dealer, turn: next(dealer), phase: "trump", trump: null,
      bids: Array(4).fill(null), tricks: [0,0,0,0], scores: old ? [...old.scores] : [0,0,0,0],
      number: old ? old.number + 1 : 1, trick: [], delta: [], winningTeam: null, history: old?.history ?? [] };
  }

  function legal(hand, trick) {
    if (!trick.length) return hand;
    const following = hand.filter(c => suit(c) === suit(trick[0].card));
    return following.length ? following : hand;
  }
  function winner(trick, trump) {
    return trick.reduce((best, play) => {
      const a = suit(play.card), b = suit(best.card);
      return (a === b && rank(play.card) > rank(best.card)) || (a === trump && b !== trump) ? play : best;
    }).seat;
  }
  function act(g, seat, action) {
    if (g.pause || !action || seat !== g.turn || action.type !== g.phase) return false;
    const pick = action.value;
    if (g.phase === "trump" && suits.includes(pick)) {
      g.trump = pick;
      g.phase = "bid";
    } else if (g.phase === "bid" && Number.isInteger(pick) && pick >= minBid(g.scores[seat]) && pick <= 13) {
      g.bids[seat] = pick;
      g.turn = next(seat);
      if (g.bids.every(b => b !== null)) {
        g.phase = g.bids.reduce((a, b) => a + value(b), 0) >= 11 ? "play" : "redeal";
      }
    } else if (g.phase === "play" && legal(g.hands[seat], g.trick).includes(pick)) {
      g.hands[seat].splice(g.hands[seat].indexOf(pick), 1);
      g.trick.push({seat, card: pick});
      if (g.trick.length === 4) {
        g.turn = winner(g.trick, g.trump);
        g.tricks[g.turn]++;
        g.phase = "trick";
      } else g.turn = next(seat);
    } else return false;
    return true;
  }
  function collect(g, names) {
    if (g.pause || g.phase !== "trick") return;
    g.trick = [];
    if (g.hands[0].length) { g.phase = "play"; return; }
    g.delta = g.bids.map((b, i) => value(b) * (g.tricks[i] >= b ? 1 : -1));
    g.scores = g.scores.map((s, i) => s + g.delta[i]);
    g.history ??= [];
    g.history.push({number:g.number, names, bids:[...g.bids], tricks:[...g.tricks], delta:[...g.delta], scores:[...g.scores]});
    const totals = [0, 1].map(i => {
      const a = g.scores[i], b = g.scores[i + 2];
      return Math.max(a, b) >= 41 && Math.min(a, b) > 0 ? a + b : -Infinity;
    });
    g.winningTeam = totals[0] === totals[1] ? null : Number(totals[1] > totals[0]);
    g.phase = g.winningTeam === null ? "result" : "over";
  }
  function bot(g) {
    const hand = g.hands[g.turn];
    if (g.phase === "trump") {
      const weight = s => hand.filter(c => suit(c) === s).reduce((n, c) => n + 1 + rank(c) / 16, 0);
      return {type: g.phase, value: [...suits].sort((a, b) => weight(b) - weight(a))[0]};
    }
    if (g.phase === "bid") {
      const estimate = hand.reduce((n, c) => n + Math.max(0, rank(c) - 10) / 4.5
        + (suit(c) === g.trump ? 0.42 : 0), 0);
      return {type: g.phase, value: Math.min(13, Math.max(minBid(g.scores[g.turn]), Math.round(estimate)))};
    }
    const cost = c => rank(c) + (suit(c) === g.trump ? 16 : 0);
    const options = [...legal(hand, g.trick)].sort((a,b) => cost(a) - cost(b));
    let pick = options[0];
    if (!g.trick.length) pick = options.find(c => rank(c) === 14) || pick;
    else if (winner(g.trick, g.trump) % 2 !== g.turn % 2) {
      pick = options.find(card => winner([...g.trick, {seat: g.turn, card}], g.trump) === g.turn) || pick;
    }
    return {type: g.phase, value: pick};
  }
  function view(g, seat) {
    const {hands, ...rest} = g;
    return {...rest, pause: g.pause ?? null, hand: seat === null ? [] : [...hands[seat]].sort(compareCards), counts: hands.map(h => h.length)};
  }
  return {suits, symbols, suitNames, suit, rank, face, value, minBid, shuffle, deal, legal, winner, act, collect, bot, view};
})();
if (typeof module !== "undefined") module.exports = FortyOne;
