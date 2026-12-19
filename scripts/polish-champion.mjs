// Warm-start Apex Champion polisher: builds on top of trained shared/ai-weights.js
// using the upgraded diverseBeam + smartDrawPriority Champion search,
// fresh high-quality self-play, and low-noise 200-game gated Hall-of-Fame refinement.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { NUM_FEATURES, accumGrad, cloneNet, createAdam, packNet, stepAdam, unpackNet } from '../shared/value-net.js';
import { AI_WEIGHTS } from '../shared/ai-weights.js';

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

const APEX_CFG = {
  beamWidth: 14, maxDepth: 6, counterLookahead: true, counterPlusEnergy: true,
  noise: 0.0, useBossCombo: true, useComboSearch: true, neuralSetup: true, neuralSearchPick: true,
  diverseBeam: true, smartDrawPriority: true,
};
const APEX_EVAL_CFG = {
  beamWidth: 10, maxDepth: 5, counterLookahead: true, counterPlusEnergy: true,
  noise: 0.0, useBossCombo: true, useComboSearch: true, neuralSetup: true, neuralSearchPick: true,
  diverseBeam: true, smartDrawPriority: true,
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
  const rng = makeRng(7772026);
  let totalGames = AI_WEIGHTS.trainedGames || 0;

  const v2Opp = { mode: 'v2_baseline', diff: 'hard' };
  const medOpp = { diff: 'medium', weights: AI_WEIGHTS.medium, cfg: MED_CFG };
  const startV3Net = unpackNet(AI_WEIGHTS.hard);
  const startV3Opp = { diff: 'hard', weights: AI_WEIGHTS.hard, cfg: APEX_EVAL_CFG };

  console.log(`🔥 Starting Warm-Start Apex Champion Polish on ${NUM_WORKERS} cores (starting from ${totalGames} games)...`);

  // Step 0: Measure upgraded search with existing v3 weights (200 paired games each!)
  const initV2 = HAS_V2 ? await runEval(pool, { diff: 'hard', weights: AI_WEIGHTS.hard, cfg: APEX_CFG }, v2Opp, 100, 200000) : null;
  const initMed = await runEval(pool, { diff: 'hard', weights: AI_WEIGHTS.hard, cfg: APEX_CFG }, medOpp, 100, 201000);
  totalGames += (initV2?.total || 0) + initMed.total;
  console.log(`  Start (upgraded search + v3 weights): vs v2-Champ=${initV2 ? (initV2.winRateA * 100).toFixed(1) + '% (' + initV2.winsA + '–' + initV2.winsB + ')' : 'n/a'} | vs Gym Leader=${(initMed.winRateA * 100).toFixed(1)}% (${initMed.winsA}–${initMed.winsB})`);

  // Step 1: Fresh High-Quality Self-Play Value Fine-Tuning (8 gens × 250 games = 2,000 Apex self-play games!)
  console.log(`\n── Polish Stage 1: Apex Self-Play Fine-Tuning (8 gens × 250 games on full counter-lookahead) ──`);
  let net = cloneNet(startV3Net);
  const opt = createAdam(net);
  let bestNet = cloneNet(startV3Net);
  let bestCombined = initV2 ? (0.55 * initV2.winRateA + 0.45 * initMed.winRateA) : initMed.winRateA;
  let bestVsV2 = initV2 ? initV2.winRateA : 0;
  let bestVsMed = initMed.winRateA;

  const cap = 120000;
  const bufFeat = new Float32Array(cap * NUM_FEATURES);
  const bufTgt = new Float32Array(cap);
  const bufWt = new Float32Array(cap);
  let bufSize = 0, bufCur = 0;

  const spCfg = { ...APEX_EVAL_CFG, beamWidth: 7, maxDepth: 4, noise: 0.025 };
  const polishHistory = [];

  for (let iter = 1; iter <= 8; iter++) {
    const t0 = performance.now();
    const genW = packNet(bestNet, 5);
    const batches = await Promise.all(
      Array.from({ length: NUM_WORKERS }, (_, w) =>
        pool.run(w, { cmd: 'selfplay', weights: genW, games: 25, seedBase: 300000 + iter * 1000 + w * 73, cfg: spCfg, lambda: 0.82, mcBlend: 0.55 }))
    );
    let fin = 0;
    for (const b of batches) {
      fin += b.finished;
      for (let i = 0; i < b.count; i++) {
        bufFeat.set(b.features.subarray(i * NUM_FEATURES, (i + 1) * NUM_FEATURES), bufCur * NUM_FEATURES);
        bufTgt[bufCur] = b.targets[i];
        bufWt[bufCur] = b.sampleWeights[i];
        bufCur = (bufCur + 1) % cap;
        if (bufSize < cap) bufSize++;
      }
    }
    totalGames += fin;

    // Gentle fine-tuning Adam steps
    const lr = 0.0007 * (1 - (iter - 1) / 10);
    const xView = new Float32Array(NUM_FEATURES);
    let loss = 0, samples = 0;
    for (let st = 0; st < 260; st++) {
      for (let b = 0; b < 512; b++) {
        const idx = Math.floor(rng() * bufSize);
        const off = idx * NUM_FEATURES;
        for (let k = 0; k < NUM_FEATURES; k++) xView[k] = bufFeat[off + k];
        loss += accumGrad(net, opt, xView, bufTgt[idx], bufWt[idx]);
        samples++;
      }
      stepAdam(net, opt, 512, { lr, wd: 2e-4 });
    }
    const mse = loss / samples;
    const dt = ((performance.now() - t0) / 1000).toFixed(1);

    let mark = '';
    if (iter % 2 === 0) {
      const pCand = { diff: 'hard', weights: packNet(net, 5), cfg: APEX_EVAL_CFG };
      const rV2 = HAS_V2 ? await runEval(pool, pCand, v2Opp, 60, 320000 + iter * 200) : null;
      const rMed = await runEval(pool, pCand, medOpp, 60, 330000 + iter * 200);
      totalGames += (rV2?.total || 0) + rMed.total;
      const comb = rV2 ? (0.55 * rV2.winRateA + 0.45 * rMed.winRateA) : rMed.winRateA;
      if (comb > bestCombined) {
        bestCombined = comb;
        bestNet = cloneNet(net);
        if (rV2) bestVsV2 = rV2.winRateA;
        bestVsMed = rMed.winRateA;
        mark = ' ★ NEW BEST';
      }
      console.log(`  SP ${iter}/8 | buf=${bufSize} | MSE=${mse.toFixed(4)} | vs v2=${rV2 ? (rV2.winRateA * 100).toFixed(1) + '%' : 'n/a'} | vs Med=${(rMed.winRateA * 100).toFixed(1)}% (${dt}s)${mark}`);
      polishHistory.push({ phase: 'selfplay', step: iter, vsV2: rV2 ? +(rV2.winRateA * 100).toFixed(1) : null, vsMed: +(rMed.winRateA * 100).toFixed(1) });
    } else {
      console.log(`  SP ${iter}/8 | buf=${bufSize} | MSE=${mse.toFixed(4)} (${dt}s)`);
    }
  }

  // Step 2: Low-Noise Hall-of-Fame Evolutionary Optimization (up to 16 gens, 200-game strict gating!)
  console.log(`\n── Polish Stage 2: Low-Noise Hall-of-Fame Evolutionary Refinement (strict 200-game gating) ──`);
  let curNet = cloneNet(bestNet);
  let sigma = 0.030;
  let esLr = 0.018;
  let stale = 0;
  const hof = [...(HAS_V2 ? [v2Opp] : []), startV3Opp, medOpp];

  for (let gen = 1; gen <= 16; gen++) {
    const t0 = performance.now();
    const noises = Array.from({ length: 5 }, () => randomNoiseLike(curNet, rng));
    const opp = hof[(gen - 1) % hof.length];
    const tasks = [];
    for (let k = 0; k < 5; k++) {
      const sd = 400000 + gen * 300 + k * 30;
      tasks.push(pool.run(k * 2, { cmd: 'eval', playerA: { diff: 'hard', weights: packNet(perturbNet(curNet, noises[k], +1, sigma), 5), cfg: APEX_EVAL_CFG }, playerB: opp, pairs: 14, seedBase: sd }));
      tasks.push(pool.run(k * 2 + 1, { cmd: 'eval', playerA: { diff: 'hard', weights: packNet(perturbNet(curNet, noises[k], -1, sigma), 5), cfg: APEX_EVAL_CFG }, playerB: opp, pairs: 14, seedBase: sd }));
    }
    const res = await Promise.all(tasks);
    totalGames += 5 * 2 * 28;

    const update = {};
    for (const k of KEYS) update[k] = new Float32Array(curNet[k].length);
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

    const cand = cloneNet(curNet);
    const sc = esLr / (2 * 5 * sigma);
    for (const key of KEYS) {
      const W = cand[key], U = update[key];
      for (let i = 0; i < W.length; i++) W[i] += sc * U[i];
    }

    // Strict 200-game paired evaluation (100 vs v2 + 100 vs Gym Leader)
    const pCand = { diff: 'hard', weights: packNet(cand, 5), cfg: APEX_EVAL_CFG };
    const rV2 = HAS_V2 ? await runEval(pool, pCand, v2Opp, 50, 500000 + gen * 200) : null;
    const rMed = await runEval(pool, pCand, medOpp, 50, 510000 + gen * 200);
    totalGames += (rV2?.total || 0) + rMed.total;
    const comb = rV2 ? (0.55 * rV2.winRateA + 0.45 * rMed.winRateA) : rMed.winRateA;

    let mark = '';
    if (comb > bestCombined + 0.005) {
      // Confirm head-to-head vs current bestNet on 100 paired games!
      const h2h = await runEval(pool, pCand, { diff: 'hard', weights: packNet(bestNet, 5), cfg: APEX_EVAL_CFG }, 50, 520000 + gen * 200);
      totalGames += h2h.total;
      if (h2h.winRateA >= 0.50) {
        bestCombined = comb;
        bestNet = cloneNet(cand);
        curNet = cloneNet(cand);
        if (rV2) bestVsV2 = rV2.winRateA;
        bestVsMed = rMed.winRateA;
        stale = 0;
        mark = ` ★ PROMOTED (h2h ${(h2h.winRateA * 100).toFixed(1)}%)`;
      } else {
        stale++;
      }
    } else {
      stale++;
      if (stale % 2 === 0) {
        curNet = cloneNet(bestNet);
        sigma = Math.max(0.010, sigma * 0.72);
        esLr = Math.max(0.006, esLr * 0.78);
      }
    }

    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(`  ES ${String(gen).padStart(2)}/16 | σ=${sigma.toFixed(3)} | vs v2=${rV2 ? (rV2.winRateA * 100).toFixed(1) + '%' : 'n/a'} | vs Med=${(rMed.winRateA * 100).toFixed(1)}% | Best=${(bestCombined * 100).toFixed(1)}% (${dt}s)${mark}`);
    polishHistory.push({ phase: 'es', step: gen, vsV2: rV2 ? +(rV2.winRateA * 100).toFixed(1) : null, vsMed: +(rMed.winRateA * 100).toFixed(1), promoted: !!mark });

    if (stale >= 5 && sigma <= 0.014) {
      console.log(`  🏁 Apex Champion plateau confirmed after ${gen} low-noise league generations!`);
      break;
    }
  }

  // Step 3: Definitive 200-Game Paired Mirror-Match Benchmark (all 7 decks!)
  console.log(`\n── Final 200-Game Paired Mirror-Match Tournament (Apex Champion) ──`);
  const finalWeights = {
    version: 4,
    trainedGames: totalGames,
    trainedAt: new Date().toISOString(),
    easy: AI_WEIGHTS.easy,
    medium: AI_WEIGHTS.medium,
    hard: packNet(bestNet, 4),
  };

  const pRand = { mode: 'random' };
  const pEasy = { diff: 'easy', weights: finalWeights.easy, cfg: EASY_CFG };
  const pMed  = { diff: 'medium', weights: finalWeights.medium, cfg: MED_CFG };
  const pHard = { diff: 'hard', weights: finalWeights.hard, cfg: APEX_CFG };

  const matchups = [
    ...(HAS_V2 ? [['Champion Apex (v4) vs Old Champion (v2)', pHard, v2Opp, 100, 610000]] : []),
    ['Champion (Hard) vs Gym Leader (Medium)', pHard, pMed, 100, 611000],
    ['Champion (Hard) vs Rookie (Easy)', pHard, pEasy, 70, 612000],
    ['Gym Leader (Medium) vs Rookie (Easy)', pMed, pEasy, 70, 613000],
    ['Rookie (Easy) vs Random', pEasy, pRand, 49, 614000],
    ['Champion (Hard) vs Random', pHard, pRand, 49, 615000],
  ];

  const tournament = [];
  for (const [label, A, B, pairs, sd] of matchups) {
    const r = await runEval(pool, A, B, pairs, sd);
    const pct = +(r.winRateA * 100).toFixed(1);
    tournament.push({ label, winsA: r.winsA, winsB: r.winsB, draws: r.draws, total: r.total, winRateA: pct });
    console.log(`  ${label.padEnd(42)} ${String(r.winsA).padStart(3)}–${String(r.winsB).padEnd(3)} (${pct}%)`);
  }

  const weightsJs = `// Trained 48-Feature Residual Neural Value Network weights for Pokémon TCG AI difficulties.\n`
    + `// Trained locally via ${NUM_WORKERS}-core AlphaZero-style self-play + Hall-of-Fame league (${totalGames} total games).\n`
    + `export const AI_WEIGHTS = ${JSON.stringify(finalWeights)};\n`;
  fs.writeFileSync(WEIGHTS_OUT, weightsJs);

  const prevReport = fs.existsSync(REPORT_OUT) ? JSON.parse(fs.readFileSync(REPORT_OUT, 'utf8')) : {};
  const elapsedSec = +((performance.now() - tStart) / 1000).toFixed(1);
  fs.writeFileSync(REPORT_OUT, JSON.stringify({ ...prevReport, totalGames, polishSec: elapsedSec, polishHistory, tournament }, null, 2));

  console.log(`\n✅ Apex Champion polish complete in ${elapsedSec}s (${totalGames} cumulative training games)!`);
  await pool.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
