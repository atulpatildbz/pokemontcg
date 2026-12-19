// Multi-difficulty Neural Value + Full-Turn Combo Search + Counter-Lookahead AI.
// Strictly information-set safe: never peeks at opponent's hidden hand, deck, or Prizes,
// and never peeks at future deck draws or future live coin flips during search.
import { CARDS, PRESET_DECKS, isBasicCreature, isCreature, isEnergy, isEvolution, isTrainer, stage2BasicName } from './cards.js';
import { MAX_BENCH, applyAction, canPayCost, energyTypes, fastCloneState, legalActions } from './engine.js';
import { evaluateState, unpackNet } from './value-net.js';
import { AI_WEIGHTS } from './ai-weights.js';

export const AI_DIFFICULTIES = {
  easy: { id: 'easy', label: 'Rookie', subtitle: 'Casual & friendly', delayMs: 620 },
  medium: { id: 'medium', label: 'Gym Leader', subtitle: 'Trained neural AI', delayMs: 560 },
  hard: { id: 'hard', label: 'Champion', subtitle: 'Apex neural + search', delayMs: 460 },
};

const TIER_CONFIG = {
  easy: {
    beamWidth: 1, maxDepth: 1, counterLookahead: false, counterPlusEnergy: false,
    noise: 0.24, useBossCombo: false, useComboSearch: false, neuralSetup: false, neuralSearchPick: false,
  },
  medium: {
    beamWidth: 4, maxDepth: 3, counterLookahead: false, counterPlusEnergy: false,
    noise: 0.03, useBossCombo: true, useComboSearch: true, neuralSetup: false, neuralSearchPick: false,
  },
  hard: {
    beamWidth: 14, maxDepth: 6, counterLookahead: true, counterPlusEnergy: true,
    noise: 0.0, useBossCombo: true, useComboSearch: true, neuralSetup: true, neuralSearchPick: true,
    diverseBeam: true, smartDrawPriority: true,
  },
};

const LOADED_NETS = {
  easy: unpackNet(AI_WEIGHTS.easy),
  medium: unpackNet(AI_WEIGHTS.medium),
  hard: unpackNet(AI_WEIGHTS.hard),
};

export function reloadAiWeights(weightsObj) {
  if (weightsObj.easy) LOADED_NETS.easy = unpackNet(weightsObj.easy);
  if (weightsObj.medium) LOADED_NETS.medium = unpackNet(weightsObj.medium);
  if (weightsObj.hard) LOADED_NETS.hard = unpackNet(weightsObj.hard);
}

export function aiTrainerName(difficulty, presetKey) {
  if (difficulty === 'easy') return 'Youngster Joey (AI)';
  if (difficulty === 'hard') {
    const names = { charizard: 'Champion Red (AI)', blastoise: 'Champion Blue (AI)', dragonite: 'Champion Lance (AI)', tyranitar: 'Champion Cynthia (AI)' };
    return names[presetKey] || 'Champion Red (AI)';
  }
  const leader = PRESET_DECKS[presetKey]?.leader || 'Gym Leader';
  return `${leader} (AI)`;
}

const card = (s, uid) => CARDS[s.cards[uid]];
const top = (s, slot) => card(s, slot.uid);
const slotEnergy = (s, slot) => energyTypes(slot.energy.map((u) => s.cards[u]));

function slotsOf(s, p) {
  const P = s.players[p];
  const out = [];
  if (P.active) out.push({ ref: 'active', slot: P.active });
  P.bench.forEach((slot, i) => out.push({ ref: `bench:${i}`, slot }));
  return out;
}

function scoreOpeningActive(c, handCards = []) {
  let sc = c.hp * 0.85;
  const minCost = c.attacks.length ? Math.min(...c.attacks.map((a) => a.cost.length)) : 3;
  if (minCost === 1) sc += 32;
  sc -= c.retreat * 12;
  if (c.hp <= 50) sc -= 40;
  // Protect Stage-2 Basics on the Bench if we hold their evolution/Rare Candy and have another sturdy starter
  const hasMatchingEvo = handCards.some((h) => h.evolvesFrom === c.name || (h.stage === 2 && stage2BasicName(h) === c.name));
  if (hasMatchingEvo && c.hp <= 70) sc -= 18;
  // Bonus if we hold matching energy for a 1-energy attack
  if (handCards.some((h) => isEnergy(h) && (h.provides.includes(c.type) || c.type === 'colorless'))) sc += 14;
  if (c.id === 'mew' || c.id === 'scyther' || c.id === 'hitmonchan' || c.id === 'lapras' || c.id === 'mewtwo' || c.id === 'zapdos') sc += 25;
  return sc;
}

/** Fast opponent promotion during search (strictly uses opponent's public Bench). */
function resolveOppPromotes(s, oppP, net) {
  let guard = 0;
  while (s.phase === 'playing' && s.prompts.length && guard++ < 4) {
    const pr = s.prompts[0];
    if (pr.player !== oppP) break;
    let bestKey = pr.options[0].key;
    let bestVal = -1e9;
    for (const o of pr.options) {
      const sim = fastCloneState(s, { silent: true });
      sim.rng = 0x51a7b3c ^ (guard * 997);
      const r = applyAction(sim, oppP, { type: 'respond', id: pr.id, choices: [o.key] }, { mutate: true });
      if (!r.ok) continue;
      const v = evaluateState(r.state, oppP, net);
      if (v > bestVal) { bestVal = v; bestKey = o.key; }
    }
    const r = applyAction(s, oppP, { type: 'respond', id: pr.id, choices: [bestKey] }, { mutate: true });
    if (!r.ok) break;
  }
}

/** Resolve any self prompts during search by picking highest value option. */
function resolveSelfPrompts(s, p, net) {
  let guard = 0;
  while (s.phase === 'playing' && s.prompts.length && guard++ < 4) {
    const pr = s.prompts[0];
    if (pr.player !== p) break;
    let bestChoices = [pr.options[0].key];
    let bestVal = -1e9;
    for (const o of pr.options) {
      const sim = fastCloneState(s, { silent: true });
      sim.rng = 0x2468ace ^ (guard * 131);
      const r = applyAction(sim, p, { type: 'respond', id: pr.id, choices: [o.key] }, { mutate: true });
      if (!r.ok) continue;
      const v = evaluateState(r.state, p, net);
      if (v > bestVal) { bestVal = v; bestChoices = [o.key]; }
    }
    const r = applyAction(s, p, { type: 'respond', id: pr.id, choices: bestChoices }, { mutate: true });
    if (!r.ok) break;
  }
}

/**
 * Evaluate a state right after our turn ends, optionally simulating opponent's best
 * visible-board counter-attack (including +1 anticipated Energy attachment from hand!).
 */
function scoreEndOfTurn(sAfter, p, net, cfg) {
  if (sAfter.phase === 'gameover') {
    if (sAfter.winner === p) return 10.0;
    if (sAfter.winner === 1 - p) return -10.0;
    return 0.0;
  }
  const baseVal = evaluateState(sAfter, p, net);
  if (!cfg.counterLookahead) return baseVal;

  const oppP = 1 - p;
  if (sAfter.current !== oppP || sAfter.phase !== 'playing') return baseVal;
  const O = sAfter.players[oppP];
  if (!O.active) return baseVal;

  let worstNow = baseVal;
  let worstPlusEn = baseVal;
  let oppCouldNow = false;
  let oppCouldPlus = false;

  const evalReply = (st, action, isPlus) => {
    const sim = fastCloneState(st, { silent: true });
    sim.rng = 0x7f4a7c15;
    const r = applyAction(sim, oppP, action, { mutate: true });
    if (!r.ok) return;
    resolveSelfPrompts(r.state, p, net);
    resolveOppPromotes(r.state, oppP, net);
    const v = r.state.phase === 'gameover'
      ? (r.state.winner === p ? 10.0 : r.state.winner === oppP ? -10.0 : 0.0)
      : evaluateState(r.state, p, net);
    if (isPlus) { oppCouldPlus = true; if (v < worstPlusEn) worstPlusEn = v; }
    else { oppCouldNow = true; if (v < worstNow) worstNow = v; }
  };

  const actCard = top(sAfter, O.active);
  const actEn = slotEnergy(sAfter, O.active);
  const canActOpp = O.active.special !== 'asleep' && O.active.special !== 'paralyzed' && O.active.noAttackTurn !== sAfter.turn;

  // 1. Direct attacks opponent already has Energy for
  if (canActOpp) {
    actCard.attacks.forEach((at, i) => {
      if (canPayCost(actEn, at.cost)) evalReply(sAfter, { type: 'attack', index: i }, false);
    });
  }

  // 2. Attacks opponent unlocks with +1 matching Energy attachment next turn! (Strictly public type info!)
  if (cfg.counterPlusEnergy && canActOpp && O.hand.length >= 1) {
    const enId = actCard.type === 'colorless' ? 'energy-fire' : `energy-${actCard.type}`;
    const plusEn = actEn.concat(CARDS[enId].provides);
    const unlocksExtra = actCard.attacks.some((at) => !canPayCost(actEn, at.cost) && canPayCost(plusEn, at.cost));
    if (unlocksExtra) {
      const simPlus = fastCloneState(sAfter, { silent: true });
      const ghostUid = '__opp_en__';
      simPlus.cards = { ...simPlus.cards, [ghostUid]: enId };
      simPlus.players[oppP].active.energy.push(ghostUid);
      actCard.attacks.forEach((at, i) => {
        if (!canPayCost(actEn, at.cost) && canPayCost(plusEn, at.cost)) {
          evalReply(simPlus, { type: 'attack', index: i }, true);
        }
      });
    }
  }

  // 3. Retreat to a Benched attacker already powered up (up to retreat cost 2 if opponent has the energy)
  const maxRet = cfg.diverseBeam ? 2 : 1;
  if (O.bench.length && actCard.retreat <= maxRet && actEn.length >= actCard.retreat
    && O.active.special !== 'asleep' && O.active.special !== 'paralyzed') {
    for (let bi = 0; bi < O.bench.length; bi++) {
      const bCard = top(sAfter, O.bench[bi]);
      const bEn = slotEnergy(sAfter, O.bench[bi]);
      if (!bCard.attacks.some((at) => canPayCost(bEn, at.cost))) continue;
      const simRet = fastCloneState(sAfter, { silent: true });
      simRet.rng = 0x31415926;
      const rr = applyAction(simRet, oppP, { type: 'retreat', to: bi }, { mutate: true });
      if (!rr.ok) continue;
      bCard.attacks.forEach((at, ai) => {
        if (canPayCost(bEn, at.cost)) evalReply(rr.state, { type: 'attack', index: ai }, false);
      });
    }
  }

  if (!oppCouldNow && !oppCouldPlus) return baseVal;
  const replyNow = oppCouldNow ? worstNow : baseVal;
  if (!oppCouldPlus) return baseVal * 0.32 + replyNow * 0.68;
  // Probability opponent has a matching Energy in hand scales with hand size (~0.45..0.75)
  const pHasEn = Math.min(0.75, 0.3 + O.hand.length * 0.08);
  const expectedReply = (1 - pHasEn) * replyNow + pHasEn * Math.min(replyNow, worstPlusEn);
  return baseVal * 0.30 + expectedReply * 0.70;
}

function stateSig(s, p) {
  const P = s.players[p];
  const O = s.players[1 - p];
  const slotSig = (sl) => (sl ? `${s.cards[sl.uid]}:${sl.damage}:${sl.energy.length}:${sl.special || ''}` : '-');
  return `${s.flags.energy ? 1 : 0}${s.flags.supporter ? 1 : 0}${s.flags.retreated ? 1 : 0}|${slotSig(P.active)}|${P.bench.map(slotSig).join(',')}|${slotSig(O.active)}|${O.bench.map(slotSig).join(',')}|${P.hand.length}`;
}

const TACTICAL_TRAINERS = new Set(['rare-candy', 'potion', 'full-heal', 'switch', 'boss-orders', 'pokemon-center-lady']);
const DRAW_ABILITIES = new Set(['psychicDraw', 'airMail']);

function tacticalCandidates(s, p, { useBossCombo = true, allowSupporters = true } = {}) {
  const legal = legalActions(s, p);
  const out = [];
  const seenKey = new Set();

  for (const a of legal) {
    if (a.type === 'playTrainer') {
      const id = s.cards[a.uid];
      if (!TACTICAL_TRAINERS.has(id)) continue;
      if (card(s, a.uid).sub === 'supporter' && !allowSupporters) continue;
      if (id === 'boss-orders' && !useBossCombo) continue;
      const k = `tr:${id}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      out.push(a);
    } else if (a.type === 'useAbility') {
      const slot = a.target === 'active' ? s.players[p].active : s.players[p].bench[+a.target.split(':')[1]];
      if (DRAW_ABILITIES.has(top(s, slot).ability?.key)) continue;
      out.push(a);
    } else if (a.type === 'attachEnergy') {
      const k = `en:${s.cards[a.uid]}:${a.target}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      out.push(a);
    } else if (a.type === 'evolve') {
      const k = `ev:${s.cards[a.uid]}:${a.target}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      out.push(a);
    } else if (a.type === 'playBasic') {
      const k = `ba:${s.cards[a.uid]}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      out.push(a);
    } else if (a.type === 'retreat' || a.type === 'attack' || a.type === 'endTurn') {
      out.push(a);
    }
  }
  return out;
}

function isRandomAttack(s, p, atkIdx) {
  const act = s.players[p].active;
  if (!act) return false;
  if (act.special === 'confused') return true;
  const at = top(s, act).attacks[atkIdx];
  return !!at?.fx.some((f) => f.flip || f.k === 'flipBonus' || f.k === 'flipBonusMulti' || f.k === 'multiFlip' || f.k === 'thrash' || f.k === 'flipFail');
}

function expandTactical(s, p, action, net) {
  const sim = fastCloneState(s, { silent: true });
  sim.rng = 0x13579bdf ^ (s.turn * 2654435761);
  const r = applyAction(sim, p, action, { mutate: true });
  if (!r.ok) return [];
  const st = r.state;
  if (st.phase === 'gameover') return [{ state: st, ended: true }];

  if (st.prompts.length && st.prompts[0].player === p) {
    const pr = st.prompts[0];
    const results = [];
    for (const o of pr.options) {
      const sim2 = fastCloneState(st, { silent: true });
      sim2.rng = 0x2468ace1;
      const r2 = applyAction(sim2, p, { type: 'respond', id: pr.id, choices: [o.key] }, { mutate: true });
      if (!r2.ok) continue;
      resolveSelfPrompts(r2.state, p, net);
      resolveOppPromotes(r2.state, 1 - p, net);
      const ended = r2.state.phase === 'gameover' || r2.state.current !== p;
      results.push({ state: r2.state, ended, promptChoice: o.key });
    }
    return results;
  }

  resolveOppPromotes(st, 1 - p, net);
  const ended = st.phase === 'gameover' || st.current !== p;
  return [{ state: st, ended }];
}

/**
 * Full-Turn Combo Beam Search: explores multi-action sequences (Rare Candy + Evolve +
 * Attach Energy + Retreat/Switch + Boss's Orders + Heal + Attack) and scores terminal
 * boards using the trained Neural Value Network + Opponent Counter-Lookahead.
 */
function searchBestTurn(s, p, net, cfg, { allowSupporters = true } = {}) {
  const { beamWidth, maxDepth, useBossCombo, noise } = cfg;
  let bestFirst = null;
  let bestScore = -1e9;

  let beam = [{ state: s, firstAction: null, score: evaluateState(s, p, net) }];

  for (let depth = 0; depth < maxDepth && beam.length; depth++) {
    const nextBeam = [];
    const seen = new Set();

    for (const node of beam) {
      const cands = tacticalCandidates(node.state, p, { useBossCombo, allowSupporters });
      for (const a of cands) {
        const first = node.firstAction || a;
        const isTerminalAct = a.type === 'attack' || a.type === 'endTurn';

        if (isTerminalAct) {
          const seeds = a.type === 'attack' && isRandomAttack(node.state, p, a.index)
            ? [0x11111111, 0x88888888]
            : [0x13579bdf];
          let totalVal = 0;
          let count = 0;
          for (const sd of seeds) {
            const sim = fastCloneState(node.state, { silent: true });
            sim.rng = sd;
            const r = applyAction(sim, p, a, { mutate: true });
            if (!r.ok) continue;
            resolveSelfPrompts(r.state, p, net);
            resolveOppPromotes(r.state, 1 - p, net);
            totalVal += scoreEndOfTurn(r.state, p, net, cfg);
            count++;
          }
          if (!count) continue;
          let val = totalVal / count;
          val -= depth * 0.002;
          if (a.type === 'endTurn') val -= 0.004;
          if (noise > 0) val += (Math.random() - 0.5) * noise;
          if (val > bestScore) { bestScore = val; bestFirst = first; }
          continue;
        }

        if (depth === maxDepth - 1) continue;

        if (a.type === 'useAbility') {
          const sl = a.target === 'active' ? node.state.players[p].active : node.state.players[p].bench[+a.target.split(':')[1]];
          if (top(node.state, sl).ability?.key === 'magneticCircuit' && top(node.state, sl).hp - sl.damage <= 30) continue;
        }

        const expanded = expandTactical(node.state, p, a, net);
        for (const ex of expanded) {
          if (ex.ended) {
            const val = scoreEndOfTurn(ex.state, p, net, cfg) - depth * 0.002;
            if (val > bestScore) { bestScore = val; bestFirst = first; }
          } else {
            const sig = stateSig(ex.state, p);
            if (seen.has(sig)) continue;
            seen.add(sig);
            nextBeam.push({ state: ex.state, firstAction: first, score: evaluateState(ex.state, p, net) });
          }
        }
      }
    }

    if (!nextBeam.length) break;
    nextBeam.sort((a, b) => b.score - a.score);
    if (cfg.diverseBeam && nextBeam.length > beamWidth) {
      // Reserve up to 3 slots for combo-starter branches (retreat / switch / boss-orders / rare-candy)
      // whose intermediate score may dip temporarily before the finishing KO!
      const chosen = nextBeam.slice(0, beamWidth - 3);
      const chosenSet = new Set(chosen);
      const comboStarters = nextBeam.filter((n) => !chosenSet.has(n)
        && (n.firstAction?.type === 'retreat'
          || (n.firstAction?.type === 'playTrainer' && ['switch', 'boss-orders', 'rare-candy'].includes(s.cards[n.firstAction.uid]))));
      for (const c of comboStarters.slice(0, 3)) { chosen.push(c); chosenSet.add(c); }
      for (const n of nextBeam) {
        if (chosen.length >= beamWidth) break;
        if (!chosenSet.has(n)) { chosen.push(n); chosenSet.add(n); }
      }
      beam = chosen;
    } else {
      beam = nextBeam.slice(0, beamWidth);
    }
  }

  return { action: bestFirst, score: bestScore, isLethal: bestScore >= 9.0 };
}

// ───────────────────────────── prompt decisions ─────────────────────────────
function answerPrompt(s, p, pr, net, cfg) {
  const P = s.players[p];
  const opts = pr.options;

  if (cfg.noise >= 0.2 && Math.random() < 0.3 && pr.min >= 1) {
    return { type: 'respond', id: pr.id, choices: [opts[Math.floor(Math.random() * opts.length)].key] };
  }

  // Card-search prompts (Poké Ball, Evolution Incense, Energy Search, Night Stretcher, Energy Retrieval)
  if (pr.handler === 'toHand') {
    const inPlayNames = new Set(slotsOf(s, p).map((x) => top(s, x.slot).name));
    const handEvoTargets = new Set(P.hand.map((u) => card(s, u)).filter(isEvolution).map((c) => c.evolvesFrom));
    const hasCandy = P.hand.some((u) => s.cards[u] === 'rare-candy');
    const neededTypes = new Map();
    for (const { ref, slot } of slotsOf(s, p)) {
      const w = ref === 'active' ? 3 : 1;
      for (const at of top(s, slot).attacks) {
        for (const t of at.cost) if (t !== 'colorless') neededTypes.set(t, (neededTypes.get(t) || 0) + w);
      }
    }

    // Deduplicate identical card IDs so neural evaluation is ultra-fast
    const byId = new Map();
    for (const o of opts) {
      const id = s.cards[o.key];
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(o.key);
    }

    const scoredIds = [];
    for (const [id, keys] of byId.entries()) {
      const c = CARDS[id];
      let sc = 10;
      if (isEnergy(c)) sc += (neededTypes.get(c.type) || 0) * 15 + c.provides.length * 10;
      else if (isEvolution(c)) {
        if (inPlayNames.has(c.evolvesFrom)) sc += 155 + c.stage * 35;
        if (c.stage === 2 && hasCandy && inPlayNames.has(stage2BasicName(c))) sc += 210;
        sc += c.hp * 0.4;
      } else if (isBasicCreature(c)) {
        if (handEvoTargets.has(c.name)) sc += 105;
        sc += c.hp * 0.7 + (c.holo ? 30 : 0);
        if (c.id === 'magikarp' && !P.hand.some((u) => s.cards[u] === 'gyarados')) sc -= 45;
      }

      // On Champion, also evaluate actual neural value gain from adding this card to hand!
      if (cfg.neuralSearchPick && pr.max === 1) {
        const sim = fastCloneState(s, { silent: true });
        sim.rng = 0x42424242;
        const r = applyAction(sim, p, { type: 'respond', id: pr.id, choices: [keys[0]] }, { mutate: true });
        if (r.ok) {
          const quick = searchBestTurn(r.state, p, net, { ...cfg, beamWidth: 3, maxDepth: 2, counterLookahead: false });
          sc += quick.score * 160;
        }
      }

      if (cfg.noise > 0) sc += (Math.random() - 0.5) * cfg.noise * 120;
      scoredIds.push({ keys, sc });
    }
    scoredIds.sort((a, b) => b.sc - a.sc);
    const flat = scoredIds.flatMap((x) => x.keys);
    const takeCount = Math.min(pr.max, flat.length);
    return { type: 'respond', id: pr.id, choices: flat.slice(0, takeCount) };
  }

  // Board-state prompts (promote, gust, snipe, curse, heal, switchOwn, rainDance, rareCandy)
  let bestKey = opts[0].key;
  let bestVal = -1e9;
  for (const o of opts) {
    const sim = fastCloneState(s, { silent: true });
    sim.rng = 0x55aa55aa;
    const r = applyAction(sim, p, { type: 'respond', id: pr.id, choices: [o.key] }, { mutate: true });
    if (!r.ok) continue;
    resolveSelfPrompts(r.state, p, net);
    resolveOppPromotes(r.state, 1 - p, net);

    let val;
    if (r.state.phase === 'gameover') {
      val = r.state.winner === p ? 10.0 : r.state.winner === 1 - p ? -10.0 : 0.0;
    } else if (pr.handler === 'gust' && r.state.current === p && r.state.turn > 1) {
      const atkSearch = searchBestTurn(r.state, p, net, { ...cfg, beamWidth: Math.min(4, cfg.beamWidth), maxDepth: 2 });
      val = atkSearch.score;
    } else if (pr.handler === 'promote' && r.state.current !== p) {
      val = scoreEndOfTurn(r.state, p, net, cfg);
    } else {
      val = evaluateState(r.state, p, net);
    }
    if (cfg.noise > 0) val += (Math.random() - 0.5) * cfg.noise;
    if (val > bestVal) { bestVal = val; bestKey = o.key; }
  }
  return { type: 'respond', id: pr.id, choices: [bestKey] };
}

// ───────────────────────────── main entry point ─────────────────────────────
export function chooseAiAction(s, p, difficulty = 'medium', override = null) {
  const diff = AI_DIFFICULTIES[difficulty] ? difficulty : 'medium';
  const cfg = override ? { ...TIER_CONFIG[diff], ...override } : TIER_CONFIG[diff];
  const net = override?.net || LOADED_NETS[diff];

  const legal = legalActions(s, p);
  if (!legal.length) return null;

  const pick = chooseRaw(s, p, net, cfg, legal);
  if (pick && applyAction(s, p, pick).ok) return pick;
  return legal[0];
}

function chooseRaw(s, p, net, cfg, legal) {
  // 1. Prompts
  const myPrompt = s.prompts.find((x) => x.player === p);
  if (myPrompt) return answerPrompt(s, p, myPrompt, net, cfg);

  const P = s.players[p];
  const O = s.players[1 - p];

  // 2. Setup
  if (s.phase === 'setup') {
    const basics = P.hand.filter((u) => isBasicCreature(card(s, u)));
    const handCards = P.hand.map((u) => card(s, u));
    if (cfg.neuralSetup && basics.length > 1) {
      // Deduplicate by card ID and evaluate each candidate Active with heuristic + neural prior
      const seen = new Set();
      let bestActive = basics[0];
      let bestScore = -1e9;
      for (const uid of basics) {
        const id = s.cards[uid];
        if (seen.has(id)) continue;
        seen.add(id);
        const bench = basics.filter((u) => u !== uid).slice(0, MAX_BENCH);
        const sim = fastCloneState(s, { silent: true });
        const r = applyAction(sim, p, { type: 'setup', active: uid, bench }, { mutate: true });
        const nnScore = r.ok ? evaluateState(r.state, p, net) * 40 : 0;
        const sc = scoreOpeningActive(card(s, uid), handCards) + nnScore;
        if (sc > bestScore) { bestScore = sc; bestActive = uid; }
      }
      return { type: 'setup', active: bestActive, bench: basics.filter((u) => u !== bestActive).slice(0, MAX_BENCH) };
    }
    const sorted = [...basics].sort((a, b) => scoreOpeningActive(card(s, b), handCards) - scoreOpeningActive(card(s, a), handCards));
    if (cfg.noise >= 0.15 && sorted.length > 1 && Math.random() < 0.35) {
      [sorted[0], sorted[1]] = [sorted[1], sorted[0]];
    }
    return { type: 'setup', active: sorted[0], bench: sorted.slice(1, 1 + MAX_BENCH) };
  }

  // 3. Rookie (easy): shallow 1-step neural + noisy policy
  if (!cfg.useComboSearch) {
    return chooseShallow(s, p, net, cfg, legal);
  }

  // 4. Phase A: Immediate WINNING LETHAL CHECK!
  if (P.prizes.length <= 2 || O.bench.length === 0) {
    const lethalCheck = searchBestTurn(s, p, net, cfg);
    if (lethalCheck.isLethal && lethalCheck.action) return lethalCheck.action;
  }

  // 5. Phase B: Free draw Abilities & search/recovery Items
  for (const a of legal) {
    if (a.type === 'useAbility' && P.deck.length > 3) {
      const slot = a.target === 'active' ? P.active : P.bench[+a.target.split(':')[1]];
      if (DRAW_ABILITIES.has(top(s, slot).ability?.key)) return a;
    }
  }

  const searchItems = ['evolution-incense', 'poke-ball', 'energy-search', 'energy-retrieval', 'night-stretcher'];
  for (const id of searchItems) {
    const act = legal.find((a) => a.type === 'playTrainer' && s.cards[a.uid] === id);
    if (!act) continue;
    if (id === 'poke-ball' && P.bench.length >= MAX_BENCH && P.hand.filter((u) => isBasicCreature(card(s, u))).length >= 2) continue;
    if (id === 'energy-search' && s.flags.energy && P.hand.some((u) => isEnergy(card(s, u)))) continue;
    return act;
  }

  // 5c. Draw Supporters vs Tactical Supporters (Boss's Orders / Pokémon Center Lady)
  const supporters = legal.filter((a) => a.type === 'playTrainer' && card(s, a.uid).sub === 'supporter');
  if (supporters.length && P.deck.length > 0) {
    const drawSup = pickDrawSupporter(s, p, supporters, cfg);
    if (drawSup) {
      // Play free board moves & Energy BEFORE Professor's Research so we never discard them!
      if (s.cards[drawSup.uid] === 'professors-research') {
        const prePlay = legal.find((a) =>
          a.type === 'playBasic'
          || a.type === 'evolve'
          || (a.type === 'playTrainer' && s.cards[a.uid] === 'rare-candy'));
        if (prePlay) return prePlay;
        if (!s.flags.energy && P.hand.some((u) => isEnergy(card(s, u)))) {
          const enSearch = searchBestTurn(s, p, net, { ...cfg, beamWidth: Math.min(4, cfg.beamWidth), maxDepth: 2 }, { allowSupporters: false });
          if (enSearch.action?.type === 'attachEnergy') return enSearch.action;
        }
      }

      // Compare tactical Supporter (Boss's Orders or Pokémon Center Lady) vs saving Supporter for draw!
      const hasTacticalSup = supporters.some((a) => s.cards[a.uid] === 'boss-orders' || s.cards[a.uid] === 'pokemon-center-lady');
      if (hasTacticalSup && s.turn > 1) {
        const withTac = searchBestTurn(s, p, net, cfg, { allowSupporters: true });
        const withoutTac = searchBestTurn(s, p, net, cfg, { allowSupporters: false });
        if (withTac.score > withoutTac.score + 0.12 && withTac.action) {
          return withTac.action;
        }
      }
      return drawSup;
    }
  }

  // 6. Phase C: Full-Turn Combo Beam Search + Opponent Counter-Lookahead!
  const plan = searchBestTurn(s, p, net, cfg);
  if (plan.action) return plan.action;
  return legal.find((a) => a.type === 'endTurn') || legal[0];
}

function pickDrawSupporter(s, p, supporters, cfg) {
  const P = s.players[p];
  const O = s.players[1 - p];

  const hop = supporters.find((a) => s.cards[a.uid] === 'hop');
  const cynthia = supporters.find((a) => s.cards[a.uid] === 'cynthia');
  const research = supporters.find((a) => s.cards[a.uid] === 'professors-research');
  const judge = supporters.find((a) => s.cards[a.uid] === 'judge');

  // Grandmaster Supporter priority: Professor's Research (7) & Cynthia (6) beat Hop (3)
  // when hand is low or lacks playable Energy/Evolutions, while preserving held combo pieces!
  if (cfg.smartDrawPriority) {
    const inPlayNames = new Set(slotsOf(s, p).map((x) => top(s, x.slot).name));
    const others = P.hand.filter((u) => !supporters.some((sp) => sp.uid === u));
    const hasEnergy = !s.flags.energy && others.some((u) => isEnergy(card(s, u)));
    const valuableHeld = others.filter((u) => {
      const c = card(s, u);
      return c.id === 'rare-candy' || c.id === 'boss-orders' || (c.stage === 2 && !inPlayNames.has(c.evolvesFrom));
    }).length;

    // 1. Professor's Research (+7 fresh cards!) when hand has 0 valuable holds (or tiny hand <= 2)
    if (research && P.deck.length >= 9 && (others.length <= 2 || (valuableHeld === 0 && others.length <= 4))) {
      return research;
    }
    // 2. Cynthia (shuffle & draw 6 without discarding valuable Stage 2s / Rare Candy!)
    if (cynthia && P.deck.length >= 6 && (others.length <= 4 || !hasEnergy)) {
      return cynthia;
    }
    // 3. Judge when opponent has a massive hand (>= 6) and our hand is weak/small
    if (judge && ((O.hand.length >= 6 && others.length <= 4) || others.length <= 2)) {
      return judge;
    }
    // 4. Hop (+3 cards, zero downside — best when holding strong cards we want to keep!)
    if (hop && P.deck.length >= 4) return hop;
    // 5. Fallback Cynthia / Research if hand is stuck
    if (cynthia && P.deck.length >= 5 && P.hand.length <= 6) return cynthia;
    if (research && P.deck.length >= 8 && others.length <= 3) return research;
    return null;
  }

  if (hop && P.deck.length >= 4) return hop;
  if (cynthia && P.hand.length <= 5 && P.deck.length >= 6) return cynthia;
  if (research && P.deck.length >= 8) {
    const others = P.hand.filter((u) => u !== research.uid);
    const valuable = others.filter((u) => {
      const c = card(s, u);
      return c.stage === 2 || c.id === 'rare-candy' || c.id === 'boss-orders';
    }).length;
    if (others.length <= 3 || (valuable === 0 && others.length <= 5)) return research;
  }
  if (judge && (P.hand.length <= 3 || (cfg.counterLookahead && O.hand.length >= 6 && P.hand.length <= 5))) return judge;

  return null;
}

/** Shallow 1-step neural policy for Rookie (Easy) difficulty — fast, fun, and beatable. */
function chooseShallow(s, p, net, cfg, legal) {
  const P = s.players[p];
  const basic = legal.find((a) => a.type === 'playBasic');
  if (basic && P.bench.length < 3) return basic;
  const evo = legal.find((a) => a.type === 'evolve');
  if (evo) return evo;
  const search = legal.find((a) => a.type === 'playTrainer' && ['poke-ball', 'energy-search', 'hop'].includes(s.cards[a.uid]));
  if (search) return search;

  let best = legal.find((a) => a.type === 'endTurn') || legal[0];
  let bestVal = -1e9;
  const seen = new Set();
  for (const a of legal) {
    if (a.type === 'playTrainer' && ['professors-research', 'cynthia', 'judge', 'boss-orders', 'rare-candy'].includes(s.cards[a.uid]) && Math.random() < 0.55) continue;
    const k = `${a.type}:${a.uid ? s.cards[a.uid] : ''}:${a.target || a.to || a.index || ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const sim = fastCloneState(s, { silent: true });
    sim.rng = 0x1234567;
    const r = applyAction(sim, p, a, { mutate: true });
    if (!r.ok) continue;
    resolveSelfPrompts(r.state, p, net);
    resolveOppPromotes(r.state, 1 - p, net);
    let val = r.state.phase === 'gameover'
      ? (r.state.winner === p ? 10.0 : -10.0)
      : evaluateState(r.state, p, net);
    if (a.type === 'attack') val += 0.12;
    if (a.type === 'attachEnergy') val += 0.18;
    if (a.type === 'endTurn') val -= 0.08;
    val += (Math.random() - 0.5) * cfg.noise;
    if (val > bestVal) { bestVal = val; best = a; }
  }
  return best;
}
