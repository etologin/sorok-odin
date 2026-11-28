"use strict";
const TableBot = ((G, trained) => {
  const seats = [0, 1, 2, 3];
  const next = seat => (seat + 1) % 4;
  const partner = seat => (seat + 2) % 4;
  const cost = (card, trump) => G.rank(card) + (G.suit(card) === trump ? 15 : 0);
  const dot = (features, weights) => features.reduce((sum, value, i) => sum + value * weights[i], 0);

  function handFeatures(hand, trump) {
    const lengths = [0, 0, 0, 0];
    const trumps = new Set();
    let trumpHonors = 0, otherAces = 0, otherKings = 0, otherQueens = 0;
    for (const card of hand) {
      const suit = G.suit(card), rank = G.rank(card);
      lengths[G.suits.indexOf(suit)]++;
      if (suit === trump) {
        trumps.add(rank);
        trumpHonors += Math.max(0, rank - 10) / 4;
      } else if (rank === 14) otherAces++;
      else if (rank === 13) otherKings++;
      else if (rank === 12) otherQueens++;
    }
    let topTrumps = 0;
    while (trumps.has(14 - topTrumps)) topTrumps++;
    const sides = lengths.filter((_, i) => G.suits[i] !== trump);
    const shortages = sides.reduce((total, count) => total + Math.max(0, 2 - count), 0);
    const longSuit = Math.max(...sides);
    return [1, trumps.size, trumpHonors, topTrumps, otherAces, otherKings, otherQueens,
      shortages, shortages * trumps.size / 4, Math.max(0, longSuit - 4)];
  }

  function positionFeatures(scores, team) {
    function pair(index) {
      const high = Math.max(scores[index], scores[index + 2]), low = Math.min(scores[index], scores[index + 2]);
      const lead = Math.min(41, high), support = Math.min(41, low);
      return [lead / 41, support / 41, Math.tanh((low - 1) / 8), Math.max(0, high - 41) / (25 + Math.max(0, high - 41)),
        Math.max(0, (41 - lead) + Math.max(0, 1 - low)) / 41,
        Math.max(0, lead - 24) / 17 * Math.max(0, 1 - low) / (12 + Math.max(0, 1 - low)),
        Math.tanh((high - 32) / 9) * Math.tanh((low - 1) / 9)];
    }
    const rival = pair(1 - team);
    return pair(team).map((value, i) => value - rival[i]);
  }

  function expectedTricks(hand, trump, weights) {
    return Math.max(0, Math.min(13, dot(handFeatures(hand, trump), weights)));
  }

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

  function outcome(table, bids, model) {
    const team = table.turn % 2;
    const points = bids.map(G.value);
    const byContracts = [];
    return taken => {
      const made = bids.reduce((mask, bid, i) => taken[i] >= bid ? mask | 1 << i : mask, 0);
      if (byContracts[made] !== undefined) return byContracts[made];
      const delta = points.map((value, i) => made & 1 << i ? value : -value);
      const scores = table.scores.map((score, i) => score + delta[i]);
      const winner = G.matchWinner(scores);
      let result = delta.reduce((total, score, i) => total + (i % 2 === team ? score : -score), 0)
        + (winner === null ? 0 : winner === team ? 100 : -100);
      if (model) {
        const value = winner === null ? Math.tanh(dot(positionFeatures(scores, team), model.position) / 2) : winner === team ? 1 : -1;
        result = (1 - model.mix) * result + model.mix * 100 * (value - model.initial);
      }
      byContracts[made] = result;
      return result;
    };
  }

  function choose(table, {model = trained, sampleLimit} = {}) {
    const {hand, turn, phase, trump, trick} = table;
    if (phase === "roll") return {type:phase};
    const bids = table.bids.map((bid, i) => bid ?? G.minBid(table.scores[i]));
    const minimum = bids[turn];
    const options = phase === "play" ? G.legal(hand, trick) : [];
    if (options.length === 1) return {type:phase, value:options[0]};
    const samples = possibleDeals(table, sampleLimit ?? (phase === "play" && hand.length > 8 ? 12 : 20));
    const evaluation = model?.position && model.mix
      ? {...model, initial:Math.tanh(dot(positionFeatures(table.scores, turn % 2), model.position) / 2)} : null;
    if (phase === "trump") {
      const value = best(G.suits, suit => {
        const strength = hand.reduce((sum, card) => sum + (G.suit(card) === suit ? 1 + G.rank(card) / 18 : 0), 0);
        const learned = model?.tricks ? expectedTricks(hand, suit, model.tricks) * (model.trumpWeight ?? 0) : 0;
        return samples.reduce((sum, sample) => {
          const taken = simulate(table, sample, suit, bids);
          return sum + taken[turn] + .46 * taken[partner(turn)];
        }, strength + learned * Math.max(1, samples.length));
      });
      return {type:phase, value};
    }
    if (phase === "bid") {
      if (!samples.length) return {type:phase, value:minimum};
      const opening = {...table, turn:next(table.dealer)};
      const results = samples.map(sample => simulate(opening, sample, trump, bids));
      const lastBidder = table.bids.filter(bid => bid === null).length === 1;
      const committed = table.bids.reduce((sum, bid) => sum + (bid === null ? 0 : G.value(bid)), 0);
      const estimate = model?.tricks ? expectedTricks(hand, trump, model.tricks) : 0;
      const value = best(Array.from({length:14 - minimum}, (_, i) => i + minimum), bid => {
        if (lastBidder && committed + G.value(bid) < 11) return -.25;
        const proposed = bids.map((b, i) => i === turn ? bid : b);
        const overbid = Math.max(0, bid - Math.max(minimum, estimate + .5));
        const score = outcome(table, proposed, evaluation);
        return results.reduce((sum, taken) => sum + score(taken), 0) / results.length
          - .18 * bid - (model?.bidWeight ?? 0) * overbid;
      });
      return {type:phase, value};
    }
    if (!samples.length) return {type:phase, value:policy(hand, trick, trump, turn, table.tricks, bids)};
    const score = outcome(table, bids, evaluation);
    const value = best(options, card => samples.reduce((sum, sample) => {
      const taken = simulate(table, sample, trump, bids, card);
      return sum + score(taken) + .1 * (taken[turn] + taken[partner(turn)]);
    }, 0) / samples.length - .012 * cost(card, trump));
    return {type:phase, value};
  }
  function trainingAction(table, weights, aggression, exploration) {
    const {hand, turn, phase, trump, trick, bids, tricks, scores} = table;
    if (phase === "roll") return {type:phase};
    if (phase === "trump") return {type:phase, value:Math.random() < exploration ? G.shuffle(G.suits)[0]
      : best(G.suits, suit => expectedTricks(hand, suit, weights))};
    if (phase === "bid") {
      const aim = expectedTricks(hand, trump, weights) + aggression + (Math.random() - .5) * exploration * 6;
      const value = Math.max(G.minBid(scores[turn]), Math.min(13, Math.floor(aim + .22)));
      return {type:phase, value};
    }
    const options = G.legal(hand, trick);
    const value = options.length > 1 && Math.random() < exploration ? options[Math.floor(Math.random() * options.length)]
      : policy(hand, trick, trump, turn, tricks, bids);
    return {type:phase, value};
  }

  return {choose, handFeatures, positionFeatures, trainingAction};
})(typeof module === "undefined" ? FortyOne : require("./game.js"),
  typeof module === "undefined" ? globalThis.FortyOneBotModel : null);
if (typeof module !== "undefined") module.exports = TableBot;
