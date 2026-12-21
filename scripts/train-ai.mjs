// Grandmaster Hybrid Tactical + Neural Residual Multi-Core Trainer.
// Stage 1: 10-core AlphaZero-style Self-Play + 180k Replay Buffer + Clamped Adam (learns clean residual).
// Stage 2: Deep Hall-of-Fame Evolutionary Optimization directly maximizing paired search win-rate
//          across both positive-clamped tactical weights and the 36->36->1 nonlinear MLP until plateau.
// Stage 3: Definitive 200-game paired mirror-match tournament across ALL tiers + old v2 Champion.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import {
  NUM_FEATURES, NUM_TAC_WEIGHTS, accumGrad, clampNet, cloneNet,
  createAdam, createNet, packNet, stepAdam,
} from '../shared/value-net.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER_PATH = path.join(ROOT, 'scripts', 'train-worker.mjs');
const WEIGHTS_OUT = path.join(ROOT, 'shared', 'ai-weights.js');
const REPORT_OUT = path.join(ROOT, 'data', 'train-report.json');
const HAS_V2 = fs.existsSync(path.join(ROOT, 'data', 'baseline-v2', 'ai.js'));

const NUM_WORKERS = Math.max(1, os.availableParallelism ? os.availableParallelism() : os.cpus().length);
const KEYS = ['tac', 'w1', 'b1', 'w2', 'b2', 'resScale'];

class WorkerPool {
  constructor(n) {
    this.workers = [];
    this.nextId = 1;
    this.pending = new Map();
    for (let i = 0; i < n; i++) {
      const w = new Worker(WORKER_PATH);
      w.on('message', (msg) => {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg.res);
        else p.reject(new Error(msg.error));
      });
      w.on('error', (e) => console.error('Worker error:', e));
      this.workers.push(w);
    }
  }

  run(workerIdx, payload) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.workers[workerIdx % this.workers.length].postMessage({ ...payload, id });
    });
  }

  async close() {
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}

class ReplayBuffer {
  constructor(capacity = 180000) {
    this.capacity = capacity;
    this.features = new Float32Array(capacity * NUM_FEATURES);
    this.tacs = new Float32Array(capacity * NUM_TAC_WEIGHTS);
    this.targets = new Float32Array(capacity);
    this.weights = new Float32Array(capacity);
    this.size = 0;
    this.cursor = 0;
  }

  addBatch(featArr, tacArr, tgtArr, wtArr, count) {
    for (let i = 0; i < count; i++) {
      const dst = this.cursor;
      this.features.set(featArr.subarray(i * NUM_FEATURES, (i + 1) * NUM_FEATURES), dst * NUM_FEATURES);
      this.tacs.set(tacArr.subarray(i * NUM_TAC_WEIGHTS, (i + 1) * NUM_TAC_WEIGHTS), dst * NUM_TAC_WEIGHTS);
      this.targets[dst] = tgtArr[i];
      this.weights[dst] = wtArr[i];
      this.cursor = (dst + 1) % this.capacity;
      if (this.size < this.capacity) this.size++;
    }
  }

  trainEpochs(net, opt, { steps = 320, batchSize = 512, lr = 0.0018, wd = 2e-4, rng }) {
    let totalLoss = 0;
    let totalSamples = 0;
    const xView = new Float32Array(NUM_FEATURES);
    const tView = new Float32Array(NUM_TAC_WEIGHTS);
    for (let st = 0; st < steps; st++) {
      for (let b = 0; b < batchSize; b++) {
        const idx = Math.floor(rng() * this.size);
        const fOff = idx * NUM_FEATURES;
        const tOff = idx * NUM_TAC_WEIGHTS;
        for (let k = 0; k < NUM_FEATURES; k++) xView[k] = this.features[fOff + k];
        for (let k = 0; k < NUM_TAC_WEIGHTS; k++) tView[k] = this.tacs[tOff + k];
        totalLoss += accumGrad(net, opt, xView, tView, this.targets[idx], this.weights[idx]);
        totalSamples++;
      }
      stepAdam(net, opt, batchSize, { lr, wd });
    }
    return totalLoss / Math.max(1, totalSamples);
  }
}

function makeRng(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomNoiseLike(net, rng) {
  const randn = () => {
    const u = Math.max(1e-7, rng());
    const v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const out = {};
  for (const k of KEYS) {
    const arr = new Float32Array(net[k].length);
    // Scale tac mutations proportionally so tactical weights explore cleanly alongside MLP weights
    const mult = k === 'tac' ? 2.5 : k === 'resScale' ? 1.5 : 1.0;
    for (let i = 0; i < arr.length; i++) arr[i] = randn() * mult;
    out[k] = arr;
  }
  return out;
}

function perturbNet(base, noiseVec, sign, sigma) {
  const out = cloneNet(base);
  for (const k of KEYS) {
    const W = out[k];
    const N = noiseVec[k];
    for (let i = 0; i < W.length; i++) W[i] += sign * sigma * N[i];
  }
  clampNet(out);
  return out;
}

async function runEval(pool, playerA, playerB, totalPairs, seedBase) {
  const perWorker = Math.floor(totalPairs / NUM_WORKERS);
  const rem = totalPairs % NUM_WORKERS;
  const tasks = [];
  let offset = 0;
  for (let w = 0; w < NUM_WORKERS; w++) {
    const pairs = perWorker + (w < rem ? 1 : 0);
    if (!pairs) continue;
    tasks.push(pool.run(w, { cmd: 'eval', playerA, playerB, pairs, seedBase: seedBase + offset }));
    offset += pairs;
  }
  const results = await Promise.all(tasks);
  let winsA = 0, winsB = 0, draws = 0;
  for (const r of results) { winsA += r.winsA; winsB += r.winsB; draws += r.draws; }
  const total = winsA + winsB + draws;
  return { winsA, winsB, draws, total, winRateA: total ? (winsA + 0.5 * draws) / total : 0.5 };
}

const CHAMP_CFG = {
  beamWidth: 16, maxDepth: 6, counterLookahead: true, counterPlusEnergy: true,
  noise: 0.0, useBossCombo: true, useComboSearch: true, neuralSetup: true,
  neuralSearchPick: true, diverseBeam: true, smartDrawPriority: true,
};
const CHAMP_EVAL_CFG = {
  beamWidth: 10, maxDepth: 5, counterLookahead: true, counterPlusEnergy: true,
  noise: 0.0, useBossCombo: true, useComboSearch: true, neuralSetup: true,
  neuralSearchPick: true, diverseBeam: true, smartDrawPriority: true,
};
const MED_CFG = {
  beamWidth: 7, maxDepth: 4, counterLookahead: true, counterPlusEnergy: false,
  noise: 0.08, useBossCombo: true, useComboSearch: true, neuralSetup: false,
  neuralSearchPick: false, diverseBeam: false, smartDrawPriority: true,
};
const EASY_CFG = {
  beamWidth: 1, maxDepth: 1, counterLookahead: false, counterPlusEnergy: false,
  noise: 0.45, useBossCombo: false, useComboSearch: false, neuralSetup: false,
  neuralSearchPick: false, diverseBeam: false, smartDrawPriority: false,
};

async function main() {
  const tStart = performance.now();
  const pool = new WorkerPool(NUM_WORKERS);
  const rng = makeRng(20261221);
  const replay = new ReplayBuffer(180000);

  console.log(`🚀 Starting Grandmaster Hybrid Tactical + Neural Residual Training on ${NUM_WORKERS} CPU cores...`);

  const baseNet = createNet(2026);
  const basePacked = packNet(baseNet, 5);
  const baseOpp = { diff: 'hard', weights: basePacked, cfg: CHAMP_EVAL_CFG };
  const v2Opp = { mode: 'v2_baseline', diff: 'hard' };

  const net = cloneNet(baseNet);
  const opt = createAdam(net);
  let bestTdNet = cloneNet(baseNet);
  let easyNet = cloneNet(baseNet);
  let mediumNet = cloneNet(baseNet);
  let totalGames = 0;
  const stage1Curve = [];

  // ═══════════════════════════ STAGE 1: SELF-PLAY RESIDUAL LEARNING ═══════════════════════════
  const SP_ITERS = 16;
  console.log(`\n── Stage 1: Clamped Hybrid Self-Play + 180k Replay Buffer (${SP_ITERS} gens) ──`);

  let bestTdScore = 0.5;
  for (let iter = 1; iter <= SP_ITERS; iter++) {
    const t0 = performance.now();
    const prog = (iter - 1) / Math.max(1, SP_ITERS - 1);
    const gamesPerWorker = iter <= 8 ? 35 : 22;
    const spCfg = iter <= 8
      ? { ...MED_CFG, noise: 0.14 * (1 - prog) + 0.03 }
      : { ...CHAMP_EVAL_CFG, beamWidth: 7, maxDepth: 4, noise: 0.03 };

    const genW = packNet(bestTdNet, 5);
    const batches = await Promise.all(
      Array.from({ length: NUM_WORKERS }, (_, w) =>
        pool.run(w, { cmd: 'selfplay', weights: genW, games: gamesPerWorker, seedBase: iter * 10000 + w * 137, cfg: spCfg, lambda: 0.80, mcBlend: 0.55 }))
    );

    let finished = 0, turns = 0;
    for (const b of batches) {
      replay.addBatch(b.features, b.tacs, b.targets, b.sampleWeights, b.count);
      finished += b.finished;
      turns += b.totalTurns;
    }
    totalGames += finished;

    const lr = 0.0018 * (0.5 * (1 + Math.cos(Math.PI * prog))) + 0.0002;
    const trainMse = replay.trainEpochs(net, opt, { steps: 300, batchSize: 512, lr, wd: 2e-4, rng });
    const dt = (performance.now() - t0) / 1000;
    const gps = Math.round(finished / dt);

    if (iter === 2) easyNet = cloneNet(net);

    let vsV2Pct = null;
    let vsBasePct = null;
    let promoted = false;
    if (iter % 2 === 0 || iter === SP_ITERS) {
      const candP = { diff: 'hard', weights: packNet(net, 5), cfg: CHAMP_EVAL_CFG };
      const rBase = await runEval(pool, candP, baseOpp, 42, 20000 + iter * 200);
      totalGames += rBase.total;
      vsBasePct = +(rBase.winRateA * 100).toFixed(1);

      let comb = rBase.winRateA;
      if (HAS_V2) {
        const rV2 = await runEval(pool, candP, v2Opp, 42, 30000 + iter * 200);
        totalGames += rV2.total;
        vsV2Pct = +(rV2.winRateA * 100).toFixed(1);
        comb = 0.55 * rV2.winRateA + 0.45 * rBase.winRateA;
      }
      if (comb >= bestTdScore) {
        bestTdScore = comb;
        bestTdNet = cloneNet(net);
        promoted = true;
      }
      if (iter === 10) mediumNet = cloneNet(bestTdNet);
    }

    stage1Curve.push({ iter, totalGames, replaySize: replay.size, trainMse: +trainMse.toFixed(4), gps, avgTurns: +(turns / Math.max(1, finished)).toFixed(1), vsV2Pct, vsBasePct, promoted });
    console.log(
      `  Gen ${String(iter).padStart(2)}/${SP_ITERS} | games=${totalGames} | buf=${replay.size} | MSE=${trainMse.toFixed(4)} | ${gps} g/s | avgT=${(turns / Math.max(1, finished)).toFixed(1)}`
      + (vsBasePct != null ? ` | vs base=${vsBasePct}%` : '')
      + (vsV2Pct != null ? ` | vs v2-Champ=${vsV2Pct}%` : '')
      + (promoted ? ' ★' : '')
    );
  }

  // ═══════════════════════════ STAGE 2: HALL-OF-FAME EVOLUTIONARY OPTIMIZATION ═══════════════════════════
  console.log(`\n── Stage 2: Deep Hall-of-Fame Evolutionary Optimization (200-game gating until plateau!) ──`);
  let champNet = cloneNet(bestTdNet);
  let bestChampNet = cloneNet(bestTdNet);
  const medPacked = packNet(mediumNet, 5);
  const medOpp = { diff: 'medium', weights: medPacked, cfg: MED_CFG };
  const hallOfFame = [...(HAS_V2 ? [v2Opp] : []), baseOpp, medOpp];

  const evalApex = async (candNet, sd) => {
    const pC = { diff: 'hard', weights: packNet(candNet, 5), cfg: CHAMP_EVAL_CFG };
    const rBase = await runEval(pool, pC, baseOpp, 50, sd);
    const rV2 = HAS_V2 ? await runEval(pool, pC, v2Opp, 50, sd + 500) : null;
    totalGames += rBase.total + (rV2?.total || 0);
    const combined = rV2 ? (0.55 * rV2.winRateA + 0.45 * rBase.winRateA) : rBase.winRateA;
    return { combined, vsV2: rV2?.winRateA ?? null, vsBase: rBase.winRateA };
  };

  let apexScore = await evalApex(bestChampNet, 50000);
  console.log(`  Gen  0 | Start Apex: vs v2-Champ=${apexScore.vsV2 != null ? (apexScore.vsV2 * 100).toFixed(1) + '%' : 'n/a'} | vs v5-Base=${(apexScore.vsBase * 100).toFixed(1)}%`);

  const MAX_ES = 24;
  let sigma = 0.042;
  let esLr = 0.024;
  let stale = 0;
  const esCurve = [{ gen: 0, vsV2: apexScore.vsV2 != null ? +(apexScore.vsV2 * 100).toFixed(1) : null, vsBase: +(apexScore.vsBase * 100).toFixed(1), bestComb: +(apexScore.combined * 100).toFixed(1) }];

  for (let gen = 1; gen <= MAX_ES; gen++) {
    const t0 = performance.now();
    const noises = Array.from({ length: 5 }, () => randomNoiseLike(champNet, rng));
    const opp = hallOfFame[(gen - 1) % hallOfFame.length];
    const tasks = [];
    for (let k = 0; k < 5; k++) {
      const sd = 70000 + gen * 300 + k * 30;
      tasks.push(pool.run(k * 2, { cmd: 'eval', playerA: { diff: 'hard', weights: packNet(perturbNet(champNet, noises[k], +1, sigma), 5), cfg: CHAMP_EVAL_CFG }, playerB: opp, pairs: 14, seedBase: sd }));
      tasks.push(pool.run(k * 2 + 1, { cmd: 'eval', playerA: { diff: 'hard', weights: packNet(perturbNet(champNet, noises[k], -1, sigma), 5), cfg: CHAMP_EVAL_CFG }, playerB: opp, pairs: 14, seedBase: sd }));
    }
    const res = await Promise.all(tasks);
    totalGames += 5 * 2 * 28;

    const update = {};
    for (const k of KEYS) update[k] = new Float32Array(champNet[k].length);
    for (let k = 0; k < 5; k++) {
      const rP = res[k * 2], rM = res[k * 2 + 1];
      const sP = (rP.winsA + 0.5 * rP.draws) / (rP.winsA + rP.winsB + rP.draws);
      const sM = (rM.winsA + 0.5 * rM.draws) / (rM.winsA + rM.winsB + rM.draws);
      const d = sP - sM;
      for (const key of KEYS) {
        const U = update[key], N = noises[k][key];
        for (let i = 0; i < U.length; i++) U[i] += d * N[i];
      }
    }

    const cand = cloneNet(champNet);
    const sc = esLr / (2 * 5 * sigma);
    for (const key of KEYS) {
      const W = cand[key], U = update[key];
      for (let i = 0; i < W.length; i++) W[i] += sc * U[i];
    }
    clampNet(cand);

    const scCand = await evalApex(cand, 90000 + gen * 1000);
    let mark = '';
    if (scCand.combined > apexScore.combined + 0.005) {
      const h2h = await runEval(pool, { diff: 'hard', weights: packNet(cand, 5), cfg: CHAMP_EVAL_CFG }, { diff: 'hard', weights: packNet(bestChampNet, 5), cfg: CHAMP_EVAL_CFG }, 50, 120000 + gen * 200);
      totalGames += h2h.total;
      if (h2h.winRateA >= 0.50) {
        apexScore = scCand;
        bestChampNet = cloneNet(cand);
        champNet = cloneNet(cand);
        hallOfFame.push({ diff: 'hard', weights: packNet(bestChampNet, 5), cfg: CHAMP_EVAL_CFG });
        if (hallOfFame.length > 6) hallOfFame.splice(2, 1);
        stale = 0;
        mark = ` ★ PROMOTED (h2h ${(h2h.winRateA * 100).toFixed(1)}%)`;
      } else {
        stale++;
      }
    } else {
      stale++;
      if (stale % 2 === 0) {
        champNet = cloneNet(bestChampNet);
        sigma = Math.max(0.012, sigma * 0.72);
        esLr = Math.max(0.008, esLr * 0.80);
      }
    }

    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(
      `  ES ${String(gen).padStart(2)}/${MAX_ES} | σ=${sigma.toFixed(3)} | vs v2=${scCand.vsV2 != null ? (scCand.vsV2 * 100).toFixed(1) + '%' : 'n/a'} | vs Base=${(scCand.vsBase * 100).toFixed(1)}% | Best=${(apexScore.combined * 100).toFixed(1)}% (${dt}s)${mark}`
    );
    esCurve.push({ gen, vsV2: scCand.vsV2 != null ? +(scCand.vsV2 * 100).toFixed(1) : null, vsBase: +(scCand.vsBase * 100).toFixed(1), bestComb: +(apexScore.combined * 100).toFixed(1), promoted: !!mark });

    if (stale >= 6 && sigma <= 0.015) {
      console.log(`  🏁 Grandmaster Apex plateau confirmed after ${gen} league generations!`);
      break;
    }
  }

  // ═══════════════════════════ STAGE 3: DEFINITIVE 200-GAME TOURNAMENT ═══════════════════════════
  console.log(`\n── Stage 3: Definitive 200-Game Paired Mirror-Match Tournament (All 7 Decks) ──`);
  const finalWeights = {
    version: 5,
    trainedGames: totalGames,
    trainedAt: new Date().toISOString(),
    easy: packNet(easyNet, 4),
    medium: packNet(mediumNet, 4),
    hard: packNet(bestChampNet, 4),
  };

  const pRand = { mode: 'random' };
  const pEasy = { diff: 'easy', weights: finalWeights.easy, cfg: EASY_CFG };
  const pMed  = { diff: 'medium', weights: finalWeights.medium, cfg: MED_CFG };
  const pHard = { diff: 'hard', weights: finalWeights.hard, cfg: CHAMP_CFG };

  const matchups = [
    ...(HAS_V2 ? [
      ['Champion v5 (NEW) vs Old Champion (v2)', pHard, v2Opp, 100, 210000],
      ['Gym Leader v5 (NEW) vs Old Champion (v2)', pMed, v2Opp, 100, 211000],
    ] : []),
    ['Champion (Hard) vs Gym Leader (Medium)', pHard, pMed, 100, 212000],
    ['Champion (Hard) vs Rookie (Easy)', pHard, pEasy, 70, 213000],
    ['Gym Leader (Medium) vs Rookie (Easy)', pMed, pEasy, 70, 214000],
    ['Rookie (Easy) vs Random', pEasy, pRand, 49, 215000],
    ['Champion (Hard) vs Random', pHard, pRand, 49, 216000],
  ];

  const tournament = [];
  for (const [label, A, B, pairs, sd] of matchups) {
    const r = await runEval(pool, A, B, pairs, sd);
    const pct = +(r.winRateA * 100).toFixed(1);
    tournament.push({ label, winsA: r.winsA, winsB: r.winsB, draws: r.draws, total: r.total, winRateA: pct });
    console.log(`  ${label.padEnd(44)} ${String(r.winsA).padStart(3)}–${String(r.winsB).padEnd(3)} (${pct}%)`);
  }

  const weightsJs = `// Trained Hybrid Tactical + 36-Feature Neural Residual weights for Pokémon TCG AI.\n`
    + `// Trained locally via ${NUM_WORKERS}-core self-play + Hall-of-Fame league (${totalGames} games).\n`
    + `export const AI_WEIGHTS = ${JSON.stringify(finalWeights)};\n`;
  fs.writeFileSync(WEIGHTS_OUT, weightsJs);

  const elapsedSec = +((performance.now() - tStart) / 1000).toFixed(1);
  fs.mkdirSync(path.dirname(REPORT_OUT), { recursive: true });
  fs.writeFileSync(REPORT_OUT, JSON.stringify({ cores: NUM_WORKERS, totalGames, elapsedSec, learnedTac: finalWeights.hard.tac, learnedResScale: finalWeights.hard.resScale, stage1Curve, esCurve, tournament }, null, 2));

  console.log(`\n✅ Grandmaster training complete in ${elapsedSec}s (${totalGames} total games on ${NUM_WORKERS} cores)!`);
  console.log(`Learned tactical weights:`, finalWeights.hard.tac, `resScale:`, finalWeights.hard.resScale);
  await pool.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
