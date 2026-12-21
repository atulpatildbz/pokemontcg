// Persistent worker thread for Hybrid Tactical + Neural Residual self-play
// and paired mirror-match evaluation (including head-to-head vs old v2 Champion!).
import { parentPort } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PRESET_DECKS, expandDeck } from '../shared/cards.js';
import { applyAction, createGame, legalActions } from '../shared/engine.js';
import { chooseAiAction } from '../shared/ai.js';
import { NUM_FEATURES, NUM_TAC_WEIGHTS, extractEvalBundle, forwardNet, unpackNet } from '../shared/value-net.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DECK_KEYS = Object.keys(PRESET_DECKS);
const EXPANDED = Object.fromEntries(DECK_KEYS.map((k) => [k, expandDeck(PRESET_DECKS[k].cards)]));

let v2Chooser = null;
const v2Path = path.join(ROOT, 'data', 'baseline-v2', 'ai.js');
if (existsSync(v2Path)) {
  const mod = await import(pathToFileURL(v2Path).href);
  v2Chooser = mod.chooseAiAction;
}

function generateSelfPlay({ weights, games, seedBase, cfg, lambda = 0.80, mcBlend = 0.55 }) {
  const net = unpackNet(weights);
  const runCfg = { ...cfg, net };

  const featChunks = [];
  const tacChunks = [];
  const tgtList = [];
  const wtList = [];
  let finished = 0;
  let totalTurns = 0;

  for (let g = 0; g < games; g++) {
    const d0 = DECK_KEYS[(seedBase + g) % DECK_KEYS.length];
    const d1 = DECK_KEYS[(seedBase + g * 3 + (g % 2)) % DECK_KEYS.length];
    let s = createGame({
      seed: (seedBase * 1009 + g * 7919 + 31) | 0,
      players: [{ name: 'P0', deck: EXPANDED[d0] }, { name: 'P1', deck: EXPANDED[d1] }],
      silent: true,
    });

    const traj = [[], []];
    let lastTurn = -1;
    let steps = 0;

    while (s.phase !== 'gameover' && steps < 900) {
      const p = s.prompts.length ? s.prompts[0].player : s.phase === 'setup' ? (s.players[0].setupDone ? 1 : 0) : s.current;
      if (s.phase === 'playing' && !s.prompts.length && s.turn !== lastTurn) {
        lastTurn = s.turn;
        for (const side of [0, 1]) {
          const { feat, tac } = extractEvalBundle(s, side);
          const val = forwardNet(net, feat, tac);
          traj[side].push({ feat, tac, val });
        }
      }
      const act = chooseAiAction(s, p, 'hard', runCfg);
      if (!act) break;
      const r = applyAction(s, p, act, { mutate: true });
      if (!r.ok) break;
      s = r.state;
      steps++;
    }

    if (s.phase !== 'gameover') continue;
    finished++;
    totalTurns += s.turn;

    for (const side of [0, 1]) {
      const z = s.winner === side ? 1.0 : s.winner === 1 - side ? -1.0 : 0.0;
      const list = traj[side];
      let G = z;
      for (let t = list.length - 1; t >= 0; t--) {
        const target = mcBlend * z + (1 - mcBlend) * G;
        const recency = 0.5 + 0.5 * ((t + 1) / Math.max(1, list.length));
        featChunks.push(list[t].feat);
        tacChunks.push(list[t].tac);
        tgtList.push(target);
        wtList.push(recency);
        G = (1 - lambda) * list[t].val + lambda * G;
      }
    }
  }

  const n = tgtList.length;
  const features = new Float32Array(n * NUM_FEATURES);
  const tacs = new Float32Array(n * NUM_TAC_WEIGHTS);
  const targets = new Float32Array(n);
  const sampleWeights = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    features.set(featChunks[i], i * NUM_FEATURES);
    tacs.set(tacChunks[i], i * NUM_TAC_WEIGHTS);
    targets[i] = tgtList[i];
    sampleWeights[i] = wtList[i];
  }

  return {
    res: { features, tacs, targets, sampleWeights, count: n, finished, totalTurns },
    transfer: [features.buffer, tacs.buffer, targets.buffer, sampleWeights.buffer],
  };
}

function randomBotAction(s, p) {
  const acts = legalActions(s, p);
  const atks = acts.filter((a) => a.type === 'attack');
  if (atks.length && Math.random() < 0.7) return atks[Math.floor(Math.random() * atks.length)];
  return acts[Math.floor(Math.random() * acts.length)];
}

function evalMatchupBatch({ playerA, playerB, pairs, seedBase }) {
  const netA = playerA.weights ? unpackNet(playerA.weights) : null;
  const netB = playerB.weights ? unpackNet(playerB.weights) : null;
  const cfgA = playerA.cfg ? { ...playerA.cfg, net: netA } : null;
  const cfgB = playerB.cfg ? { ...playerB.cfg, net: netB } : null;

  let winsA = 0, winsB = 0, draws = 0;

  const pickAct = (pl, cfg, s, p) => {
    if (pl.mode === 'random') return randomBotAction(s, p);
    if (pl.mode === 'v2_baseline' && v2Chooser) return v2Chooser(s, p, pl.diff || 'hard');
    return chooseAiAction(s, p, pl.diff || 'hard', cfg);
  };

  for (let i = 0; i < pairs; i++) {
    const dk = DECK_KEYS[(seedBase + i) % DECK_KEYS.length];
    const seed = (seedBase * 4999 + i * 997 + 17) | 0;

    for (const swap of [false, true]) {
      let s = createGame({
        seed,
        players: [{ name: 'P0', deck: EXPANDED[dk] }, { name: 'P1', deck: EXPANDED[dk] }],
        silent: true,
      });
      let steps = 0;
      while (s.phase !== 'gameover' && steps < 1000) {
        const p = s.prompts.length ? s.prompts[0].player : s.phase === 'setup' ? (s.players[0].setupDone ? 1 : 0) : s.current;
        const isA = swap ? (p === 1) : (p === 0);
        const act = pickAct(isA ? playerA : playerB, isA ? cfgA : cfgB, s, p);
        if (!act) break;
        const r = applyAction(s, p, act, { mutate: true });
        if (!r.ok) break;
        s = r.state;
        steps++;
      }
      if (s.phase === 'gameover') {
        const aSeat = swap ? 1 : 0;
        if (s.winner === aSeat) winsA++;
        else if (s.winner === 1 - aSeat) winsB++;
        else draws++;
      } else {
        draws++;
      }
    }
  }

  return { res: { winsA, winsB, draws }, transfer: [] };
}

parentPort.on('message', (msg) => {
  try {
    if (msg.cmd === 'selfplay') {
      const { res, transfer } = generateSelfPlay(msg);
      parentPort.postMessage({ id: msg.id, ok: true, res }, transfer);
    } else if (msg.cmd === 'eval') {
      const { res, transfer } = evalMatchupBatch(msg);
      parentPort.postMessage({ id: msg.id, ok: true, res }, transfer);
    }
  } catch (err) {
    parentPort.postMessage({ id: msg.id, ok: false, error: err.stack || err.message });
  }
});
