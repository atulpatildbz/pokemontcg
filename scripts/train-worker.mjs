// Persistent worker thread for parallel Pokémon TCG self-play, TD(λ) gradient computation,
// and paired mirror-match tournament evaluation.
import { parentPort } from 'node:worker_threads';
import { PRESET_DECKS, expandDeck } from '../shared/cards.js';
import { applyAction, createGame, legalActions } from '../shared/engine.js';
import { chooseAiAction } from '../shared/ai.js';
import { NUM_FEATURES, accumGrad, createAdam, extractFeatures, forwardNet, unpackNet } from '../shared/value-net.js';

const DECK_KEYS = Object.keys(PRESET_DECKS);
const EXPANDED = Object.fromEntries(DECK_KEYS.map((k) => [k, expandDeck(PRESET_DECKS[k].cards)]));

function playSelfPlayBatch({ weights, games, seedBase, beamWidth, maxDepth, noise, lambda = 0.75 }) {
  const net = unpackNet(weights);
  const opt = createAdam(net);
  let totalSamples = 0;
  let totalLoss = 0;
  let totalTurns = 0;
  let finished = 0;

  const cfg = { net, beamWidth, maxDepth, counterLookahead: false, noise, useBossCombo: true, useComboSearch: true };

  for (let g = 0; g < games; g++) {
    const d0 = DECK_KEYS[(seedBase + g) % DECK_KEYS.length];
    const d1 = DECK_KEYS[(seedBase + g * 3 + 1) % DECK_KEYS.length];
    let s = createGame({
      seed: (seedBase * 1009 + g * 7919) | 0,
      players: [{ name: 'P0', deck: EXPANDED[d0] }, { name: 'P1', deck: EXPANDED[d1] }],
      silent: true,
    });

    const traj = [[], []];
    let lastTurnRecorded = -1;
    let steps = 0;

    while (s.phase !== 'gameover' && steps < 900) {
      const p = s.prompts.length ? s.prompts[0].player : s.phase === 'setup' ? (s.players[0].setupDone ? 1 : 0) : s.current;
      // Record state features once per turn right before the active player acts
      if (s.phase === 'playing' && !s.prompts.length && s.turn !== lastTurnRecorded) {
        lastTurnRecorded = s.turn;
        for (const side of [0, 1]) {
          const feat = extractFeatures(s, side);
          const val = forwardNet(net, feat);
          traj[side].push({ feat, val });
        }
      }
      const act = chooseAiAction(s, p, 'medium', cfg);
      if (!act) break;
      const r = applyAction(s, p, act, { mutate: true });
      if (!r.ok) break;
      s = r.state;
      steps++;
    }

    if (s.phase !== 'gameover') continue;
    finished++;
    totalTurns += s.turn;

    // Compute TD(λ) targets backward from final game outcome z in {-1, 0, +1}
    for (const side of [0, 1]) {
      const z = s.winner === side ? 1.0 : s.winner === 1 - side ? -1.0 : 0.0;
      const list = traj[side];
      let G = z;
      for (let t = list.length - 1; t >= 0; t--) {
        // Weight later turns slightly higher while keeping strong early-turn signal
        const recency = 0.55 + 0.45 * ((t + 1) / Math.max(1, list.length));
        totalLoss += accumGrad(net, opt, list[t].feat, G, recency);
        totalSamples++;
        G = (1 - lambda) * list[t].val + lambda * G;
      }
    }
  }

  return {
    grad: {
      wLin: opt.g.wLin,
      w1: opt.g.w1,
      b1: opt.g.b1,
      w2: opt.g.w2,
      b2: opt.g.b2,
    },
    samples: totalSamples,
    loss: totalLoss,
    finished,
    totalTurns,
  };
}

function randomBotAction(s, p) {
  const acts = legalActions(s, p);
  const atks = acts.filter((a) => a.type === 'attack');
  if (atks.length && Math.random() < 0.7) return atks[Math.floor(Math.random() * atks.length)];
  return acts[Math.floor(Math.random() * acts.length)];
}

/** Play paired mirror games between player A config and player B config (swapping seats per seed!). */
function evalMatchupBatch({ playerA, playerB, pairs, seedBase }) {
  const netA = playerA.weights ? unpackNet(playerA.weights) : null;
  const netB = playerB.weights ? unpackNet(playerB.weights) : null;
  const cfgA = playerA.mode === 'random' ? null : { ...playerA.cfg, net: netA };
  const cfgB = playerB.mode === 'random' ? null : { ...playerB.cfg, net: netB };

  let winsA = 0, winsB = 0, draws = 0;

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
        const pl = isA ? playerA : playerB;
        const cfg = isA ? cfgA : cfgB;
        const act = pl.mode === 'random'
          ? randomBotAction(s, p)
          : chooseAiAction(s, p, pl.diff || 'medium', cfg);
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

  return { winsA, winsB, draws };
}

parentPort.on('message', (msg) => {
  try {
    if (msg.cmd === 'selfplay') {
      parentPort.postMessage({ id: msg.id, ok: true, res: playSelfPlayBatch(msg) });
    } else if (msg.cmd === 'eval') {
      parentPort.postMessage({ id: msg.id, ok: true, res: evalMatchupBatch(msg) });
    }
  } catch (err) {
    parentPort.postMessage({ id: msg.id, ok: false, error: err.stack || err.message });
  }
});
