"use strict";
const TableBot = (G => {
  const seats = [0, 1, 2, 3];
  const next = seat => (seat + 1) % 4;
  const partner = seat => (seat + 2) % 4;
  const dot = (features, weights) => features.reduce((sum, value, i) => sum + value * weights[i], 0);
  const idOf = Object.fromEntries(G.deck.map((card, id) => [card, id]));
  const suitOf = G.deck.map(card => G.suits.indexOf(G.suit(card)));
  const rankOf = G.deck.map(G.rank);
  const bitOf = rankOf.map(rank => 1 << (rank - 2));
  const fullSuit = (1 << 13) - 1;
  const factorial = [1];
  for (let i = 1; i <= 39; i++) factorial.push(i * factorial[i - 1]);
  const trainingRounds = new WeakMap();
  const cardCost = (card, trump) => rankOf[card] + (suitOf[card] === trump ? 12 : 0);
  const beats = (card, top, trump) => suitOf[card] === suitOf[top] ? card > top : suitOf[card] === trump;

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

  function bidBucket(minimum, strength) {
    // Group by the mandatory bid (2, 3, 4, 5+) and the estimated tricks (0–9).
    return Math.min(3, minimum - 2) * 10 + Math.min(9, Math.round(strength));
  }

  function forecastBid(policy, minimum, strength) {
    const distribution = policy?.[bidBucket(minimum, strength)];
    const prior = Math.max(minimum, Math.min(13, Math.floor(strength + .25)));
    if (!distribution?.length || Math.random() < .18) return prior;
    const quantile = Math.random();
    const offset = distribution.findIndex(probability => quantile < probability);
    return offset === -1 ? prior : Math.min(13, minimum + offset);
  }

  function best(options, score) {
    let candidate = options[0], highest = score(candidate);
    for (const option of options.slice(1)) {
      const value = score(option);
      if (value > highest) {candidate = option; highest = value;}
    }
    return candidate;
  }

  function publicCards(table) {
    const hand = table.hand.map(card => idOf[card]);
    const seen = new Set(hand), revealed = [[], [], [], []];
    const voids = [0, 0, 0, 0], remaining = [fullSuit, fullSuit, fullSuit, fullSuit];
    const trick = table.trick.map(({seat, card}) => ({seat, card:idOf[card]}));
    for (const plays of [...(table.played || []), table.trick]) {
      if (!plays.length) continue;
      const lead = suitOf[idOf[plays[0].card]];
      for (const play of plays) {
        const card = idOf[play.card], suit = suitOf[card];
        seen.add(card);
        revealed[play.seat].push(card);
        remaining[suit] &= ~bitOf[card];
        if (suit !== lead) voids[play.seat] |= 1 << lead;
      }
    }
    const pool = [];
    for (let card = 0; card < G.deck.length; card++) if (!seen.has(card)) pool.push(card);
    return {hand, voids, remaining, trick, pool, revealed};
  }

  function teamFeatures(table, cards = publicCards(table), featureCount = 156) {
    const features = new Int8Array(featureCount);
    for (const card of cards.hand) features[card] = 16;
    for (let card = 0; card < G.deck.length; card++) {
      if (!(cards.remaining[suitOf[card]] & bitOf[card])) features[52 + card] = 16;
    }
    const {turn} = table;
    for (let rel = 0; rel < 4; rel++) {
      const seat = (turn + rel) % 4, offset = 120 + 5 * rel;
      for (let suit = 0; suit < 4; suit++) if (cards.voids[seat] & (1 << suit)) features[104 + rel * 4 + suit] = 16;
      features[offset] = Math.max(-32, Math.min(48, Math.trunc(table.scores[seat] / 3)));
      features[offset + 1] = table.bids[seat] ?? 0;
      features[offset + 2] = table.tricks[seat];
      const play = cards.trick.find(item => item.seat === seat);
      if (play) {
        features[offset + 3] = rankOf[play.card] - 1;
        features[offset + 4] = (suitOf[play.card] + 1) * 4;
      }
    }
    features[140 + (table.dealer - turn + 4) % 4] = 16;
    if (table.trump !== null) features[144 + G.suits.indexOf(table.trump)] = 16;
    if (cards.trick.length) features[148 + suitOf[cards.trick[0].card]] = 16;
    features[152 + ["trump", "bid", "play"].indexOf(table.phase)] = 16;
    features[155] = cards.trick.length * 4;
    if (featureCount === 172 && table.phase === "play") encodePartnership(table, cards, features);
    return features;
  }

  function teamValue(table, cards, network) {
    const strength = network?.phaseStrength?.[table.phase] ?? network?.strength;
    if (!strength || table.phase === "play" && table.hand.length <= 2) return () => 0;
    const {weights} = network;
    let offset = 0;
    let inputs = Float32Array.from(teamFeatures(table, cards, network.featureCount), value => value / 16);
    for (const size of [128, 96, 64]) {
      const outputs = new Float32Array(size);
      for (let i = 0; i < size; i++) {
        let value = weights[offset + inputs.length];
        for (let j = 0; j < inputs.length; j++) value += inputs[j] * weights[offset + j];
        outputs[i] = Math.max(0, value);
        offset += inputs.length + 1;
      }
      inputs = outputs;
    }
    function probability(index) {
      const start = offset + index * 65;
      let value = weights[start + 64];
      for (let j = 0; j < 64; j++) value += inputs[j] * weights[start + j];
      return 1 / (1 + Math.exp(-value));
    }
    const scale = {trump:5, bid:22, play:14}[table.phase] * strength;
    return action => scale * (probability(action) + .42 * probability(69 + action));
  }

  function observeTrick(trick, voids, remaining) {
    if (!trick.length) return;
    const lead = suitOf[idOf[trick[0].card]];
    for (const play of trick) {
      const card = idOf[play.card], suit = suitOf[card];
      remaining[suit] &= ~bitOf[card];
      if (suit !== lead) voids[play.seat] |= 1 << lead;
    }
  }

  function trainingCards(table) {
    // A round's public history only grows. Cache completed tricks, never a player's hand.
    const played = table.played;
    if (!played) return publicCards(table);
    let snapshot = trainingRounds.get(played);
    if (!snapshot) {
      snapshot = {read:0, voids:[0, 0, 0, 0], remaining:[fullSuit, fullSuit, fullSuit, fullSuit]};
      trainingRounds.set(played, snapshot);
    }
    while (snapshot.read < played.length) observeTrick(played[snapshot.read++], snapshot.voids, snapshot.remaining);
    const voids = [...snapshot.voids], remaining = [...snapshot.remaining];
    observeTrick(table.trick, voids, remaining);
    return {hand:table.hand.map(card => idOf[card]), voids, remaining,
      trick:table.trick.map(({seat, card}) => ({seat, card:idOf[card]}))};
  }

  function sampleConstrainedDeals(ordered, candidates, slots, hands, limit) {
    const eligible = slots.filter(Boolean).length;
    const firstFree = ordered.findIndex(card => candidates[suitOf[card]].length === eligible);
    const restricted = firstFree === -1 ? ordered.length : firstFree;
    const cache = [];

    function completions(index, capacity) {
      if (index >= restricted) {
        return factorial[ordered.length - index] / capacity.reduce((product, count) => product * factorial[count], 1);
      }
      const key = capacity[0] | capacity[1] << 4 | capacity[2] << 8 | capacity[3] << 12;
      if (cache[key] !== undefined) return cache[key];
      let total = 0;
      for (const seat of candidates[suitOf[ordered[index]]]) {
        if (!capacity[seat]) continue;
        capacity[seat]--;
        total += completions(index + 1, capacity);
        capacity[seat]++;
      }
      return cache[key] = total;
    }

    if (!completions(0, slots)) return [];
    return Array.from({length:limit}, () => {
      const sample = hands(), capacity = [...slots];
      for (let i = 0; i < ordered.length; i++) {
        const card = ordered[i], allowed = candidates[suitOf[card]];
        const weights = allowed.map(seat => {
          if (!capacity[seat] || i >= restricted) return capacity[seat];
          capacity[seat]--;
          const count = completions(i + 1, capacity);
          capacity[seat]++;
          return count;
        });
        let draw = Math.random() * weights.reduce((sum, value) => sum + value, 0);
        const seat = allowed.find((_, index) => (draw -= weights[index]) < 0) ?? allowed[weights.findLastIndex(Boolean)];
        capacity[seat]--;
        sample[seat].push(card);
      }
      return sample.slice(0, 4);
    });
  }

  // Each completion is built from the unseen deck and public failures to follow suit.
  function possibleDeals(table, cards, limit, exact) {
    const slots = table.counts.map((count, i) => i === table.turn ? 0 : count);
    slots.push(cards.pool.length - slots.reduce((total, count) => total + count, 0));
    if (slots[4] < 0) return [];
    // The spare slot accounts for old saved games with incomplete trick history.
    const candidates = G.suits.map((_, suit) => [...seats, 4].filter(i => slots[i] > 0 && (i === 4 || !(cards.voids[i] & 1 << suit))));
    const order = (a, b) => candidates[suitOf[a]].length - candidates[suitOf[b]].length;
    const hands = () => seats.map(i => i === table.turn ? [...cards.hand] : []).concat([[]]);
    const samples = [];
    if (cards.pool.length <= 8) {
      const ordered = [...cards.pool].sort(order), sample = hands(), capacity = [...slots];
      function complete(index) {
        if (index === ordered.length) {samples.push(sample.slice(0, 4).map(hand => [...hand])); return;}
        const card = ordered[index];
        for (const seat of candidates[suitOf[card]]) {
          if (!capacity[seat]) continue;
          capacity[seat]--;
          sample[seat].push(card);
          complete(index + 1);
          sample[seat].pop();
          capacity[seat]++;
          if (samples.length > limit) return;
        }
      }
      complete(0);
      if (samples.length <= limit) return samples;
      samples.length = 0;
    }
    const eligible = slots.filter(Boolean).length;
    if (exact && slots[4] === 0 && candidates.some(group => group.length < eligible)) {
      return sampleConstrainedDeals([...cards.pool].sort(order), candidates, slots, hands, limit);
    }
    for (let attempt = 0; attempt < limit * 4 && samples.length < limit; attempt++) {
      const ordered = G.shuffle(cards.pool).sort(order), sample = hands(), capacity = [...slots];
      let valid = true;
      for (const card of ordered) {
        const group = candidates[suitOf[card]];
        const available = group.reduce((sum, i) => sum + capacity[i], 0);
        if (!available) {valid = false; break;}
        let slot = Math.floor(Math.random() * available);
        const seat = group.find(i => (slot -= capacity[i]) < 0);
        capacity[seat]--;
        sample[seat].push(card);
      }
      if (valid) samples.push(sample.slice(0, 4));
    }
    return samples;
  }

  function dealWeight(table, cards, sample, weights) {
    if (!weights) return 1;
    const chooser = next(table.dealer);
    let doubt = 0;
    for (const seat of seats) {
      if (seat === table.turn || sample[seat].length + cards.revealed[seat].length !== 13) continue;
      const raised = table.bids[seat] > G.minBid(table.scores[seat]);
      if (!raised && seat !== chooser) continue;
      const hand = [...sample[seat], ...cards.revealed[seat]].map(id => G.deck[id]);
      const strength = expectedTricks(hand, table.trump, weights);
      if (raised) doubt += .2 * Math.max(0, table.bids[seat] - strength - .75);
      if (seat === chooser) {
        const strongest = Math.max(...G.suits.map(suit => expectedTricks(hand, suit, weights)));
        doubt += .45 * (strongest - strength);
      }
    }
    return .25 + .75 * Math.exp(-doubt);
  }

  function leading(trick, trump) {
    let top = trick[0];
    for (let i = 1; i < trick.length; i++) if (beats(trick[i].card, top.card, trump)) top = trick[i];
    return top;
  }

  function pressure(bids, taken, left) {
    return bids.map((bid, seat) => {
      const short = bid - taken[seat];
      return short > 0 && short <= left ? 1 + Math.min(1.4, G.value(bid) / 12) : 0;
    });
  }

  function playCard(hand, table, seat, goal) {
    if (hand.length === 1) return hand[0];
    const {lead, top, winner, played, trump, remaining, voids} = table;
    const friend = partner(seat), ownNeed = goal[seat], friendNeed = goal[friend];
    let follows = false;
    const held = [0, 0, 0, 0];
    for (const card of hand) {
      const suit = suitOf[card];
      held[suit] |= bitOf[card];
      if (played && suit === lead) follows = true;
    }
    let chosen, strongest = -Infinity;
    for (const card of hand) {
      const suit = suitOf[card], rank = rankOf[card];
      if (follows && suit !== lead) continue;
      const otherCards = remaining[suit] & ~held[suit];
      const high = !(otherCards & ~((bitOf[card] << 1) - 1));
      let value = -cardCost(card, trump) * .6 - (high ? 6 : 0);
      if (!played) {
        const trumpOutside = remaining[trump] & ~held[trump];
        const enemyVoid = (voids[next(seat)] | voids[(seat + 3) % 4]) & 1 << suit;
        const friendVoid = voids[friend] & 1 << suit;
        const cutRisk = suit !== trump && trumpOutside && enemyVoid;
        if (ownNeed) value += (rank + (high ? 13 : 0) - (cutRisk ? 16 : 0)) * Math.min(1.7, ownNeed);
        if (friendNeed && suit !== trump) {
          value += (friendVoid && trumpOutside && !enemyVoid ? 13 : 4) * friendNeed / (1 + ownNeed);
        }
      } else if (beats(card, top, trump)) {
        const friendWinning = winner === friend;
        const gain = friendWinning ? (ownNeed - friendNeed) * 12 - 9 : 9 + ownNeed * 14 + goal[winner] * 7;
        value += gain * (played === 3 || high ? 1 : .63);
      }
      if (value > strongest) {strongest = value; chosen = card;}
    }
    return chosen;
  }

  function simulate(table, cards, sample, trump, bids, candidate, opening = table.turn, priorities = pressure) {
    const hands = sample.map(hand => [...hand]), taken = [...table.tricks];
    const top = leading(cards.trick, trump);
    const play = {lead:suitOf[cards.trick[0]?.card], top:top?.card, winner:top?.seat, played:cards.trick.length, trump,
      remaining:[...cards.remaining], voids:[...cards.voids]};
    let seat = opening;
    let goal = priorities(bids, taken, hands[seat].length);
    let first = true;
    while (hands[seat].length) {
      const hand = hands[seat];
      const card = first && candidate !== undefined ? candidate : playCard(hand, play, seat, goal);
      first = false;
      hand.splice(hand.indexOf(card), 1);
      const suit = suitOf[card];
      play.remaining[suit] &= ~bitOf[card];
      if (!play.played) play.lead = suit;
      else if (suit !== play.lead) play.voids[seat] |= 1 << play.lead;
      if (!play.played || beats(card, play.top, trump)) {play.top = card; play.winner = seat;}
      if (++play.played === 4) {
        seat = play.winner;
        taken[seat]++;
        play.played = 0;
        goal = priorities(bids, taken, hands[seat].length);
      } else seat = next(seat);
    }
    return taken;
  }

  function publicMove(table, cards, trump, bids) {
    const top = leading(cards.trick, trump);
    return G.deck[playCard(cards.hand, {lead:suitOf[cards.trick[0]?.card], top:top?.card, winner:top?.seat,
      played:cards.trick.length, trump, remaining:cards.remaining, voids:cards.voids},
    table.turn, pressure(bids, table.tricks, cards.hand.length))];
  }

  // Solve short endings inside one hypothetical deal at a time. Both pairs optimize the match result.
  function finishValue(table, cards, sample, trump, candidate, grade) {
    const hands = sample.map(hand => [...hand]), taken = [...table.tricks];
    const team = table.turn % 2;
    function play(seat, card, lead, top, winner, played, low, high) {
      if (!played || beats(card, top, trump)) {top = card; winner = seat;}
      if (played < 3) return search(next(seat), played ? lead : suitOf[card], top, winner, played + 1, low, high);
      taken[winner]++;
      const value = search(winner, undefined, undefined, undefined, 0, low, high);
      taken[winner]--;
      return value;
    }
    function search(seat, lead, top, winner, played, low, high) {
      const hand = hands[seat];
      if (!hand.length) return grade(taken);
      const follow = hand.some(card => suitOf[card] === lead);
      const ally = seat % 2 === team;
      let value = ally ? -Infinity : Infinity;
      for (let i = 0; i < hand.length; i++) {
        const card = hand[i];
        if (follow && suitOf[card] !== lead) continue;
        hand.splice(i, 1);
        const result = play(seat, card, lead, top, winner, played, low, high);
        hand.splice(i, 0, card);
        if (ally) {value = Math.max(value, result); low = Math.max(low, value);}
        else {value = Math.min(value, result); high = Math.min(high, value);}
        if (low >= high) break;
      }
      return value;
    }
    const {turn} = table;
    const top = leading(cards.trick, trump);
    hands[turn].splice(hands[turn].indexOf(candidate), 1);
    return play(turn, candidate, suitOf[cards.trick[0]?.card], top?.card, top?.seat, cards.trick.length, -Infinity, Infinity);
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

  function partnershipRoles(scores, bids) {
    const weights = [1, 1, 1, 1], priorities = [0, 0, 0, 0];
    for (const team of [0, 1]) {
      const leader = scores[team] >= scores[team + 2] ? team : team + 2, helper = partner(leader);
      const gap = scores[leader] - scores[helper];
      const priority = Math.min(15, Math.max(0, gap - 10));
      const stake = G.value(bids[helper]);
      // If the lower score needs its own contract to stay above zero, that contract enables the win.
      const needsSupport = scores[helper] - stake <= 0 && scores[helper] + stake > 0;
      priorities[leader] = needsSupport ? -priority : priority;
      priorities[helper] = -priorities[leader];
      weights[leader] = 1 + priority / 15 * (needsSupport ? -.20 : .34);
      weights[helper] = 1 + priority / 15 * (needsSupport ? .36 : -.22);
    }
    return {weights, priorities};
  }

  function encodePartnership(table, cards, features) {
    // The additional inputs encode the public signals from the last four tricks.
    const {turn} = table, friend = partner(turn);
    const recent = (table.played || []).slice(-4).filter(trick => trick.length === 4);
    const trump = G.suits.indexOf(table.trump);
    const highest = [0, 0, 0, 0];
    for (const card of cards.hand) highest[suitOf[card]] = Math.max(highest[suitOf[card]], card);
    for (const [index, trick] of recent.entries()) {
      const lead = suitOf[idOf[trick[0].card]];
      const discard = suitOf[idOf[trick.find(item => item.seat === friend).card]];
      if (trick[0].seat === friend && !(cards.voids[friend] & 1 << lead)) features[156 + lead] += index + 1;
      else if (discard !== lead && discard !== trump) features[160 + discard] += index + 1;
      const winner = G.winner(trick, table.trump);
      const winningCard = idOf[trick.find(item => item.seat === winner).card];
      if (winner % 2 !== turn % 2 && suitOf[winningCard] === lead && highest[lead] > winningCard) {
        features[164 + lead] += 4;
      }
    }
    const {priorities} = partnershipRoles(table.scores, table.bids);
    for (let index = 0; index < 4; index++) features[168 + index] = priorities[(turn + index) % 4];
  }

  function scorePressure(bids, outcomeValue, roles, respectCapacity) {
    const grades = Array.from({length:16}, (_, mask) => outcomeValue(bids.map((bid, seat) => mask & 1 << seat ? bid : 0)));
    // A contract's impact changes once another contract is made or unreachable.
    const cached = [];
    const capacityCache = respectCapacity ? new Map() : null;
    return (_, taken, left) => {
      let complete = 0, possible = 0, required = 0, packed = 0;
      for (const seat of seats) {
        const need = bids[seat] - taken[seat];
        if (need <= 0) complete |= 1 << seat;
        else if (need <= left) {
          possible |= 1 << seat;
          if (respectCapacity) {
            required += need;
            packed |= need << (seat * 4);
          }
        }
      }
      const key = complete | possible << 4;
      // Individually reachable bids can still compete for the same remaining tricks.
      const contested = respectCapacity && required > left;
      const capacityKey = packed | left << 16 | complete << 20;
      const existing = contested ? capacityCache.get(capacityKey) : cached[key];
      if (existing) return existing;
      const impact = [0, 0, 0, 0];
      const comparisons = contested ? [0, 0, 0, 0] : null;
      const cost = contested ? Array.from({length:16}, (_, mask) =>
        seats.reduce((sum, seat) => sum + (mask & 1 << seat ? (packed >> (seat * 4)) & 15 : 0), 0)) : null;
      for (let mask = possible;; mask = (mask - 1) & possible) {
        const result = grades[complete | mask];
        for (const seat of seats) {
          const bit = 1 << seat;
          if (possible & bit && !(mask & bit) && (!contested || cost[mask | bit] <= left)) {
            impact[seat] += Math.abs(grades[complete | mask | bit] - result);
            if (contested) comparisons[seat]++;
          }
        }
        if (mask === 0) break;
      }
      if (contested) for (const seat of seats) impact[seat] /= Math.max(1, comparisons[seat]);
      const total = impact.reduce((sum, value) => sum + value, 0);
      const count = seats.filter(seat => possible & 1 << seat).length;
      const goals = impact.map((value, seat) => {
        if (!(possible & 1 << seat)) return 0;
        const stake = 1 + Math.min(1.4, G.value(bids[seat]) / 12);
        const urgency = Math.max(.45, Math.min(2.8, total ? 1.4 * Math.sqrt(count * value / total) : 1.4));
        return (.40 * stake + .60 * urgency) * (roles?.[seat] ?? 1);
      });
      if (contested) capacityCache.set(capacityKey, goals);
      else cached[key] = goals;
      return goals;
    };
  }

  function trickTactics(table, cards, bids, trump, samples, weights, totalWeight, roles) {
    const {turn} = table, friend = partner(turn);
    const recent = (table.played || []).slice(-4).filter(trick => trick.length === 4);
    if (!cards.trick.length) {
      const hint = [0, 0, 0, 0];
      for (const [index, trick] of recent.entries()) {
        const lead = suitOf[idOf[trick[0].card]];
        const played = trick.find(item => item.seat === friend);
        if (!played) continue;
        const suit = suitOf[idOf[played.card]], recency = (index + 1) / recent.length;
        if (trick[0].seat === friend && !(cards.voids[friend] & 1 << lead)) hint[lead] += .55 * recency;
        else if (suit !== lead && suit !== trump) hint[suit] -= .20 * recency;
      }
      return card => hint[suitOf[card]] * roles[friend];
    }

    const top = leading(cards.trick, trump);
    const lead = suitOf[cards.trick[0].card];
    if (top.seat === friend) {
      const ranks = [0, 0, 0, 0];
      for (const card of cards.hand) ranks[suitOf[card]] = Math.max(ranks[suitOf[card]], rankOf[card]);
      return card => suitOf[card] !== lead && suitOf[card] !== trump && ranks[suitOf[card]] <= 8 ? .24 : 0;
    }
    const upcoming = [];
    for (let offset = 1; offset <= 3 - cards.trick.length; offset++) {
      const seat = (turn + offset) % 4;
      if (seat % 2 !== turn % 2) upcoming.push(seat);
    }
    const left = cards.hand.length;
    const missed = [];
    for (const trick of recent) {
      if (suitOf[idOf[trick[0].card]] !== lead) continue;
      const winner = G.winner(trick, table.trump);
      if (winner % 2 !== turn % 2) missed.push(idOf[trick.find(item => item.seat === winner).card]);
    }
    const needs = seat => {
      const needed = bids[seat] - table.tricks[seat];
      return needed > 0 && needed <= left ? needed : 0;
    };
    const rivalNeed = needs(top.seat), ownNeed = needs(turn);
    const deny = .35 + (rivalNeed ? roles[top.seat] * (rivalNeed === 1 ? 1.6 : .85) : 0)
      + (ownNeed ? roles[turn] * .65 : 0);
    return card => {
      if (!beats(card, top.card, trump)) return 0;
      const passes = suitOf[card] === lead ? missed.filter(previous => beats(card, previous, trump)).length : 0;
      const secure = samples.reduce((sum, sample, index) => {
        const canBeat = upcoming.some(seat => {
          const hand = sample[seat], follows = hand.some(held => suitOf[held] === lead);
          return hand.some(held => (!follows || suitOf[held] === lead) && beats(held, card, trump));
        });
        return sum + (canBeat ? 0 : weights[index]);
      }, 0);
      return secure / totalWeight * (deny + Math.min(2, passes) * .85);
    };
  }

  function redealCost(table, bids, bid) {
    const {turn, scores} = table;
    const ours = turn % 2, theirs = 1 - ours;
    const points = bids.map((value, seat) => G.value(seat === turn ? bid : value));
    if (points.reduce((a, b) => a + b, 0) < 11) return 0;
    const projected = scores.map((score, seat) => score + points[seat]);
    if (G.matchWinner(projected) === ours) return 0;
    if (points[ours] + points[ours + 2] <= points[theirs] + points[theirs + 2]) return Infinity;
    const toWin = team => Math.max(0, 41 - Math.max(scores[team], scores[team + 2]))
      + Math.max(0, 1 - Math.min(scores[team], scores[team + 2]));
    // A safe redeal is more valuable with a big lead, except when this deal can finish the match.
    return Math.min(3, Math.max(0, toWin(theirs) - toWin(ours)) / 10);
  }

  function chooseBid(table, cards, samples, bids, trump, model, evaluation, neural) {
    const {turn, hand} = table;
    const minimum = bids[turn], weights = model?.tricks;
    if (!samples.length) return minimum;
    const lastToBid = table.bids.every((bid, seat) => seat === turn || bid !== null);
    const canRedeal = (!model || model.protectRedeal) && lastToBid
      && bids.reduce((sum, bid) => sum + G.value(bid), 0) < 11;
    const estimate = weights ? expectedTricks(hand, table.trump, weights) : 4;
    const maximum = Math.min(13, Math.max(minimum, Math.ceil(estimate + 2)));
    const opening = next(table.dealer);
    const forecasts = samples.map(sample => bids.map((bid, seat) => {
      if (seat === turn || table.bids[seat] !== null || !weights) return bid;
      const estimate = expectedTricks(sample[seat].map(id => G.deck[id]), table.trump, weights);
      return forecastBid(model.bidPolicy, bid, estimate);
    }));
    const scorers = new Map();
    return best(Array.from({length:maximum - minimum + 1}, (_, i) => minimum + i), bid => {
      const risk = canRedeal ? redealCost(table, bids, bid) : 0;
      if (risk === Infinity) return -Infinity;
      let total = 0;
      for (let i = 0; i < samples.length; i++) {
        const proposed = forecasts[i].map((forecast, seat) => seat === turn ? bid : forecast);
        if (proposed.reduce((sum, value) => sum + G.value(value), 0) < 11) {total -= .25; continue;}
        const key = proposed.reduce((mask, value, seat) => mask | (value << (seat * 4)), 0);
        if (!scorers.has(key)) scorers.set(key, outcome(table, proposed, evaluation));
        const taken = simulate(table, cards, samples[i], trump, proposed, undefined, opening);
        total += scorers.get(key)(taken);
      }
      const overbid = Math.max(0, bid - Math.max(minimum, estimate + .5));
      return total / samples.length - .18 * bid - (model?.bidWeight ?? 0) * overbid + neural(55 + bid) - risk;
    });
  }

  let modelRequested = false;
  function loadLocalModel() {
    if (modelRequested || globalThis.FortyOneBotModel || typeof document === "undefined") return;
    const src = document.querySelector('meta[name="local-bot-model"]')?.content;
    if (!src) return;
    modelRequested = true;
    const script = document.createElement("script");
    script.src = src;
    script.onerror = () => {modelRequested = false; script.remove();};
    document.head.append(script);
  }

  function choose(table, {model = typeof module === "undefined" ? globalThis.FortyOneBotModel : null, sampleLimit} = {}) {
    const {hand, turn, phase, trump, trick} = table;
    if (phase === "roll") return {type:phase};
    const bids = table.bids.map((bid, i) => bid ?? G.minBid(table.scores[i]));
    const friend = partner(turn), trumpId = G.suits.indexOf(trump);
    const tactics = model?.teamTactics ?? 0;
    let options = phase === "play" ? G.legal(hand, trick) : [];
    if (phase === "play" && trick.length === 3 && table.tricks[turn] >= bids[turn]
        && table.tricks[friend] < bids[friend] && (!tactics || bids[friend] - table.tricks[friend] <= hand.length)
        && G.winner(trick, trump) === friend) {
      const pass = options.filter(card => G.winner([...trick, {seat:turn, card}], trump) === friend);
      if (pass.length) options = pass;
    }
    if (options.length === 1) return {type:phase, value:options[0]};
    const cards = publicCards(table);
    let limit = sampleLimit ?? (phase === "play" && hand.length > 8 ? 18 : 26);
    if (phase === "play" && model?.extraPlaySamples) {
      limit = Math.max(limit, Math.min(model.extraPlaySamples, Math.floor(620 / (hand.length * options.length))));
    }
    const racing = phase === "play" && model?.searchRacing && limit >= 8 && options.length >= 4 && hand.length >= 5;
    const screening = racing ? Math.max(6, Math.ceil(limit / 2)) : 0;
    const finalists = racing ? Math.ceil(options.length / 2) : 0;
    const sampleBudget = racing ? Math.max(limit, Math.min(44, screening + Math.floor((limit - screening) * options.length / finalists))) : limit;
    const samples = possibleDeals(table, cards, sampleBudget, phase === "play" && model?.exactDeals);
    const network = phase === "play" ? model?.playNetwork ?? model?.teamNetwork : model?.teamNetwork;
    const neural = teamValue(table, cards, network);
    const evaluation = model?.position && model.mix
      ? {...model, initial:Math.tanh(dot(positionFeatures(table.scores, turn % 2), model.position) / 2)} : null;
    if (phase === "trump") {
      const value = best(G.suits, suit => {
        const strength = hand.reduce((sum, card) => sum + (G.suit(card) === suit ? 1 + G.rank(card) / 18 : 0), 0);
        const learned = model?.tricks ? expectedTricks(hand, suit, model.tricks) * (model.trumpWeight ?? 0) : 0;
        return samples.reduce((sum, sample) => {
          const taken = simulate(table, cards, sample, G.suits.indexOf(suit), bids);
          return sum + taken[turn] + .6 * taken[friend];
        }, strength + (learned + neural(52 + G.suits.indexOf(suit))) * Math.max(1, samples.length));
      });
      return {type:phase, value};
    }
    if (phase === "bid") {
      return {type:phase, value:chooseBid(table, cards, samples, bids, trumpId, model, evaluation, neural)};
    }
    if (!samples.length) {
      const safe = publicMove(table, cards, trumpId, bids);
      return {type:phase, value:options.includes(safe) ? safe : options.at(-1)};
    }
    const score = outcome(table, bids, evaluation);
    const roles = tactics ? partnershipRoles(table.scores, bids).weights : null;
    const priorities = model?.scorePressure ? scorePressure(bids, score, roles, model.capacityPressure) : pressure;
    const grade = taken => score(taken) + .14 * (Math.min(bids[turn], taken[turn]) + Math.min(bids[friend], taken[friend]));
    const weights = samples.map(sample => dealWeight(table, cards, sample, model?.tricks));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const immediate = tactics ? trickTactics(table, cards, bids, trumpId, samples, weights, totalWeight, roles) : null;
    const search = (id, from, until, sum = 0) => {
      for (let i = from; i < until; i++) {
        const result = hand.length <= 2 ? finishValue(table, cards, samples[i], trumpId, id, grade)
          : grade(simulate(table, cards, samples[i], trumpId, bids, id, turn, priorities));
        sum += weights[i] * result;
      }
      return sum;
    };
    if (racing && samples.length > limit) {
      // Check every move on the same first deals, then spend the remaining search on the finalists.
      const screenWeight = weights.slice(0, screening).reduce((sum, weight) => sum + weight, 0);
      const ranked = options.map(card => {
        const id = idOf[card], sum = search(id, 0, screening);
        const bonus = -.012 * cardCost(id, trumpId) + neural(id) + (immediate ? tactics * immediate(id) : 0);
        return {card, id, bonus, sum, score:sum / screenWeight + bonus};
      }).sort((a, b) => b.score - a.score).slice(0, finalists);
      const result = best(ranked, move => search(move.id, screening, samples.length, move.sum) / totalWeight + move.bonus);
      return {type:phase, value:result.card};
    }
    const value = best(options, card => {
      const id = idOf[card];
      return search(id, 0, samples.length) / totalWeight - .012 * cardCost(id, trumpId) + neural(id) + (immediate ? tactics * immediate(id) : 0);
    });
    return {type:phase, value};
  }
  function trainingAction(table, weights, aggression, exploration) {
    const {hand, turn, phase, trump, trick, bids, scores} = table;
    if (phase === "roll") return {type:phase};
    if (phase === "trump") return {type:phase, value:Math.random() < exploration ? G.shuffle(G.suits)[0]
      : best(G.suits, suit => expectedTricks(hand, suit, weights))};
    if (phase === "bid") {
      const aim = expectedTricks(hand, trump, weights) + aggression + (Math.random() - .5) * exploration * 6;
      const value = Math.max(G.minBid(scores[turn]), Math.min(13, Math.floor(aim + .22)));
      return {type:phase, value};
    }
    const options = G.legal(hand, trick);
    if (options.length === 1) return {type:phase, value:options[0]};
    const value = Math.random() < exploration ? options[Math.floor(Math.random() * options.length)]
      : publicMove(table, trainingCards(table), G.suits.indexOf(trump), bids);
    return {type:phase, value};
  }

  return {choose, handFeatures, positionFeatures, trainingAction, teamFeatures, loadLocalModel, bidBucket};
})(typeof module === "undefined" ? FortyOne : require("./game.js"));
if (typeof module !== "undefined") module.exports = TableBot;
