"use strict";

const {writeFileSync} = require("node:fs");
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
function play(seed, agents, learn) {
  const cards = random(seed), decisions = random(seed ^ 0x54DBD183);
  const oldRandom = Math.random, oldCrypto = crypto.getRandomValues;
  let rounds = 0, redeals = 0;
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
        Math.random = decisions;
        const view = G.view(game, game.turn);
        if (learn && view.phase === "bid") features[game.turn] = B.handFeatures(view.hand, view.trump);
        if (!G.act(game, game.turn, agents[game.turn](view))) {
          throw new Error(`Недопустимое действие в фазе ${game.phase}, игра ${seed}`);
        }
      }
    }
    if (learn && game.phase === "over") learn.game(positions, game.winningTeam === 0 ? 1 : 0);
    return {winner:game.winningTeam, rounds, redeals};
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

function comparePart({indices, seed, model, sampleLimit}) {
  const totals = {newWins:0, originalWins:0, unfinished:0, rounds:0};
  for (const index of indices) {
    const sameDeals = (seed + Math.imul(index, 0x9E3779B1)) >>> 0;
    for (const team of [0,1]) {
      const agents = seats.map(seat => view => B.choose(view, {model:seat % 2 === team ? model : null, sampleLimit}));
      const {winner, rounds} = play(sameDeals, agents);
      totals.rounds += rounds;
      if (winner === null) totals.unfinished++;
      else if (winner === team) totals.newWins++;
      else totals.originalWins++;
    }
  }
  return totals;
}

async function compare(pairs, seed, workerCount, sampleLimit, model) {
  const groups = Array.from({length:Math.min(workerCount, pairs)}, () => []);
  for (let i = 0; i < pairs; i++) groups[i % groups.length].push(i);
  const start = Date.now();
  const result = await Promise.all(groups.map(indices => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, {workerData:{indices, seed, model, sampleLimit}});
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => {if (code) reject(new Error(`Ошибка проверки ботов ${code}`));});
  })));
  const totals = Object.fromEntries(Object.keys(result[0]).map(key => [key, result.reduce((sum, part) => sum + part[key], 0)]));
  console.log(JSON.stringify({...totals, pairs, seed, sampleLimit, seconds:Math.round((Date.now() - start) / 1000),
    weights:{mix:model.mix, trump:model.trumpWeight, bid:model.bidWeight}}));
}

async function main() {
  const [mode, count, seedArg, workers, limit, mix, trump, bid] = process.argv.slice(2);
  const seed = Number(seedArg ?? (mode === "train" ? 41041 : 794131));
  const games = Number(count ?? (mode === "train" ? 12000 : 80));
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff || !Number.isSafeInteger(games) || games < 1) {
    throw new Error("Укажи положительное целое число партий и начальное число генератора от 0 до 4294967295.");
  }
  if (mode === "train") {
    const model = train(games, seed);
    const source = `// Generated by scripts/train-bots.cjs.\nglobalThis.FortyOneBotModel = ${JSON.stringify(model, (_, value) =>
      typeof value === "number" ? Number(value.toFixed(6)) : value, 2)};\n`;
    writeFileSync(require("node:path").join(__dirname, "../bot-model.js"), source);
    console.log(JSON.stringify(model.training));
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
  }
}

if (!isMainThread) parentPort.postMessage(comparePart(workerData));
else main().catch(error => {console.error(error);process.exitCode = 1;});
