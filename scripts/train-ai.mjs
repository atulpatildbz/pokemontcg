// Multi-core Apple Silicon / CPU parallel self-play trainer for Pokémon TCG AI.
// Stage 1: Parallel TD(λ) self-play backpropagation across all CPU cores (learns accurate board value).
// Stage 2: Parallel Antithetic Evolutionary League Refinement directly optimizing Champion search win-rate.
// Stage 3: Full paired mirror-match tournament calibrating Rookie, Gym Leader, and Champion tiers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { createAdam, createNet, packNet, stepAdam } from '../shared/value-net.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER_PATH = path.join(ROOT, 'scripts', 'train-worker.mjs');
const WEIGHTS_OUT = path.join(ROOT, 'shared', 'ai-weights.js');
const REPORT_OUT = path.join(ROOT, 'data', 'train-report.json');

const NUM_WORKERS = Math.max(1, os.availableParallelism ? os.availableParallelism() : os.cpus().length);
const KEYS = ['wLin', 'w1', 'b1', 'w2', 'b2'];

// ───────────────────────────── worker pool ─────────────────────────────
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

function cloneNet(net) {
  return {
    wLin: new Float32Array(net.wLin),
    w1: new Float32Array(net.w1),
    b1: new Float32Array(net.b1),
    w2: new Float32Array(net.w2),
    b2: new Float32Array(net.b2),
  };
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

function makeRng(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
  return { winsA, winsB, draws, total, winRateA: total ? winsA / total : 0.5 };
}

// ───────────────────────────── main training pipeline ─────────────────────────────
async function main() {
  const tStart = performance.now();
  const pool = new WorkerPool(NUM_WORKERS);
  console.log(`🚀 Starting Pokémon TCG AI self-play training on ${NUM_WORKERS} CPU cores...`);

  const net = createNet(2026);
  const opt = createAdam(net);

  // Stage 1: Parallel TD(λ) Self-Play Backpropagation
  const TD_ITERS = 24;
  const GAMES_PER_WORKER = 35; // 35 * 10 = 350 games/iter -> 8,400 full self-play games!
  let totalGames = 0;
  let easyNet = null;
  let mediumNet = null;
  const tdCurve = [];

  console.log(`\n── Stage 1: Parallel TD(λ) Self-Play (${TD_ITERS} iters × ${GAMES_PER_WORKER * NUM_WORKERS} games/iter) ──`);
  for (let iter = 1; iter <= TD_ITERS; iter++) {
    const t0 = performance.now();
    const progress = (iter - 1) / Math.max(1, TD_ITERS - 1);
    // Curriculum: start with higher exploration & shallow search, tighten toward crisp play
    const noise = 0.24 * (1 - progress) + 0.03;
    const beamWidth = iter <= 8 ? 2 : iter <= 16 ? 3 : 4;
    const maxDepth = iter <= 8 ? 2 : 3;
    const lr = 0.0045 * (0.5 * (1 + Math.cos(Math.PI * progress))) + 0.0004;
    const packed = packNet(net, 5);

    const batches = await Promise.all(
      Array.from({ length: NUM_WORKERS }, (_, w) =>
        pool.run(w, {
          cmd: 'selfplay',
          weights: packed,
          games: GAMES_PER_WORKER,
          seedBase: iter * 1000 + w * 97,
          beamWidth,
          maxDepth,
          noise,
          lambda: 0.78,
        }))
    );

    let samples = 0, loss = 0, finished = 0, turns = 0;
    for (const b of batches) {
      samples += b.samples;
      loss += b.loss;
      finished += b.finished;
      turns += b.totalTurns;
      for (const k of KEYS) {
        const G = opt.g[k];
        const BG = b.grad[k];
        for (let i = 0; i < G.length; i++) G[i] += BG[i];
      }
    }
    stepAdam(net, opt, samples, { lr, wd: 1.5e-4 });
    totalGames += finished;
    const mse = loss / Math.max(1, samples);
    const dt = (performance.now() - t0) / 1000;
    const gps = finished / dt;

    tdCurve.push({ iter, totalGames, mse: +mse.toFixed(4), gamesPerSec: Math.round(gps), avgTurns: +(turns / Math.max(1, finished)).toFixed(1) });
    if (iter === 1 || iter % 4 === 0 || iter === TD_ITERS) {
      console.log(`  Iter ${String(iter).padStart(2)}/${TD_ITERS} | games=${totalGames} | MSE=${mse.toFixed(4)} | ${Math.round(gps)} games/s | avgTurns=${(turns / Math.max(1, finished)).toFixed(1)}`);
    }

    // Snapshot difficulty checkpoints at distinct skill stages!
    if (iter === 2) easyNet = cloneNet(net);
    if (iter === 10) mediumNet = cloneNet(net);
  }

  // Stage 2: Parallel Evolutionary League Refinement for Champion (optimizing full combo search + counter-lookahead!)
  console.log(`\n── Stage 2: Parallel Evolutionary League Refinement (Champion Search + Counter-Lookahead) ──`);
  let champNet = cloneNet(net);
  let bestChampNet = cloneNet(net);
  const tdFinalPacked = packNet(net, 5);
  const mediumPacked = packNet(mediumNet, 5);

  const ES_GENS = 8;
  const POP_PAIRS = 5; // 5 antithetic pairs = 10 candidates per gen (1 per CPU core!)
  const SIGMA = 0.045;
  const ES_LR = 0.025;
  const rng = makeRng(9911);
  const esCurve = [];

  const champCfg = { beamWidth: 7, maxDepth: 4, counterLookahead: true, noise: 0.0, useBossCombo: true, useComboSearch: true };
  const oppBaseline = { diff: 'medium', weights: tdFinalPacked, cfg: { beamWidth: 4, maxDepth: 3, counterLookahead: false, noise: 0.02, useBossCombo: true, useComboSearch: true } };

  // Measure starting Champion win-rate vs TD-final medium baseline
  let bestLeagueScore = (await runEval(pool, { diff: 'hard', weights: packNet(bestChampNet, 5), cfg: champCfg }, oppBaseline, 20, 50000)).winRateA;
  console.log(`  Gen  0/${ES_GENS} | Baseline Champion vs TD-Medium: ${(bestLeagueScore * 100).toFixed(1)}%`);
  esCurve.push({ gen: 0, winRateVsBaseline: +(bestLeagueScore * 100).toFixed(1) });

  for (let gen = 1; gen <= ES_GENS; gen++) {
    const t0 = performance.now();
    const noises = Array.from({ length: POP_PAIRS }, () => randomNoiseLike(champNet, rng));
    const evalTasks = [];

    for (let k = 0; k < POP_PAIRS; k++) {
      const plusNet = packNet(perturbNet(champNet, noises[k], +1, SIGMA), 5);
      const minusNet = packNet(perturbNet(champNet, noises[k], -1, SIGMA), 5);
      // Paired mirror matches against current Champion + medium baseline on identical seeds!
      const opp = gen % 2 === 1 ? oppBaseline : { diff: 'hard', weights: packNet(bestChampNet, 5), cfg: champCfg };
      evalTasks.push(pool.run(k * 2, { cmd: 'eval', playerA: { diff: 'hard', weights: plusNet, cfg: champCfg }, playerB: opp, pairs: 7, seedBase: 70000 + gen * 100 + k * 10 }));
      evalTasks.push(pool.run(k * 2 + 1, { cmd: 'eval', playerA: { diff: 'hard', weights: minusNet, cfg: champCfg }, playerB: opp, pairs: 7, seedBase: 70000 + gen * 100 + k * 10 }));
    }

    const res = await Promise.all(evalTasks);
    totalGames += POP_PAIRS * 2 * 14;

    // Antithetic NES gradient step
    const update = {};
    for (const k of KEYS) update[k] = new Float32Array(champNet[k].length);
    for (let k = 0; k < POP_PAIRS; k++) {
      const rPlus = res[k * 2];
      const rMinus = res[k * 2 + 1];
      const sPlus = (rPlus.winsA + 0.5 * rPlus.draws) / (rPlus.winsA + rPlus.winsB + rPlus.draws);
      const sMinus = (rMinus.winsA + 0.5 * rMinus.draws) / (rMinus.winsA + rMinus.winsB + rMinus.draws);
      const diffScore = sPlus - sMinus;
      for (const key of KEYS) {
        const U = update[key];
        const N = noises[k][key];
        for (let i = 0; i < U.length; i++) U[i] += diffScore * N[i];
      }
    }
    const scale = ES_LR / (2 * POP_PAIRS * SIGMA);
    for (const key of KEYS) {
      const W = champNet[key];
      const U = update[key];
      for (let i = 0; i < W.length; i++) W[i] += scale * U[i];
    }

    // Validate updated Champion against baseline
    const valRes = await runEval(pool, { diff: 'hard', weights: packNet(champNet, 5), cfg: champCfg }, oppBaseline, 20, 60000 + gen * 100);
    totalGames += valRes.total;
    if (valRes.winRateA >= bestLeagueScore) {
      bestLeagueScore = valRes.winRateA;
      bestChampNet = cloneNet(champNet);
    }
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(`  Gen ${String(gen).padStart(2)}/${ES_GENS} | Candidate vs Baseline: ${(valRes.winRateA * 100).toFixed(1)}% | Best: ${(bestLeagueScore * 100).toFixed(1)}% (${dt}s)`);
    esCurve.push({ gen, winRateVsBaseline: +(valRes.winRateA * 100).toFixed(1), bestWinRate: +(bestLeagueScore * 100).toFixed(1) });
  }

  // Stage 3: Final Calibrated Round-Robin Tournament across all 3 tiers + Random bot!
  console.log(`\n── Stage 3: Final Paired Mirror-Match Tournament (70 games per matchup across all 7 decks) ──`);
  const finalWeights = {
    version: 2,
    trainedGames: totalGames,
    trainedAt: new Date().toISOString(),
    easy: packNet(easyNet, 4),
    medium: packNet(mediumNet, 4),
    hard: packNet(bestChampNet, 4),
  };

  const pRand = { mode: 'random' };
  const pEasy = { diff: 'easy', weights: finalWeights.easy, cfg: { beamWidth: 1, maxDepth: 1, counterLookahead: false, noise: 0.22, useBossCombo: false, useComboSearch: false } };
  const pMed  = { diff: 'medium', weights: finalWeights.medium, cfg: { beamWidth: 4, maxDepth: 3, counterLookahead: false, noise: 0.03, useBossCombo: true, useComboSearch: true } };
  const pHard = { diff: 'hard', weights: finalWeights.hard, cfg: { beamWidth: 9, maxDepth: 5, counterLookahead: true, noise: 0.0, useBossCombo: true, useComboSearch: true } };

  const matchups = [
    ['Champion (Hard) vs Random', pHard, pRand, 35, 91000],
    ['Gym Leader (Medium) vs Random', pMed, pRand, 35, 92000],
    ['Rookie (Easy) vs Random', pEasy, pRand, 35, 93000],
    ['Champion (Hard) vs Rookie (Easy)', pHard, pEasy, 35, 94000],
    ['Gym Leader (Medium) vs Rookie (Easy)', pMed, pEasy, 35, 95000],
    ['Champion (Hard) vs Gym Leader (Medium)', pHard, pMed, 49, 96000],
  ];

  const tournament = [];
  for (const [label, A, B, pairs, sd] of matchups) {
    const r = await runEval(pool, A, B, pairs, sd);
    const pct = +(r.winRateA * 100).toFixed(1);
    tournament.push({ label, winsA: r.winsA, winsB: r.winsB, draws: r.draws, total: r.total, winRateA: pct });
    console.log(`  ${label.padEnd(40)} ${String(r.winsA).padStart(2)}–${String(r.winsB).padEnd(2)} (${pct}%)`);
  }

  // Write trained weights module
  const weightsJs = `// Trained Neural Value Network weights for Pokémon TCG AI difficulties.\n`
    + `// Trained locally via ${NUM_WORKERS}-core parallel self-play TD(λ) + evolutionary league refinement (${totalGames} games).\n`
    + `export const AI_WEIGHTS = ${JSON.stringify(finalWeights)};\n`;
  fs.writeFileSync(WEIGHTS_OUT, weightsJs);

  const elapsedSec = +((performance.now() - tStart) / 1000).toFixed(1);
  fs.mkdirSync(path.dirname(REPORT_OUT), { recursive: true });
  fs.writeFileSync(REPORT_OUT, JSON.stringify({ cores: NUM_WORKERS, totalGames, elapsedSec, tdCurve, esCurve, tournament }, null, 2));

  console.log(`\n✅ Training complete in ${elapsedSec}s (${totalGames} total self-play & league games on ${NUM_WORKERS} cores)!`);
  console.log(`Saved weights -> shared/ai-weights.js (${(weightsJs.length / 1024).toFixed(1)} KB)`);
  await pool.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
