"use strict";
const FortyOne = (() => {
  const suits = ["c", "h", "s", "d"];
  const deck = Object.freeze(suits.flatMap(s => Array.from({length: 13}, (_, i) => s + (i + 2))));
  const symbols = { s: "♠", h: "♥", c: "♣", d: "♦" };
  const suitNames = { c: "Крести", h: "Черви", s: "Пики", d: "Буби" };
  const diceResultDelay = 4500;
  const trickDisplayDelay = 2000;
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
  function randomBelow(max) {
    const byte = new Uint8Array(1), limit = 256 - 256 % max;
    do {crypto.getRandomValues(byte);} while (byte[0] >= limit);
    return byte[0] % max;
  }
  function seatOrder(occupied, high = null) {
    const seats = [0, 1, 2, 3], choices = [];
    const full = occupied.every(Boolean);
    for (const first of seats) for (const second of seats) {
      if (first === second) continue;
      const [a, b] = seats.filter(i => i !== first && i !== second);
      for (const order of [[first, second, a, b], [first, second, b, a]]) {
        if (high && high.includes(order[0]) !== high.includes(order[2])) continue;
        // Everyone sees their own avatar at the bottom. Rotating a full table looks identical.
        const changed = full ? order.some((old, i) => old !== (first + i) % 4)
          : order.some((old, i) => occupied[old] !== occupied[i]);
        if (changed) choices.push(order);
      }
    }
    return choices.length ? choices[randomBelow(choices.length)] : seats;
  }
  function startSeatDraw() {
    const contenders = [0,1,2,3];
    return {stock:shuffle(deck), cards:[null,null,null,null], contenders, waiting:[...contenders], high:[], round:1};
  }
  function drawSeatCard(draw, seat) {
    if (!draw.waiting.includes(seat)) return;
    if (!draw.stock.length) draw.stock = shuffle(deck.filter(card => !draw.cards.includes(card)));
    draw.cards[seat] = draw.stock.pop();
    draw.waiting = draw.waiting.filter(i => i !== seat);
    if (draw.waiting.length) return;
    const needed = 2 - draw.high.length;
    const order = [...draw.contenders].sort((a, b) => rank(draw.cards[b]) - rank(draw.cards[a]));
    const boundary = rank(draw.cards[order[needed - 1]]);
    if (boundary === rank(draw.cards[order[needed]])) {
      draw.high.push(...order.filter(i => rank(draw.cards[i]) > boundary));
      draw.contenders = order.filter(i => rank(draw.cards[i]) === boundary);
      draw.waiting = [...draw.contenders];
      draw.round++;
    } else draw.high.push(...order.slice(0, needed));
  }
  function round(old, dealer, hands) {
    return { hands, dealer, startedAt:old ? old.startedAt : Date.now(), turn: dealer === null ? null : next(dealer), phase: "trump", trump: null,
      bids: Array(4).fill(null), tricks: [0,0,0,0], scores: old ? [...old.scores] : [0,0,0,0],
      number: old ? old.number + 1 : 1, trick: [], played: [], delta: [], winningTeam: null, history: old?.history ?? [] };
  }
  function deal(old, firstDealer = null) {
    const dealer = old ? next(old.dealer) : firstDealer ?? randomBelow(4);
    const shuffled = shuffle(deck);
    const hands = Array.from({length: 4}, (_, i) => shuffled.slice(i * 13, i * 13 + 13).sort(compareCards));
    const game = round(old, dealer, hands);
    if (old?.played?.length) game.previousDealLastTrick = old.played.at(-1);
    return game;
  }
  function startDice(scores = [0,0,0,0]) {
    const turn = randomBelow(4);
    const order = Array.from({length:4}, (_, i) => (turn + i) % 4);
    return {...round(null, null, [[], [], [], []]), scores:[...scores], turn, phase:"roll",
      dice:{order, rolls:[null, null, null, null], last:null, round:1}};
  }
  function diceLeaders(dice) {
    const sum = seat => dice.rolls[seat][0] + dice.rolls[seat][1];
    const highest = Math.max(...dice.order.map(sum));
    return dice.order.filter(seat => sum(seat) === highest);
  }
  function finishDice(g) {
    if (g.pause || g.phase !== "roll-result") return;
    const leaders = diceLeaders(g.dice);
    if (leaders.length === 1) Object.assign(g, deal(null, (leaders[0] + 3) % 4), {dice:null, scores:g.scores, startedAt:g.startedAt});
    else {
      g.turn = leaders[0];
      g.phase = "roll";
      g.dice = {order:leaders, rolls:[null, null, null, null], last:null, round:g.dice.round + 1};
    }
  }

  function legal(hand, trick) {
    if (!trick.length) return hand;
    const following = hand.filter(c => suit(c) === suit(trick[0].card));
    return following.length ? following : hand;
  }
  function beats(card, leading, trump) {
    const a = suit(card), b = suit(leading);
    return (a === b && rank(card) > rank(leading)) || (a === trump && b !== trump);
  }
  function winner(trick, trump) {
    return trick.reduce((best, play) => beats(play.card, best.card, trump) ? play : best).seat;
  }
  function cutStats(tricks, trump) {
    const cuts = [0,0,0,0], cutChances = [0,0,0,0];
    for (const [first, ...replies] of tricks) {
      let leading = first;
      for (const play of replies) {
        const againstRival = play.seat % 2 !== leading.seat % 2;
        if (againstRival) cutChances[play.seat]++;
        if (!beats(play.card, leading.card, trump)) continue;
        if (againstRival) cuts[play.seat]++;
        leading = play;
      }
    }
    return {cuts, cutChances};
  }
  function cutSound(trick, previousTricks, trump) {
    if (trick.length < 2) return null;
    const play = trick.at(-1);
    const leaderSeat = winner(trick.slice(0, -1), trump);
    const leading = trick.find(move => move.seat === leaderSeat).card;
    if (!beats(play.card, leading, trump)) return null;
    const ledSuit = suit(trick[0].card);
    const ruffed = suit(play.card) === trump && suit(leading) !== trump;
    if (ruffed && !previousTricks.some(earlier => suit(earlier[0].card) === ledSuit)) return "first";
    return rank(play.card) >= 12 && rank(leading) >= 12 ? "high" : null;
  }
  function act(g, seat, action) {
    if (g.pause || !action || seat !== g.turn || action.type !== g.phase) return false;
    const pick = action.value;
    if (g.phase === "roll") {
      g.dice.rolls[seat] = [randomBelow(6) + 1, randomBelow(6) + 1];
      g.dice.last = seat;
      const nextSeat = g.dice.order.find(i => g.dice.rolls[i] === null);
      if (nextSeat === undefined) g.phase = "roll-result";
      else g.turn = nextSeat;
    } else if (g.phase === "trump" && suits.includes(pick)) {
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
    (g.played ??= []).push(g.trick);
    g.trick = [];
    const remaining = g.hands[0].length;
    const needed = g.bids.map((bid, i) => Math.max(0, bid - g.tricks[i]));
    const delta = g.bids.map((bid, i) => value(bid) * (needed[i] ? -1 : 1));
    const scores = g.scores.map((score, i) => score + delta[i]);
    const team = matchWinner(scores);
    if (remaining) {
      if (needed.every(count => count === 0)) g.earlyFinish = "homes";
      else if (team !== null && winnerIsSet(team, scores, delta, needed, remaining)) g.earlyFinish = "win";
      else {g.phase = "play"; return;}
    }
    g.delta = delta;
    g.scores = scores;
    g.history ??= [];
    g.history.push({number:g.number, names, bids:[...g.bids], tricks:[...g.tricks], delta:[...g.delta], scores:[...g.scores], completedAt:Date.now(),
      ...cutStats(g.played, g.trump)});
    g.winningTeam = team;
    g.phase = g.winningTeam === null ? "result" : "over";
    if (g.phase === "over") g.finishedAt = g.history.at(-1).completedAt;
  }
  function winnerIsSet(team, scores, delta, needed, remaining) {
    const candidates = needed.map((count, i) => i).filter(i => needed[i] > 0 && needed[i] <= remaining);
    // Once a contract is met it cannot be lost. Test every affordable set of additional contracts.
    for (let mask = 1; mask < (1 << candidates.length); mask++) {
      const possible = [...scores];
      let cost = 0;
      candidates.forEach((seat, i) => {
        if (mask & (1 << i)) {
          cost += needed[seat];
          possible[seat] -= 2 * delta[seat];
        }
      });
      if (cost <= remaining && matchWinner(possible) !== team) return false;
    }
    return true;
  }
  function matchWinner(scores) {
    const totals = [0, 1].map(i => {
      const a = scores[i], b = scores[i + 2];
      return Math.max(a, b) >= 41 && Math.min(a, b) > 0 ? a + b : -Infinity;
    });
    return totals[0] === totals[1] ? null : Number(totals[1] > totals[0]);
  }
  function view(g, seat) {
    const {hands, ...rest} = g;
    const revealed = g.earlyFinish && (g.phase === "result" || g.phase === "over");
    return {...rest, pause: g.pause ?? null, hand: seat === null ? [] : [...hands[seat]].sort(compareCards),
      counts: hands.map(h => h.length), ...(revealed ? {revealedHands:hands.map(hand => [...hand])} : {})};
  }
  return {suits, symbols, suitNames, deck, suit, rank, face, value, minBid, compareCards, shuffle, seatOrder, startSeatDraw, drawSeatCard, deal, startDice, diceLeaders, diceResultDelay, trickDisplayDelay,
    finishDice, legal, winner, act, collect, matchWinner, cutStats, cutSound, view};
})();
if (typeof module !== "undefined") module.exports = FortyOne;
