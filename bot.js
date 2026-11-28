"use strict";
const TableBot = (G => {
  const seats = [0, 1, 2, 3];
  const next = seat => (seat + 1) % 4;
  const partner = seat => (seat + 2) % 4;
  const cost = (card, trump) => G.rank(card) + (G.suit(card) === trump ? 15 : 0);

  function best(options, score) {
    let candidate = options[0], highest = score(candidate);
    for (const option of options.slice(1)) {
      const value = score(option);
      if (value > highest) {candidate = option; highest = value;}
    }
    return candidate;
  }

  // Sample only cards and suit restrictions that can be inferred from public play.
  function possibleDeals(table, limit) {
    const known = new Set(table.hand);
    const voids = seats.map(() => new Set());
    for (const trick of [...(table.played || []), table.trick]) {
      if (!trick.length) continue;
      const lead = G.suit(trick[0].card);
      for (const {seat, card} of trick) {
        known.add(card);
        if (G.suit(card) !== lead) voids[seat].add(lead);
      }
    }
    const pool = G.deck.filter(card => !known.has(card));
    const slots = table.counts.map((count, i) => i === table.turn ? 0 : count);
    // A game saved by an older client may lack some of the already played cards.
    slots.push(pool.length - slots.reduce((total, count) => total + count, 0));
    if (slots[4] < 0) return [];
    const candidates = Object.fromEntries(G.suits.map(suit => [suit,
      [...seats, 4].filter(i => slots[i] > 0 && (i === 4 || !voids[i].has(suit)))
    ]));
    const samples = [];
    for (let attempt = 0; attempt < limit * 4 && samples.length < limit; attempt++) {
      const ordered = G.shuffle(pool).sort((a,b) => candidates[G.suit(a)].length - candidates[G.suit(b)].length);
      const hands = seats.map(i => i === table.turn ? table.hand : []);
      const capacity = [...slots];
      let possible = true;
      for (const card of ordered) {
        const group = candidates[G.suit(card)];
        const available = group.reduce((sum, i) => sum + capacity[i], 0);
        if (!available) {possible = false; break;}
        let slot = Math.floor(Math.random() * available);
        const i = group.find(i => (slot -= capacity[i]) < 0);
        capacity[i]--;
        if (i !== 4) hands[i].push(card);
      }
      if (possible) samples.push(hands);
    }
    return samples;
  }

  function policy(hand, trick, trump, seat, taken, bids) {
    const options = G.legal(hand, trick);
    if (options.length === 1) return options[0];
    const need = taken[seat] < bids[seat], friend = partner(seat);
    const friendNeeds = taken[friend] < bids[friend];
    if (!trick.length) {
      const lengths = Object.fromEntries(G.suits.map(suit => [suit, 0]));
      for (const card of hand) lengths[G.suit(card)]++;
      return best(options, card => {
        const isTrump = G.suit(card) === trump, rank = G.rank(card);
        if (!need) return -cost(card, trump) + (friendNeeds && !isTrump ? 2 : 0);
        return rank + (rank === 14 ? 8 : 0) + (isTrump ? lengths[trump] - 4 : 3 - lengths[G.suit(card)]);
      });
    }
    const current = G.winner(trick, trump);
    return best(options, card => {
      const overtakes = G.winner([...trick, {seat, card}], trump) === seat;
      const take = need && current !== friend ? 45 : need && !friendNeeds ? 12 : current % 2 !== seat % 2 ? 17 : -15;
      return (overtakes ? take : 0) - cost(card, trump);
    });
  }

  function simulate(table, sample, trump, bids, candidate) {
    const hands = sample.map(hand => [...hand]);
    const taken = [...table.tricks];
    let seat = table.turn, trick = [...table.trick], first = true;
    while (hands[seat].length) {
      const hand = hands[seat];
      const card = first && candidate ? candidate : policy(hand, trick, trump, seat, taken, bids);
      first = false;
      hand.splice(hand.indexOf(card), 1);
      trick.push({seat, card});
      if (trick.length === 4) {
        seat = G.winner(trick, trump);
        taken[seat]++;
        trick = [];
      } else seat = next(seat);
    }
    return taken;
  }

  function outcome(table, bids, taken) {
    const team = table.turn % 2;
    const delta = bids.map((bid,i) => G.value(bid) * (taken[i] >= bid ? 1 : -1));
    const winner = G.matchWinner(table.scores.map((score,i) => score + delta[i]));
    return delta.reduce((total, score, i) => total + (i % 2 === team ? score : -score), 0)
      + (winner === null ? 0 : winner === team ? 100 : -100);
  }

  function choose(table) {
    const {hand, turn, phase, trump, trick} = table;
    if (phase === "roll") return {type:phase};
    const bids = table.bids.map((bid, i) => bid ?? G.minBid(table.scores[i]));
    const minimum = bids[turn];
    const options = phase === "play" ? G.legal(hand, trick) : [];
    if (options.length === 1) return {type:phase, value:options[0]};
    const samples = possibleDeals(table, phase === "play" && hand.length > 8 ? 12 : 20);
    if (phase === "trump") {
      const value = best(G.suits, suit => {
        const strength = hand.reduce((sum, card) => sum + (G.suit(card) === suit ? 1 + G.rank(card) / 18 : 0), 0);
        return samples.reduce((sum, sample) => {
          const taken = simulate(table, sample, suit, bids);
          return sum + taken[turn] + .46 * taken[partner(turn)];
        }, strength);
      });
      return {type:phase, value};
    }
    if (phase === "bid") {
      if (!samples.length) return {type:phase, value:minimum};
      const opening = {...table, turn:next(table.dealer)};
      const results = samples.map(sample => simulate(opening, sample, trump, bids));
      const lastBidder = table.bids.filter(bid => bid === null).length === 1;
      const committed = table.bids.reduce((sum, bid) => sum + (bid === null ? 0 : G.value(bid)), 0);
      const value = best(Array.from({length:14 - minimum}, (_, i) => i + minimum), bid => {
        if (lastBidder && committed + G.value(bid) < 11) return -.25;
        const proposed = bids.map((b, i) => i === turn ? bid : b);
        return results.reduce((sum, taken) => sum + outcome(table, proposed, taken), 0) / results.length - .18 * bid;
      });
      return {type:phase, value};
    }
    if (!samples.length) return {type:phase, value:policy(hand, trick, trump, turn, table.tricks, bids)};
    const value = best(options, card => samples.reduce((sum, sample) => {
      const taken = simulate(table, sample, trump, bids, card);
      return sum + outcome(table, bids, taken) + .1 * (taken[turn] + taken[partner(turn)]);
    }, 0) / samples.length - .012 * cost(card, trump));
    return {type:phase, value};
  }
  return {choose};
})(typeof module === "undefined" ? FortyOne : require("./game.js"));
if (typeof module !== "undefined") module.exports = TableBot;
