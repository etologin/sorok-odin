"use strict";

const {writeFileSync} = require("node:fs");
const {join, resolve} = require("node:path");
const {Worker, isMainThread, parentPort, workerData} = require("node:worker_threads");
const {availableParallelism} = require("node:os");
const G = require("../game.js");
const B = require("../bot.js");

const seats = [0, 1, 2, 3];
const names = ["Бот 1", "Бот 2", "Бот 3", "Бот 4"];
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

function random(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let number = Math.imul(seed ^ seed >>> 15, seed | 1);
    number ^= number + Math.imul(number ^ number >>> 7, number | 61);
    return ((number ^ number >>> 14) >>> 0) / 4294967296;
  };
}

// Keep the deal sequence independent from the agents' sampling, so a comparison can swap sides on the same deals.
function play(seed, agents, learn, measure = false) {
  const cards = random(seed), decisions = seats.map(seat => random(seed ^ Math.imul(seat + 1, 0x54DBD183)));
  const oldRandom = Math.random, oldCrypto = crypto.getRandomValues;
  let rounds = 0, redeals = 0;
  const pairContracts = [0, 0];
  const positions = [], features = [];
  Math.random = cards;
  crypto.getRandomValues = buffer => {
    for (let i = 0; i < buffer.length; i++) buffer[i] = Math.floor(cards() * 256);
    return buffer;
  };
  try {
    let game = G.startDice();
    while (game.phase !== "over" && game.number <= 300) {
      if (game.phase === "roll-result") {
        Math.random = cards;
        G.finishDice(game);
      } else if (game.phase === "trick") {
        G.collect(game, names);
        if (game.phase === "result" || game.phase === "over") {
          rounds++;
          if (measure) for (const team of [0, 1]) {
            if (game.tricks[team] >= game.bids[team] && game.tricks[team + 2] >= game.bids[team + 2]) pairContracts[team]++;
          }
          if (learn) {
            for (const seat of seats) learn.trick(features[seat], game.tricks[seat]);
            if (game.phase === "result") positions.push(B.positionFeatures(game.scores, 0));
          }
        }
      } else if (game.phase === "result" || game.phase === "redeal") {
        if (game.phase === "redeal") redeals++;
        Math.random = cards;
        game = G.deal(game);
      } else {
        Math.random = decisions[game.turn];
        const view = G.view(game, game.turn);
        if (learn && view.phase === "bid") features[game.turn] = B.handFeatures(view.hand, view.trump);
        if (!G.act(game, game.turn, agents[game.turn](view))) {
          throw new Error(`Недопустимое действие в фазе ${game.phase}, игра ${seed}`);
        }
      }
    }
    if (learn && game.phase === "over") learn.game(positions, game.winningTeam === 0 ? 1 : 0);
    return {winner:game.winningTeam, rounds, redeals, pairContracts};
  } finally {
    Math.random = oldRandom;
    crypto.getRandomValues = oldCrypto;
  }
}

function trickRegression(size) {
  const gram = Array.from({length:size}, () => new Float64Array(size));
  const target = new Float64Array(size);
  return {
    record(features, taken) {
      for (let i = 0; i < size; i++) {
        target[i] += features[i] * taken;
        for (let j = 0; j < size; j++) gram[i][j] += features[i] * features[j];
      }
    },
    snapshot:() => ({gram, target}),
    merge(other) {
      for (let i = 0; i < size; i++) {
        target[i] += other.target[i];
        for (let j = 0; j < size; j++) gram[i][j] += other.gram[i][j];
      }
    },
    fit() {
      const rows = gram.map((row, i) => [...row, target[i]]);
      for (let i = 0; i < size; i++) rows[i][i] += 10;
      for (let i = 0; i < size; i++) {
        const factor = rows[i][i];
        for (let k = i; k <= size; k++) rows[i][k] /= factor;
        for (let j = 0; j < size; j++) {
          if (j === i) continue;
          const subtract = rows[j][i];
          for (let k = i; k <= size; k++) rows[j][k] -= subtract * rows[i][k];
        }
      }
      return rows.map(row => row[size]);
    }
  };
}

function positionRegression(positions, weights, rng) {
  for (let epoch = 0; epoch < 6; epoch++) {
    const iterations = Math.min(positions.length * 2, 180000);
    const step = .018 / (1 + epoch * .6);
    for (let i = 0; i < iterations; i++) {
      const {features, win} = positions[Math.floor(rng() * positions.length)];
      const predicted = 1 / (1 + Math.exp(-dot(features, weights)));
      for (let j = 0; j < weights.length; j++) weights[j] += step * ((win - predicted) * features[j] - .0002 * weights[j]);
    }
  }
}

function train(games, seed) {
  const rng = random(seed);
  const positions = [];
  let tricks = [0, .56, .46, .22, .85, .57, .28, -.12, .23, .18];
  const value = B.positionFeatures([0, 0, 0, 0], 0).map(() => 0);
  const samples = trickRegression(tricks.length);
  const learn = {
    trick: samples.record,
    game: (states, win) => {for (const features of states) positions.push({features, win});}
  };
  let completed = 0, discarded = 0, rounds = 0, redeals = 0;
  const aim = [-.48, -.12, .20, .54];
  while (completed < games) {
    const shift = completed % 4;
    const agents = seats.map(seat => {
      const variant = (seat + shift) % 4;
      return view => B.trainingAction(view, tricks, aim[variant], .06 + variant * .035);
    });
    const result = play(Math.floor(rng() * 4294967296), agents, learn);
    if (result.winner === null) {discarded++; continue;}
    completed++;
    rounds += result.rounds;
    redeals += result.redeals;
    if (completed % 1500 === 0 || completed === games) {
      tricks = samples.fit();
      positionRegression(positions, value, rng);
      console.log(`Сыграно ${completed}/${games} полных партий, ${rounds} раздач`);
    }
  }
  return {tricks, position:value, mix:.90, trumpWeight:.45, bidWeight:.85,
    training:{games:completed, rounds, redeals, positions:positions.length, discarded, seed}};
}

function trainPart({first, games, seed, tricks}) {
  const samples = trickRegression(tricks.length), positions = [];
  const select = random(seed ^ Math.imul(first + 1, 0x449851A7));
  const stats = {games, rounds:0, redeals:0, positions:0, discarded:0};
  const learn = {trick:samples.record, game(states, win) {
    stats.positions += states.length;
    for (const features of states) if (select() < .08) positions.push({features, win});
  }};
  const aggression = [-.48, -.12, .20, .54];
  for (let i = 0; i < games; i++) {
    const index = first + i;
    const agents = seats.map(seat => {
      const variant = (seat + index) % 4;
      return view => B.trainingAction(view, tricks, aggression[variant], .06 + variant * .035);
    });
    let roundSeed = (seed + Math.imul(index, 0x9E3779B1)) >>> 0;
    for (;;) {
      const result = play(roundSeed, agents, learn);
      if (result.winner !== null) {stats.rounds += result.rounds; stats.redeals += result.redeals; break;}
      stats.discarded++;
      roundSeed = (roundSeed + 0x7F4A7C15) >>> 0;
    }
  }
  return {stats, positions, tricks:samples.snapshot()};
}

function runWorker(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {workerData:data});
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => {if (code) reject(new Error(`Ошибка проверки ботов ${code}`));});
  });
}

function observeBids({indices, seed, model, sampleLimit}) {
  const counts = Array.from({length:40}, () => Array(12).fill(0));
  let rounds = 0, finished = 0, guesses = 0, bids = 0, pairContracts = 0;
  for (const index of indices) {
    const agents = seats.map(() => view => {
      const action = B.choose(view, {model, sampleLimit});
      if (view.phase === "bid") {
        const minimum = G.minBid(view.scores[view.turn]);
        const strength = Math.max(0, Math.min(13, dot(B.handFeatures(view.hand, view.trump), model.tricks)));
        counts[B.bidBucket(minimum, strength)][action.value - minimum]++;
        guesses += action.value === Math.max(minimum, Math.min(13, Math.floor(strength + .25)));
        bids++;
      }
      return action;
    });
    const result = play((seed + Math.imul(index, 0x9E3779B1)) >>> 0, agents, null, true);
    finished += result.winner !== null;
    rounds += result.rounds;
    pairContracts += result.pairContracts[0] + result.pairContracts[1];
  }
  return {counts, finished, rounds, bids, guesses, pairContracts};
}

async function learnBids(games, seed, workerCount, sampleLimit, model) {
  const groups = Array.from({length:Math.min(workerCount, games)}, () => []);
  for (let i = 0; i < games; i++) groups[i % groups.length].push(i);
  const parts = await Promise.all(groups.map(indices => runWorker({mode:"learn-bids", indices, seed, model, sampleLimit})));
  const training = Object.fromEntries(["finished", "rounds", "bids", "guesses", "pairContracts"].map(key =>
    [key, parts.reduce((total, part) => total + part[key], 0)]));
  const bidPolicy = parts[0].counts.map((row, i) => {
    const counts = row.map((_, offset) => parts.reduce((total, part) => total + part.counts[i][offset], 0));
    const total = counts.reduce((sum, count) => sum + count, 0);
    if (total < 18) return [];
    let sum = 0;
    return counts.slice(0, counts.findLastIndex(Boolean) + 1).map(count => (sum += count) / total);
  });
  console.log(JSON.stringify({seed, ...training}));
  return {...model, bidPolicy, protectRedeal:true, bidPolicyTraining:{seed, ...training}};
}

async function continueTraining(games, seed, workers, model) {
  const allTricks = trickRegression(model.tricks.length), positions = [];
  const fitRandom = random(seed ^ 0x31AEC01C);
  const stats = {games:0, rounds:0, redeals:0, positions:0, discarded:0, seed, previousGames:model.training?.games ?? 0};
  const position = [...model.position];
  let tricks = model.tricks;
  while (stats.games < games) {
    const count = Math.min(games - stats.games, 10000);
    const jobs = Math.min(count, workers), first = stats.games;
    const batch = await Promise.all(Array.from({length:jobs}, (_, i) => {
      const start = Math.floor(i * count / jobs);
      return runWorker({mode:"continue", first:first + start, games:Math.floor((i + 1) * count / jobs) - start, seed, tricks});
    }));
    for (const part of batch) {
      for (const name of Object.keys(part.stats)) stats[name] += part.stats[name];
      allTricks.merge(part.tricks);
      for (const entry of part.positions) positions.push(entry);
    }
    tricks = allTricks.fit();
    if (positions.length) positionRegression(positions, position, fitRandom);
    console.log(`Сыграно ${stats.games}/${games} полных партий, ${stats.rounds} раздач`);
  }
  return {...model, tricks, position, training:stats};
}

function comparePart({indices, seed, model, reference = null, sampleLimit}) {
  const totals = {newWins:0, originalWins:0, unfinished:0, rounds:0, bothWon:0, bothLost:0, split:0,
    newPairContracts:0, originalPairContracts:0};
  for (const index of indices) {
    const sameDeals = (seed + Math.imul(index, 0x9E3779B1)) >>> 0;
    let wins = 0, unfinished = false;
    for (const team of [0,1]) {
      const agents = seats.map(seat => view => B.choose(view, {model:seat % 2 === team ? model : reference, sampleLimit}));
      const {winner, rounds, pairContracts} = play(sameDeals, agents, null, true);
      totals.rounds += rounds;
      totals.newPairContracts += pairContracts[team];
      totals.originalPairContracts += pairContracts[1 - team];
      if (winner === null) {totals.unfinished++; unfinished = true;}
      else if (winner === team) {totals.newWins++; wins++;}
      else totals.originalWins++;
    }
    if (!unfinished) totals[wins === 2 ? "bothWon" : wins === 0 ? "bothLost" : "split"]++;
  }
  return totals;
}

async function compare(pairs, seed, workerCount, sampleLimit, model, reference) {
  const groups = Array.from({length:Math.min(workerCount, pairs)}, () => []);
  for (let i = 0; i < pairs; i++) groups[i % groups.length].push(i);
  const start = Date.now();
  const result = await Promise.all(groups.map(indices => runWorker({indices, seed, model, reference, sampleLimit})));
  const totals = Object.fromEntries(Object.keys(result[0]).map(key => [key, result.reduce((sum, part) => sum + part[key], 0)]));
  console.log(JSON.stringify({...totals, pairs, seed, sampleLimit, seconds:Math.round((Date.now() - start) / 1000),
    weights:{mix:model.mix, trump:model.trumpWeight, bid:model.bidWeight}}));
}

function writeModel(file, model) {
  const source = `// Generated by scripts/train-bots.cjs.\nglobalThis.FortyOneBotModel = ${JSON.stringify(model, (_, value) =>
    typeof value === "number" ? Number(value.toFixed(6)) : value, 2)};\n`;
  writeFileSync(file, source);
  console.log(JSON.stringify(model.training));
}

function readModel(file) {
  const path = require.resolve(resolve(file));
  delete require.cache[path];
  require(path);
  return structuredClone(globalThis.FortyOneBotModel);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const current = join(__dirname, "../bot-model.js");
  if (["continue", "head-to-head", "learn-bids"].includes(command)) {
    const [candidate, reference, count, startingSeed, workerCount, limit] = args;
    const games = Number(count ?? (command === "continue" ? 100000 : 500));
    const seed = Number(startingSeed ?? (command === "continue" ? 51892094 : 290817509));
    const workers = Number(workerCount ?? Math.min(8, availableParallelism()));
    const samples = Number(limit ?? 12);
    if (!candidate || ![games, workers, samples].every(n => Number.isSafeInteger(n) && n > 0)
        || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error("Проверь путь к модели и параметры запуска.");
    const baseline = readModel(reference || current);
    if (command !== "head-to-head") {
      if (resolve(candidate) === resolve(reference || current)) throw new Error("Укажи отдельный файл для новой модели.");
      const trained = command === "learn-bids" ? await learnBids(games, seed, workers, samples, baseline)
        : await continueTraining(games, seed, workers, baseline);
      writeModel(resolve(candidate), trained);
    } else await compare(games, seed, workers, samples, readModel(candidate), baseline);
    return;
  }
  const [mode, count, seedArg, workers, limit, mix, trump, bid] = process.argv.slice(2);
  const seed = Number(seedArg ?? (mode === "train" ? 41041 : 794131));
  const games = Number(count ?? (mode === "train" ? 12000 : 80));
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff || !Number.isSafeInteger(games) || games < 1) {
    throw new Error("Укажи положительное целое число партий и начальное число генератора от 0 до 4294967295.");
  }
  if (mode === "train") {
    writeModel(current, train(games, seed));
  } else if (mode === "compare") {
    require("../bot-model.js");
    const model = {...globalThis.FortyOneBotModel};
    if (mix !== undefined) model.mix = Number(mix);
    if (trump !== undefined) model.trumpWeight = Number(trump);
    if (bid !== undefined) model.bidWeight = Number(bid);
    const threads = Number(workers ?? Math.min(8, availableParallelism())), samples = Number(limit ?? 0);
    if (!Number.isSafeInteger(threads) || threads < 1 || !Number.isSafeInteger(samples) || samples < 0
        || ![model.mix, model.trumpWeight, model.bidWeight].every(value => Number.isFinite(value) && value >= 0) || model.mix > 1) {
      throw new Error("Проверь число потоков, размер выборки и веса модели.");
    }
    await compare(games, seed, threads, samples || undefined, model);
  } else {
    console.log("node scripts/train-bots.cjs train [games] [seed]\nnode scripts/train-bots.cjs compare [pairs] [seed] [workers] [sampleLimit] [mix] [trumpWeight] [bidWeight]");
    console.log("node scripts/train-bots.cjs continue <candidate> <reference> [games] [seed] [workers]\nnode scripts/train-bots.cjs head-to-head <candidate> <reference> [pairs] [seed] [workers] [sampleLimit]");
    console.log("node scripts/train-bots.cjs learn-bids <candidate> <reference> [games] [seed] [workers] [sampleLimit]");
  }
}

if (!isMainThread) {
  const task = workerData.mode === "continue" ? trainPart : workerData.mode === "learn-bids" ? observeBids : comparePart;
  parentPort.postMessage(task(workerData));
}
else main().catch(error => {console.error(error);process.exitCode = 1;});
