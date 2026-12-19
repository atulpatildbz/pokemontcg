// Multi-difficulty Neural Value + Turn-Combo Search AI for Pokémon TCG Private Arena.
// Strictly information-set safe: never peeks at opponent's hidden hand, deck, or Prizes,
// and never peeks at future deck draws or future live coin flips during search.
import { CARDS, PRESET_DECKS, isBasicCreature, isCreature, isEnergy, isEvolution, isTrainer, stage2BasicName } from './cards.js';
import { MAX_BENCH, applyAction, canPayCost, computeModifiedDamage, energyTypes, fastCloneState, legalActions } from './engine.js';
import { evaluateState, maxUsableDamage, unpackNet } from './value-net.js';
import { AI_WEIGHTS } from './ai-weights.js';

export const AI_DIFFICULTIES = {
  easy: { id: 'easy', label: 'Rookie', subtitle: 'Casual & friendly', delayMs: 620 },
  medium: { id: 'medium', label: 'Gym Leader', subtitle: 'Trained neural AI', delayMs: 560 },
  hard: { id: 'hard', label: 'Champion', subtitle: 'Neural + combo search', delayMs: 480 },
};

const TIER_CONFIG = {
  easy:   { beamWidth: 1, maxDepth: 1, counterLookahead: false, noise: 0.22, useBossCombo: false, useComboSearch: false },
  medium: { beamWidth: 4, maxDepth: 3, counterLookahead: false, noise: 0.03, useBossCombo: true,  useComboSearch: true },
  hard:   { beamWidth: 9, maxDepth: 5, counterLookahead: true,  noise: 0.0,  useBossCombo: true,  useComboSearch: true },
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

/** Score a Basic Pokémon for opening Active spot during setup. */
function scoreOpeningActive(c) {
  let sc = c.hp * 0.8;
  const minCost = c.attacks.length ? Math.min(...c.attacks.map((a) => a.cost.length)) : 3;
  if (minCost === 1) sc += 30;
  sc -= c.retreat * 10;
  if (c.hp <= 50) sc -= 35;
  if (c.id === 'mew' || c.id === 'scyther' || c.id === 'hitmonchan' || c.id === 'lapras' || c.id === 'mewtwo' || c.id === 'zapdos') sc += 25;
  return sc;
}

/** Fast heuristic opponent promotion during search (only uses opponent's public Bench). */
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
 * visible-board counter-attack (strictly public board, zero hidden-hand peeking!).
 */
function scoreEndOfTurn(sAfter, p, net, counterLookahead) {
  if (sAfter.phase === 'gameover') {
    if (sAfter.winner === p) return 10.0;
    if (sAfter.winner === 1 - p) return -10.0;
    return 0.0;
  }
  const baseVal = evaluateState(sAfter, p, net);
  if (!counterLookahead) return baseVal;

  const oppP = 1 - p;
  if (sAfter.current !== oppP || sAfter.phase !== 'playing') return baseVal;

  const O = sAfter.players[oppP];
  if (!O.active) return baseVal;

  // Test opponent's visible attacks (and free/1-energy bench pivot attacks)
  let worstForMe = baseVal;
  const testOppAction = (st, action) => {
    const sim = fastCloneState(st, { silent: true });
    sim.rng = 0x7f4a7c15;
    const r = applyAction(sim, oppP, action, { mutate: true });
    if (!r.ok) return;
    resolveSelfPrompts(r.state, p, net);
    resolveOppPromotes(r.state, oppP, net);
    const v = r.state.phase === 'gameover'
      ? (r.state.winner === p ? 10.0 : r.state.winner === oppP ? -10.0 : 0.0)
      : evaluateState(r.state, p, net);
    if (v < worstForMe) worstForMe = v;
  };

  // 1. Direct attacks from opponent's Active
  const actCard = top(sAfter, O.active);
  const actEn = slotEnergy(sAfter, O.active);
  let oppCouldAttack = false;
  if (O.active.special !== 'asleep' && O.active.special !== 'paralyzed' && O.active.noAttackTurn !== sAfter.turn) {
    actCard.attacks.forEach((at, i) => {
      if (canPayCost(actEn, at.cost)) {
        oppCouldAttack = true;
        testOppAction(sAfter, { type: 'attack', index: i });
      }
    });
  }

  // 2. Free or 1-energy retreat to a Benched attacker (if opponent has bench & can retreat)
  if (O.bench.length && actCard.retreat <= 1 && actEn.length >= actCard.retreat
    && O.active.special !== 'asleep' && O.active.special !== 'paralyzed') {
    for (let bi = 0; bi < O.bench.length; bi++) {
      const bCard = top(sAfter, O.bench[bi]);
      const bEn = slotEnergy(sAfter, O.bench[bi]);
      const canHit = bCard.attacks.some((at) => canPayCost(bEn, at.cost));
      if (!canHit) continue;
      const simRet = fastCloneState(sAfter, { silent: true });
      simRet.rng = 0x31415926;
      const rr = applyAction(simRet, oppP, { type: 'retreat', to: bi }, { mutate: true });
      if (!rr.ok) continue;
      bCard.attacks.forEach((at, ai) => {
        if (canPayCost(bEn, at.cost)) {
          oppCouldAttack = true;
          testOppAction(rr.state, { type: 'attack', index: ai });
        }
      });
    }
  }

  if (!oppCouldAttack) return baseVal;
  return baseVal * 0.35 + worstForMe * 0.65;
}

/** Compact board+hand signature to deduplicate equivalent states inside turn beam search. */
function stateSig(s, p) {
  const P = s.players[p];
  const O = s.players[1 - p];
  const slotSig = (sl) => (sl ? `${s.cards[sl.uid]}:${sl.damage}:${sl.energy.length}:${sl.special || ''}` : '-');
  return `${s.flags.energy ? 1 : 0}${s.flags.supporter ? 1 : 0}${s.flags.retreated ? 1 : 0}|${slotSig(P.active)}|${P.bench.map(slotSig).join(',')}|${slotSig(O.active)}|${O.bench.map(slotSig).join(',')}|${P.hand.length}`;
}

/** Is an action a tactical (non-deck-peeking) move eligible for full-turn beam search? */
const TACTICAL_TRAINERS = new Set(['rare-candy', 'potion', 'full-heal', 'switch', 'boss-orders', 'pokemon-center-lady']);
const DRAW_ABILITIES = new Set(['psychicDraw', 'airMail']);

function tacticalCandidates(s, p, { useBossCombo = true } = {}) {
  const legal = legalActions(s, p);
  const out = [];
  const seenKey = new Set();

  for (const a of legal) {
    if (a.type === 'playTrainer') {
      const id = s.cards[a.uid];
      if (!TACTICAL_TRAINERS.has(id)) continue;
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

/** Check if an attack involves coin flips so we average two opposite seeds during search. */
function isRandomAttack(s, p, atkIdx) {
  const act = s.players[p].active;
  if (!act) return false;
  if (act.special === 'confused') return true;
  const at = top(s, act).attacks[atkIdx];
  return !!at?.fx.some((f) => f.flip || f.k === 'flipBonus' || f.k === 'flipBonusMulti' || f.k === 'multiFlip' || f.k === 'thrash' || f.k === 'flipFail');
}

/** Expand a single tactical action (including branching on any immediate self prompt). */
function expandTactical(s, p, action, net) {
  const sim = fastCloneState(s, { silent: true });
  sim.rng = 0x13579bdf ^ (s.turn * 2654435761);
  const r = applyAction(sim, p, action, { mutate: true });
  if (!r.ok) return [];
  const st = r.state;
  if (st.phase === 'gameover') return [{ state: st, ended: true }];

  // If action created a self prompt (Boss's Orders, Switch, Potion, Rain Dance, Cursed Shadow, Rare Candy, Snipe)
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
 * Full-Turn Combo Beam Search: searches multi-action turn sequences (e.g. Rare Candy +
 * Attach Energy + Retreat/Switch + Boss's Orders + Attack) and scores terminal end-of-turn
 * boards using the trained Neural Value Network + optional Opponent Counter-Lookahead.
 */
function searchBestTurn(s, p, net, cfg) {
  const { beamWidth, maxDepth, counterLookahead, useBossCombo, noise } = cfg;
  let bestFirst = null;
  let bestScore = -1e9;
  const terminalOptions = [];

  let beam = [{ state: s, firstAction: null, score: evaluateState(s, p, net) }];

  for (let depth = 0; depth < maxDepth && beam.length; depth++) {
    const nextBeam = [];
    const seen = new Set();

    for (const node of beam) {
      const cands = tacticalCandidates(node.state, p, { useBossCombo });
      for (const a of cands) {
        const first = node.firstAction || a;
        const isTerminalAct = a.type === 'attack' || a.type === 'endTurn';

        if (isTerminalAct) {
          // For coin-flip attacks, average 2 opposite seeds for unbiased EV (never peeks at real RNG!)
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
            totalVal += scoreEndOfTurn(r.state, p, net, counterLookahead);
            count++;
          }
          if (!count) continue;
          let val = totalVal / count;
          // Tiny tie-breaker: prefer shorter winning sequences & attacking over needless passing
          val -= depth * 0.002;
          if (a.type === 'endTurn') val -= 0.004;
          if (noise > 0) val += (Math.random() - 0.5) * noise;
          terminalOptions.push({ first, val, isLethal: val >= 9.0 });
          if (val > bestScore) { bestScore = val; bestFirst = first; }
          continue;
        }

        // Skip expanding intermediate actions on final depth (except attacks/endTurn above)
        if (depth === maxDepth - 1) continue;

        // Avoid needless Magnezone self-KO
        if (a.type === 'useAbility') {
          const sl = a.target === 'active' ? node.state.players[p].active : node.state.players[p].bench[+a.target.split(':')[1]];
          if (top(node.state, sl).ability?.key === 'magneticCircuit' && top(node.state, sl).hp - sl.damage <= 30) continue;
        }

        const expanded = expandTactical(node.state, p, a, net);
        for (const ex of expanded) {
          if (ex.ended) {
            const val = scoreEndOfTurn(ex.state, p, net, counterLookahead) - depth * 0.002;
            terminalOptions.push({ first, val, isLethal: val >= 9.0 });
            if (val > bestScore) { bestScore = val; bestFirst = first; }
          } else {
            const sig = stateSig(ex.state, p);
            if (seen.has(sig)) continue;
            seen.add(sig);
            const midScore = evaluateState(ex.state, p, net);
            nextBeam.push({ state: ex.state, firstAction: first, score: midScore });
          }
        }
      }
    }

    if (!nextBeam.length) break;
    nextBeam.sort((a, b) => b.score - a.score);
    beam = nextBeam.slice(0, beamWidth);
  }

  return { action: bestFirst, score: bestScore, isLethal: bestScore >= 9.0 };
}

// ───────────────────────────── prompt decisions (Value-Net powered!) ─────────────────────────────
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
    const scored = opts.map((o) => {
      const c = card(s, o.key);
      let sc = 10;
      if (isEnergy(c)) sc += (neededTypes.get(c.type) || 0) * 15 + c.provides.length * 10;
      else if (isEvolution(c)) {
        if (inPlayNames.has(c.evolvesFrom)) sc += 150 + c.stage * 35;
        if (c.stage === 2 && hasCandy && inPlayNames.has(stage2BasicName(c))) sc += 200;
        sc += c.hp * 0.4;
      } else if (isBasicCreature(c)) {
        if (handEvoTargets.has(c.name)) sc += 100;
        sc += c.hp * 0.7 + (c.holo ? 30 : 0);
        if (c.id === 'magikarp' && !P.hand.some((u) => s.cards[u] === 'gyarados')) sc -= 45;
      }
      if (cfg.noise > 0) sc += (Math.random() - 0.5) * cfg.noise * 120;
      return { key: o.key, sc };
    }).sort((a, b) => b.sc - a.sc);
    const takeCount = Math.min(pr.max, scored.length);
    return { type: 'respond', id: pr.id, choices: scored.slice(0, takeCount).map((x) => x.key) };
  }

  // Board-state prompts (promote, gust, snipe, curse, heal, switchOwn, rainDance, rareCandy)
  // Evaluate EVERY option by simulating it with the Neural Value Net (+ counter-lookahead on Hard)!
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
      // For Boss's Orders, evaluate the best follow-up attack against this dragged-in target!
      const atkSearch = searchBestTurn(r.state, p, net, { ...cfg, beamWidth: Math.min(4, cfg.beamWidth), maxDepth: 2 });
      val = atkSearch.score;
    } else if (pr.handler === 'promote' && r.state.current !== p) {
      val = scoreEndOfTurn(r.state, p, net, cfg.counterLookahead);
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
    const sorted = [...basics].sort((a, b) => scoreOpeningActive(card(s, b)) - scoreOpeningActive(card(s, a)));
    if (cfg.noise >= 0.15 && sorted.length > 1 && Math.random() < 0.35) {
      [sorted[0], sorted[1]] = [sorted[1], sorted[0]];
    }
    return { type: 'setup', active: sorted[0], bench: sorted.slice(1, 1 + MAX_BENCH) };
  }

  // 3. For Rookie (easy): fast 1-step neural + noisy policy (no deep combo search)
  if (!cfg.useComboSearch) {
    return chooseShallow(s, p, net, cfg, legal);
  }

  // 4. Phase A: Check if we have an immediate WINNING LETHAL COMBO on board right now!
  // (e.g., Attach Energy + Retreat + Boss's Orders + Attack for our last Prize!)
  if (P.prizes.length <= 2 || O.bench.length === 0) {
    const lethalCheck = searchBestTurn(s, p, net, cfg);
    if (lethalCheck.isLethal && lethalCheck.action) return lethalCheck.action;
  }

  // 5. Phase B: Information-gathering & free value plays (deck-thinning BEFORE combo search!)
  // 5a. Free draw Abilities (Alakazam Mind Read, Pidgeot Air Mail) when deck is safe
  for (const a of legal) {
    if (a.type === 'useAbility' && P.deck.length > 3) {
      const slot = a.target === 'active' ? P.active : P.bench[+a.target.split(':')[1]];
      if (DRAW_ABILITIES.has(top(s, slot).ability?.key)) return a;
    }
  }

  // 5b. Search & recovery Items (thin deck & grab pieces before Supporters / combo search)
  const searchItems = ['evolution-incense', 'poke-ball', 'energy-search', 'energy-retrieval', 'night-stretcher'];
  for (const id of searchItems) {
    const act = legal.find((a) => a.type === 'playTrainer' && s.cards[a.uid] === id);
    if (!act) continue;
    if (id === 'poke-ball' && P.bench.length >= MAX_BENCH && P.hand.filter((u) => isBasicCreature(card(s, u))).length >= 2) continue;
    if (id === 'energy-search' && s.flags.energy && P.hand.some((u) => isEnergy(card(s, u)))) continue;
    return act;
  }

  // 5c. Play Draw Supporters (Hop, Cynthia, Professor's Research, Judge) when helpful —
  //     UNLESS Boss's Orders / Pokémon Center Lady gives a bigger tactical payoff right now!
  const supporters = legal.filter((a) => a.type === 'playTrainer' && card(s, a.uid).sub === 'supporter');
  if (supporters.length && P.deck.length > 0) {
    const drawSup = pickDrawSupporter(s, p, supporters, cfg);
    if (drawSup) {
      // If we want to play Professor's Research and still have free plays (Basics, Evos, Rare Candy, Energy),
      // execute those FIRST so we don't discard them!
      if (s.cards[drawSup.uid] === 'professors-research') {
        const prePlay = legal.find((a) =>
          a.type === 'playBasic'
          || a.type === 'evolve'
          || (a.type === 'playTrainer' && s.cards[a.uid] === 'rare-candy'));
        if (prePlay) return prePlay;
        // Attach energy before discarding hand with Professor's Research!
        if (!s.flags.energy && P.hand.some((u) => isEnergy(card(s, u)))) {
          const enSearch = searchBestTurn(s, p, net, { ...cfg, beamWidth: Math.min(4, cfg.beamWidth), maxDepth: 2 });
          if (enSearch.action?.type === 'attachEnergy') return enSearch.action;
        }
      }

      // If we ALSO hold Boss's Orders, compare whether Boss's Orders takes a KO right now!
      const hasBoss = supporters.some((a) => s.cards[a.uid] === 'boss-orders');
      if (hasBoss && s.turn > 1 && O.bench.length) {
        const withBoss = searchBestTurn(s, p, net, cfg);
        const withoutBoss = searchBestTurn(s, p, net, { ...cfg, useBossCombo: false });
        if (withBoss.score > withoutBoss.score + 0.14 && withBoss.action) {
          return withBoss.action; // Boss's Orders combo beats drawing!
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

  // Hop: pure +3 cards, zero downside
  const hop = supporters.find((a) => s.cards[a.uid] === 'hop');
  if (hop && P.deck.length >= 4) return hop;

  // Cynthia: shuffle hand & draw 6 without discarding
  const cynthia = supporters.find((a) => s.cards[a.uid] === 'cynthia');
  if (cynthia && P.hand.length <= 5 && P.deck.length >= 6) return cynthia;

  // Professor's Research: draw 7 when hand is small or lacks valuable holds
  const research = supporters.find((a) => s.cards[a.uid] === 'professors-research');
  if (research && P.deck.length >= 8) {
    const others = P.hand.filter((u) => u !== research.uid);
    const valuable = others.filter((u) => {
      const c = card(s, u);
      return c.stage === 2 || c.id === 'rare-candy' || c.id === 'boss-orders';
    }).length;
    if (others.length <= 3 || (valuable === 0 && others.length <= 5)) return research;
  }

  // Judge: refresh small hand or disrupt opponent's huge hand
  const judge = supporters.find((a) => s.cards[a.uid] === 'judge');
  if (judge && (P.hand.length <= 3 || (cfg.counterLookahead && O.hand.length >= 6 && P.hand.length <= 5))) return judge;

  return null;
}

/** Shallow 1-step neural policy for Rookie (Easy) difficulty — fast, fun, and beatable. */
function chooseShallow(s, p, net, cfg, legal) {
  const P = s.players[p];
  // Simple ordered plays with occasional Rookie mistakes
  const basic = legal.find((a) => a.type === 'playBasic');
  if (basic && P.bench.length < 3) return basic;
  const evo = legal.find((a) => a.type === 'evolve');
  if (evo) return evo;
  const search = legal.find((a) => a.type === 'playTrainer' && ['poke-ball', 'energy-search', 'hop'].includes(s.cards[a.uid]));
  if (search) return search;

  // Evaluate 1-step candidates with Rookie's early-checkpoint net + noise
  let best = legal.find((a) => a.type === 'endTurn') || legal[0];
  let bestVal = -1e9;
  const seen = new Set();
  for (const a of legal) {
    if (a.type === 'playTrainer' && ['professors-research', 'cynthia', 'judge', 'boss-orders', 'rare-candy'].includes(s.cards[a.uid]) && Math.random() < 0.5) continue;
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
