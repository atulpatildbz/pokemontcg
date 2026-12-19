// AlphaZero-Style Multi-Core Self-Play + Rolling Replay Buffer + Hall-of-Fame League Trainer.
// Trains until Champion (Hard) peaks and plateaus against both v2 baseline and current best!
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { NUM_FEATURES, accumGrad, cloneNet, createAdam, createNet, packNet, stepAdam } from '../shared/value-net.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER_PATH = path.join(ROOT, 'scripts', 'train-worker.mjs');
const WEIGHTS_OUT = path.join(ROOT, 'shared', 'ai-weights.js');
const REPORT_OUT = path.join(ROOT, 'data', 'train-report.json');
const HAS_V2 = fs.existsSync(path.join(ROOT, 'data', 'baseline-v2', 'ai.js'));

const NUM_WORKERS = Math.max(1, os.availableParallelism ? os.availableParallelism() : os.cpus().length);
const KEYS = ['wLin', 'w1', 'b1', 'w2', 'b2'];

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

/** Fixed-capacity ring replay buffer storing (features, target, weight) in flat Float32Arrays. */
class ReplayBuffer {
  constructor(capacity = 180000) {
    this.capacity = capacity;
    this.features = new Float32Array(capacity * NUM_FEATURES);
    this.targets = new Float32Array(capacity);
    this.weights = new Float32Array(capacity);
    this.size = 0;
    this.cursor = 0;
  }

  addBatch(featArr, tgtArr, wtArr, count) {
    for (let i = 0; i < count; i++) {
      const dst = this.cursor;
      this.features.set(featArr.subarray(i * NUM_FEATURES, (i + 1) * NUM_FEATURES), dst * NUM_FEATURES);
      this.targets[dst] = tgtArr[i];
      this.weights[dst] = wtArr[i];
      this.cursor = (dst + 1) % this.capacity;
      if (this.size < this.capacity) this.size++;
    }
  }

  trainEpochs(net, opt, { steps = 320, batchSize = 512, lr = 0.002, wd = 1.5e-4, rng }) {
    let totalLoss = 0;
    let totalSamples = 0;
    const xView = new Float32Array(NUM_FEATURES);
    for (let st = 0; st < steps; st++) {
      for (let b = 0; b < batchSize; b++) {
        const idx = Math.floor(rng() * this.size);
        const off = idx * NUM_FEATURES;
        for (let k = 0; k < NUM_FEATURES; k++) xView[k] = this.features[off + k];
        totalLoss += accumGrad(net, opt, xView, this.targets[idx], this.weights[idx]);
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
    for (let i = 0; i < arr.length; i++) arr[i] = randn();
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
  beamWidth: 10, maxDepth: 5, counterLookahead: true, counterPlusEnergy: true,
  noise: 0.0, useBossCombo: true, useComboSearch: true, neuralSetup: true, neuralSearchPick: true,
};
const CHAMP_FAST_CFG = {
  beamWidth: 7, maxDepth: 4, counterLookahead: true, counterPlusEnergy: true,
  noise: 0.0, useBossCombo: true, useComboSearch: true, neuralSetup: true, neuralSearchPick: true,
};
const MED_CFG = {
  beamWidth: 4, maxDepth: 3, counterLookahead: false, counterPlusEnergy: false,
  noise: 0.03, useBossCombo: true, useComboSearch: true, neuralSetup: false, neuralSearchPick: false,
};
const EASY_CFG = {
  beamWidth: 1, maxDepth: 1, counterLookahead: false, counterPlusEnergy: false,
  noise: 0.24, useBossCombo: false, useComboSearch: false, neuralSetup: false, neuralSearchPick: false,
};

async function main() {
  const tStart = performance.now();
  const pool = new WorkerPool(NUM_WORKERS);
  const rng = makeRng(20261219);
  const replay = new ReplayBuffer(180000);

  console.log(`🚀 Starting AlphaZero-Style Pokémon TCG AI Training on ${NUM_WORKERS} CPU cores...`);
  if (HAS_V2) console.log('   Head-to-head gating enabled against previous v2 Champion baseline!');

  const net = createNet(2026);
  const opt = createAdam(net);
  let bestTdNet = cloneNet(net);
  let easyNet = null;
  let mediumNet = null;
  let totalGames = 0;
  const stage1Curve = [];

  const v2Opponent = { mode: 'v2_baseline', diff: 'hard' };

  // ═══════════════════════════ STAGE 1: ALPHAZERO ITERATIVE SELF-PLAY + REPLAY BUFFER ═══════════════════════════
  const SP_ITERS = 18;
  console.log(`\n── Stage 1: Iterative Self-Play + 180k Replay Buffer + Mini-Batch Adam (${SP_ITERS} gens) ──`);

  let bestVsV2 = 0.0;
  for (let iter = 1; iter <= SP_ITERS; iter++) {
    const t0 = performance.now();
    const prog = (iter - 1) / Math.max(1, SP_ITERS - 1);

    // Curriculum: fast wide exploration early, then real Champion search + counter-lookahead late!
    const gamesPerWorker = iter <= 6 ? 50 : iter <= 12 ? 35 : 22;
    const spCfg = iter <= 6
      ? { beamWidth: 3, maxDepth: 3, counterLookahead: false, counterPlusEnergy: false, noise: 0.16 * (1 - prog) + 0.04, useBossCombo: true, useComboSearch: true, neuralSetup: false, neuralSearchPick: false }
      : iter <= 12
        ? { beamWidth: 5, maxDepth: 4, counterLookahead: true, counterPlusEnergy: false, noise: 0.05, useBossCombo: true, useComboSearch: true, neuralSetup: true, neuralSearchPick: false }
        : { beamWidth: 6, maxDepth: 4, counterLookahead: true, counterPlusEnergy: true, noise: 0.03, useBossCombo: true, useComboSearch: true, neuralSetup: true, neuralSearchPick: true };

    const generatorWeights = packNet(bestTdNet, 5);
    const batches = await Promise.all(
      Array.from({ length: NUM_WORKERS }, (_, w) =>
        pool.run(w, {
          cmd: 'selfplay',
          weights: generatorWeights,
          games: gamesPerWorker,
          seedBase: iter * 10000 + w * 137,
          cfg: spCfg,
          lambda: 0.80,
          mcBlend: 0.50,
        }))
    );

    let finished = 0, turns = 0, newStates = 0;
    for (const b of batches) {
      replay.addBatch(b.features, b.targets, b.sampleWeights, b.count);
      finished += b.finished;
      turns += b.totalTurns;
      newStates += b.count;
    }
    totalGames += finished;

    // Multi-epoch mini-batch Adam on the rolling replay buffer!
    const lr = 0.0022 * (0.5 * (1 + Math.cos(Math.PI * prog))) + 0.00025;
    const trainMse = replay.trainEpochs(net, opt, { steps: 320, batchSize: 512, lr, wd: 1.5e-4, rng });

    const dt = (performance.now() - t0) / 1000;
    const gps = Math.round(finished / dt);

    // Save Rookie & Gym Leader checkpoints early in the curve
    if (iter === 1) easyNet = cloneNet(net);
    if (iter === 4) mediumNet = cloneNet(net);

    // Self-play gating & v2 baseline check every 2 iterations (and final iter)
    let vsV2Pct = null;
    let promoted = false;
    if (iter <= 4) {
      bestTdNet = cloneNet(net);
      promoted = true;
    } else if (iter % 2 === 0 || iter === SP_ITERS) {
      const candPacked = packNet(net, 5);
      const bestPacked = packNet(bestTdNet, 5);
      // Gate candidate against current bestTdNet (56 paired mirror games)
      const gate = await runEval(pool, { diff: 'hard', weights: candPacked, cfg: CHAMP_FAST_CFG }, { diff: 'hard', weights: bestPacked, cfg: CHAMP_FAST_CFG }, 28, 20000 + iter * 100);
      totalGames += gate.total;
      if (gate.winRateA >= 0.50) {
        bestTdNet = cloneNet(net);
        promoted = true;
      }
      if (HAS_V2) {
        const vsV2 = await runEval(pool, { diff: 'hard', weights: packNet(bestTdNet, 5), cfg: CHAMP_FAST_CFG }, v2Opponent, 35, 30000 + iter * 100);
        totalGames += vsV2.total;
        vsV2Pct = +(vsV2.winRateA * 100).toFixed(1);
        if (vsV2.winRateA > bestVsV2) bestVsV2 = vsV2.winRateA;
      }
    }

    stage1Curve.push({ iter, totalGames, replaySize: replay.size, trainMse: +trainMse.toFixed(4), gps, avgTurns: +(turns / Math.max(1, finished)).toFixed(1), vsV2Pct, promoted });
    console.log(
      `  Gen ${String(iter).padStart(2)}/${SP_ITERS} | games=${totalGames} | buf=${replay.size} | MSE=${trainMse.toFixed(4)} | ${gps} g/s | avgT=${(turns / Math.max(1, finished)).toFixed(1)}`
      + (vsV2Pct != null ? ` | vs v2-Champ: ${vsV2Pct}%${promoted ? ' ★' : ''}` : '')
    );
  }

  // ═══════════════════════════ STAGE 2: ADAPTIVE HALL-OF-FAME EVOLUTIONARY REFINEMENT ═══════════════════════════
  console.log(`\n── Stage 2: Adaptive Hall-of-Fame League Refinement (runs until peak & plateau!) ──`);
  let champNet = cloneNet(bestTdNet);
  let bestChampNet = cloneNet(bestTdNet);
  const hallOfFame = [
    ...(HAS_V2 ? [v2Opponent] : []),
    { diff: 'hard', weights: packNet(bestTdNet, 5), cfg: CHAMP_CFG },
    { diff: 'medium', weights: packNet(mediumNet, 5), cfg: MED_CFG },
  ];

  // Validate starting apex score against v2 baseline + Gym Leader (140 games combined!)
  const evalApex = async (candNet, seedBase) => {
    const pCand = { diff: 'hard', weights: packNet(candNet, 5), cfg: CHAMP_CFG };
    const rMed = await runEval(pool, pCand, { diff: 'medium', weights: packNet(mediumNet, 5), cfg: MED_CFG }, 35, seedBase);
    totalGames += rMed.total;
    if (!HAS_V2) return { combined: rMed.winRateA, vsV2: null, vsMed: rMed.winRateA };
    const rV2 = await runEval(pool, pCand, v2Opponent, 35, seedBase + 500);
    totalGames += rV2.total;
    return { combined: 0.65 * rV2.winRateA + 0.35 * rMed.winRateA, vsV2: rV2.winRateA, vsMed: rMed.winRateA };
  };

  let apexScore = await evalApex(bestChampNet, 50000);
  console.log(`  Gen  0 | Start Champion: vs v2-Champ=${apexScore.vsV2 != null ? (apexScore.vsV2 * 100).toFixed(1) + '%' : 'n/a'} | vs Gym Leader=${(apexScore.vsMed * 100).toFixed(1)}%`);

  const MAX_ES_GENS = 24;
  const POP_PAIRS = 5; // 10 candidates in parallel across 10 cores!
  let sigma = 0.040;
  let esLr = 0.022;
  let staleGens = 0;
  const esCurve = [{ gen: 0, vsV2: apexScore.vsV2 != null ? +(apexScore.vsV2 * 100).toFixed(1) : null, vsMed: +(apexScore.vsMed * 100).toFixed(1), bestVsV2: apexScore.vsV2 != null ? +(apexScore.vsV2 * 100).toFixed(1) : null }];

  for (let gen = 1; gen <= MAX_ES_GENS; gen++) {
    const t0 = performance.now();
    const noises = Array.from({ length: POP_PAIRS }, () => randomNoiseLike(champNet, rng));
    const opp = hallOfFame[(gen - 1) % hallOfFame.length];
    const evalTasks = [];

    for (let k = 0; k < POP_PAIRS; k++) {
      const plusNet = packNet(perturbNet(champNet, noises[k], +1, sigma), 5);
      const minusNet = packNet(perturbNet(champNet, noises[k], -1, sigma), 5);
      const sd = 70000 + gen * 200 + k * 20;
      evalTasks.push(pool.run(k * 2, { cmd: 'eval', playerA: { diff: 'hard', weights: plusNet, cfg: CHAMP_FAST_CFG }, playerB: opp, pairs: 10, seedBase: sd }));
      evalTasks.push(pool.run(k * 2 + 1, { cmd: 'eval', playerA: { diff: 'hard', weights: minusNet, cfg: CHAMP_FAST_CFG }, playerB: opp, pairs: 10, seedBase: sd }));
    }

    const res = await Promise.all(evalTasks);
    totalGames += POP_PAIRS * 2 * 20;

    // Antithetic NES gradient step + also track if any single mutated elite beat everyone!
    const update = {};
    for (const k of KEYS) update[k] = new Float32Array(champNet[k].length);
    let eliteCand = null;
    let eliteScore = -1;

    for (let k = 0; k < POP_PAIRS; k++) {
      const rP = res[k * 2];
      const rM = res[k * 2 + 1];
      const sP = (rP.winsA + 0.5 * rP.draws) / (rP.winsA + rP.winsB + rP.draws);
      const sM = (rM.winsA + 0.5 * rM.draws) / (rM.winsA + rM.winsB + rM.draws);
      if (sP > eliteScore) { eliteScore = sP; eliteCand = perturbNet(champNet, noises[k], +1, sigma); }
      if (sM > eliteScore) { eliteScore = sM; eliteCand = perturbNet(champNet, noises[k], -1, sigma); }
      const diffScore = sP - sM;
      for (const key of KEYS) {
        const U = update[key];
        const N = noises[k][key];
        for (let i = 0; i < U.length; i++) U[i] += diffScore * N[i];
      }
    }

    const stepped = cloneNet(champNet);
    const scale = esLr / (2 * POP_PAIRS * sigma);
    for (const key of KEYS) {
      const W = stepped[key];
      const U = update[key];
      for (let i = 0; i < W.length; i++) W[i] += scale * U[i];
    }

    // Validate the NES step (and if elite looked strong, validate elite too) on 140 paired games!
    const scStep = await evalApex(stepped, 80000 + gen * 1000);
    let picked = stepped;
    let pickedSc = scStep;
    if (eliteCand && eliteScore >= 0.65) {
      const scElite = await evalApex(eliteCand, 80000 + gen * 1000);
      if (scElite.combined > pickedSc.combined) { picked = eliteCand; pickedSc = scElite; }
    }

    let improved = false;
    if (pickedSc.combined > apexScore.combined + 0.005) {
      // Confirm head-to-head against current bestChampNet before promoting!
      const h2h = await runEval(pool, { diff: 'hard', weights: packNet(picked, 5), cfg: CHAMP_CFG }, { diff: 'hard', weights: packNet(bestChampNet, 5), cfg: CHAMP_CFG }, 35, 95000 + gen * 100);
      totalGames += h2h.total;
      if (h2h.winRateA >= 0.50) {
        apexScore = pickedSc;
        bestChampNet = cloneNet(picked);
        champNet = cloneNet(picked);
        hallOfFame.push({ diff: 'hard', weights: packNet(bestChampNet, 5), cfg: CHAMP_CFG });
        if (hallOfFame.length > 6) hallOfFame.splice(2, 1);
        staleGens = 0;
        improved = true;
      } else {
        staleGens++;
      }
    } else {
      staleGens++;
      // Gently anneal back toward bestChampNet + tighten sigma on plateau
      if (staleGens % 2 === 0) {
        champNet = cloneNet(bestChampNet);
        sigma = Math.max(0.012, sigma * 0.72);
        esLr = Math.max(0.008, esLr * 0.80);
      }
    }

    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(
      `  Gen ${String(gen).padStart(2)}/${MAX_ES_GENS} | σ=${sigma.toFixed(3)} | vs v2-Champ=${pickedSc.vsV2 != null ? (pickedSc.vsV2 * 100).toFixed(1) + '%' : 'n/a'} | vs Med=${(pickedSc.vsMed * 100).toFixed(1)}% | Best v2=${apexScore.vsV2 != null ? (apexScore.vsV2 * 100).toFixed(1) + '%' : 'n/a'} (${dt}s)${improved ? ' ★ NEW APEX' : ''}`
    );
    esCurve.push({
      gen,
      vsV2: pickedSc.vsV2 != null ? +(pickedSc.vsV2 * 100).toFixed(1) : null,
      vsMed: +(pickedSc.vsMed * 100).toFixed(1),
      bestVsV2: apexScore.vsV2 != null ? +(apexScore.vsV2 * 100).toFixed(1) : null,
      improved,
    });

    if (staleGens >= 6 && sigma <= 0.015) {
      console.log(`  🏁 Converged & plateaued after ${gen} league generations — apex Champion locked!`);
      break;
    }
  }

  // ═══════════════════════════ STAGE 3: DEFINITIVE 140-GAME TOURNAMENT ═══════════════════════════
  console.log(`\n── Stage 3: Definitive Paired Mirror-Match Tournament (all 7 decks) ──`);
  const finalWeights = {
    version: 3,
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
    ...(HAS_V2 ? [['Champion v3 (NEW) vs Champion v2 (OLD)', pHard, v2Opponent, 70, 110000]] : []),
    ['Champion (Hard) vs Gym Leader (Medium)', pHard, pMed, 70, 111000],
    ['Champion (Hard) vs Rookie (Easy)', pHard, pEasy, 49, 112000],
    ['Gym Leader (Medium) vs Rookie (Easy)', pMed, pEasy, 49, 113000],
    ['Rookie (Easy) vs Random', pEasy, pRand, 35, 114000],
    ['Champion (Hard) vs Random', pHard, pRand, 35, 115000],
  ];

  const tournament = [];
  for (const [label, A, B, pairs, sd] of matchups) {
    const r = await runEval(pool, A, B, pairs, sd);
    const pct = +(r.winRateA * 100).toFixed(1);
    tournament.push({ label, winsA: r.winsA, winsB: r.winsB, draws: r.draws, total: r.total, winRateA: pct });
    console.log(`  ${label.padEnd(42)} ${String(r.winsA).padStart(3)}–${String(r.winsB).padEnd(3)} (${pct}%)`);
  }

  const weightsJs = `// Trained 48-Feature Residual Neural Value Network weights for Pokémon TCG AI difficulties.\n`
    + `// Trained locally via ${NUM_WORKERS}-core AlphaZero-style self-play + 180k replay buffer + Hall-of-Fame league (${totalGames} games).\n`
    + `export const AI_WEIGHTS = ${JSON.stringify(finalWeights)};\n`;
  fs.writeFileSync(WEIGHTS_OUT, weightsJs);

  const elapsedSec = +((performance.now() - tStart) / 1000).toFixed(1);
  fs.mkdirSync(path.dirname(REPORT_OUT), { recursive: true });
  fs.writeFileSync(REPORT_OUT, JSON.stringify({ cores: NUM_WORKERS, totalGames, elapsedSec, stage1Curve, esCurve, tournament }, null, 2));

  console.log(`\n✅ Apex training complete in ${elapsedSec}s (${totalGames} total games on ${NUM_WORKERS} cores)!`);
  console.log(`Saved weights -> shared/ai-weights.js (${(weightsJs.length / 1024).toFixed(1)} KB)`);
  await pool.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
