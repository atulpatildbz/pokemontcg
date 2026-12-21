// Hybrid Tactical + Neural Residual Value Evaluator for Pokémon TCG.
// Combines a causally sound, strictly monotonic Pokémon TCG tactical core (10 positive-clamped
// domain weights that can NEVER invert evolutions, energy, or KOs) with a trained
// 36-feature symmetric differential Neural Residual MLP (36 -> 36 -> 1) tuned directly for win-rate.
// 100% information-set safe: never reads opponent's hidden hand, deck, or Prize cards.
import { CARDS, isCreature, isEnergy, isEvolution, isTrainer, stage2BasicName } from './cards.js';
import { canPayCost, computeModifiedDamage, energyTypes } from './engine.js';

export const NUM_FEATURES = 36;
export const HIDDEN_SIZE = 36;
export const NUM_TAC_WEIGHTS = 10;

// Default well-calibrated tactical component weights (strictly positive, fine-tuned during training)
export const DEFAULT_TAC = [
  3.40, // 0: prize advantage (and forward prize progress!)
  1.35, // 1: endgame prize urgency (1-2 prizes left)
  0.48, // 2: active HP & survival
  0.88, // 3: active offense (damage, attack-ready, KO threat, 1-energy-away)
  0.42, // 4: evolution stage & abilities in play
  0.30, // 5: useful energy invested in play
  0.50, // 6: bench strength & zero-bench safety
  0.50, // 7: special conditions & shield/lock
  0.38, // 8: weakness / resistance matchup
  0.12, // 9: hand resources & deck safety (strictly < on-board play value!)
];

const card = (s, uid) => CARDS[s.cards[uid]];
const top = (s, slot) => card(s, slot.uid);
const slotEn = (s, slot) => energyTypes(slot.energy.map((u) => s.cards[u]));

function hasCond(slot, cond) {
  if (cond === 'poisoned') return slot.poisoned;
  if (cond === 'burned') return slot.burned;
  return slot.special === cond;
}

/** How much energy on `slot` is actually useful toward paying its attacks (or scales damage). */
function usefulEnergyCount(s, slot) {
  const c = top(s, slot);
  const prov = slotEn(s, slot);
  if (!prov.length) return 0;
  const scalesWithEnergy = c.attacks.some((a) => a.fx.some((f) => f.k === 'bonusPerSelfEnergy'));
  const maxCost = c.attacks.length ? Math.max(...c.attacks.map((a) => a.cost.length)) : 1;
  // Count how many provided energy contribute to typed needs or colorless needs up to maxCost
  let useful = 0;
  let maxTyped = 0;
  for (const at of c.attacks) {
    let matched = 0;
    const pool = {};
    for (const t of prov) pool[t] = (pool[t] || 0) + 1;
    let colorless = 0;
    for (const t of at.cost) {
      if (t === 'colorless') colorless++;
      else if (pool[t]) { pool[t]--; matched++; }
    }
    const left = Object.values(pool).reduce((a, b) => a + b, 0);
    matched += Math.min(colorless, left);
    if (matched > maxTyped) maxTyped = matched;
  }
  useful = maxTyped;
  if (scalesWithEnergy) useful = Math.min(6, prov.length);
  const excess = Math.max(0, prov.length - Math.max(useful, maxCost));
  return useful + excess * 0.15;
}

/** Expected direct damage of a slot's best attack (now, AND with +1 matching Energy). */
export function slotThreatProfile(s, owner, slot, defSlot, { ignoreTurnLock = false } = {}) {
  if (!slot) return { canAtk: 0, dmg: 0, guaranteed: 0, oneAwayDmg: 0 };
  const blocked = !ignoreTurnLock && (slot.special === 'asleep' || slot.special === 'paralyzed' || slot.noAttackTurn === s.turn);
  const a = top(s, slot);
  const d = defSlot ? top(s, defSlot) : null;
  const prov = slotEn(s, slot);
  const provPlus = prov.concat(a.type === 'colorless' ? 'colorless' : a.type);

  let canAtk = 0;
  let bestDmg = 0;
  let bestGuar = 0;
  let oneAwayDmg = 0;

  for (const at of a.attacks) {
    const canNow = !blocked && canPayCost(prov, at.cost);
    const canPlus = canPayCost(provPlus, at.cost);
    if (!canNow && !canPlus) continue;

    let base = at.damage || 0;
    let minD = base;
    for (const f of at.fx) {
      if (f.k === 'flipBonus') base += f.amount * 0.5;
      else if (f.k === 'flipBonusMulti') base += f.coins * f.per * 0.5;
      else if (f.k === 'thrash') base += f.bonus * 0.5;
      else if (f.k === 'multiFlip') { base = f.coins * f.per * 0.5; minD = 0; }
      else if (f.k === 'flipFail') { base *= 0.5; minD = 0; }
      else if (f.k === 'bonusPerSelfEnergy') { const x = f.per * prov.length; base += x; minD += x; }
      else if (f.k === 'bonusPerDefenderEnergy') { const x = f.per * (defSlot ? slotEn(s, defSlot).length : 0); base += x; minD += x; }
      else if (f.k === 'bonusPerOwnBench') { const x = f.per * s.players[owner].bench.length; base += x; minD += x; }
      else if (f.k === 'bonusIfStatus' && defSlot && hasCond(defSlot, f.cond)) { base += f.amount; minD += f.amount; }
    }

    const modNow = (d && defSlot.shieldTurn !== s.turn)
      ? computeModifiedDamage(a, d, base, { wr: true }).damage
      : (d ? 0 : base);
    const modGuar = (d && defSlot.shieldTurn !== s.turn)
      ? computeModifiedDamage(a, d, minD, { wr: true }).damage
      : (d ? 0 : minD);

    if (canNow) {
      canAtk = 1;
      if (modNow > bestDmg) bestDmg = modNow;
      if (modGuar > bestGuar) bestGuar = modGuar;
    }
    if (canPlus) {
      let plusBase = base;
      if (at.fx.some((f) => f.k === 'bonusPerSelfEnergy')) plusBase += 20;
      const modPlus = d ? computeModifiedDamage(a, d, plusBase, { wr: true }).damage : plusBase;
      if (modPlus > oneAwayDmg) oneAwayDmg = modPlus;
    }
  }
  return { canAtk, dmg: bestDmg, guaranteed: bestGuar, oneAwayDmg };
}

export function maxUsableDamage(s, owner, slot, defSlot) {
  return slotThreatProfile(s, owner, slot, defSlot);
}

function statusScore(slot, turn) {
  if (!slot) return 0;
  let v = 0;
  if (slot.special === 'paralyzed') v -= 0.95;
  else if (slot.special === 'asleep') v -= 0.75;
  else if (slot.special === 'confused') v -= 0.45;
  if (slot.poisoned) v -= 0.30;
  if (slot.burned) v -= 0.45;
  if (slot.shieldTurn >= turn) v += 0.55;
  if (slot.noAttackTurn === turn || slot.noAttackTurn === turn + 2) v -= 0.45;
  return v;
}

/**
 * Compute both the 10 monotonic tactical component scores AND the 36 symmetric
 * differential features for the neural residual MLP in a single fast pass.
 */
export function extractEvalBundle(s, p, featOut = new Float32Array(NUM_FEATURES), tacOut = new Float32Array(NUM_TAC_WEIGHTS)) {
  const P = s.players[p];
  const O = s.players[1 - p];
  const myAct = P.active;
  const oppAct = O.active;
  const myActCard = myAct ? top(s, myAct) : null;
  const oppActCard = oppAct ? top(s, oppAct) : null;

  const myPrizes = P.prizes.length;
  const oppPrizes = O.prizes.length;
  const prizeDiff = oppPrizes - myPrizes; // positive = I am ahead!

  const myActRem = myAct ? Math.max(0, myActCard.hp - myAct.damage) : 0;
  const oppActRem = oppAct ? Math.max(0, oppActCard.hp - oppAct.damage) : 0;
  const myActHpPct = myAct ? myActRem / myActCard.hp : 0;
  const oppActHpPct = oppAct ? oppActRem / oppActCard.hp : 0;

  const myAtk = slotThreatProfile(s, p, myAct, oppAct);
  const oppAtk = slotThreatProfile(s, 1 - p, oppAct, myAct);

  const myCanKO = oppAct && myAtk.dmg >= oppActRem && oppActRem > 0 ? 1 : 0;
  const oppCanKO = myAct && oppAtk.dmg >= myActRem && myActRem > 0 ? 1 : 0;
  const myGuarKO = oppAct && myAtk.guaranteed >= oppActRem && oppActRem > 0 ? 1 : 0;
  const oppOneAwayKO = myAct && oppAtk.oneAwayDmg >= myActRem && myActRem > 0 ? 1 : 0;
  const myOneAwayKO = oppAct && myAtk.oneAwayDmg >= oppActRem && oppActRem > 0 ? 1 : 0;

  const myWeak = myActCard && oppActCard && myActCard.weakness === oppActCard.type ? 1 : 0;
  const oppWeak = myActCard && oppActCard && oppActCard.weakness === myActCard.type ? 1 : 0;
  const myResist = myActCard && oppActCard && myActCard.resistance === oppActCard.type ? 1 : 0;
  const oppResist = myActCard && oppActCard && oppActCard.resistance === myActCard.type ? 1 : 0;

  const myActUsefulEn = myAct ? usefulEnergyCount(s, myAct) : 0;
  const oppActUsefulEn = oppAct ? usefulEnergyCount(s, oppAct) : 0;
  const myActStage = myAct ? myActCard.stage + (myActCard.ability ? 0.55 : 0) + (myActCard.passive ? 0.35 : 0) : 0;
  const oppActStage = oppAct ? oppActCard.stage + (oppActCard.ability ? 0.55 : 0) + (oppActCard.passive ? 0.35 : 0) : 0;

  let myBenchHp = 0, myBenchEn = 0, myBenchStage = 0, myBenchReady = 0, myBenchOneAway = 0;
  for (let i = 0; i < P.bench.length; i++) {
    const sl = P.bench[i];
    const c = top(s, sl);
    myBenchHp += Math.max(0, c.hp - sl.damage);
    myBenchEn += usefulEnergyCount(s, sl);
    myBenchStage += c.stage + (c.ability ? 0.65 : 0) + (c.passive ? 0.25 : 0);
    const ba = slotThreatProfile(s, p, sl, oppAct, { ignoreTurnLock: true });
    if (ba.dmg > myBenchReady) myBenchReady = ba.dmg;
    if (ba.oneAwayDmg > myBenchOneAway) myBenchOneAway = ba.oneAwayDmg;
  }

  let oppBenchHp = 0, oppBenchEn = 0, oppBenchStage = 0, oppBenchReady = 0, oppBenchOneAway = 0;
  for (let i = 0; i < O.bench.length; i++) {
    const sl = O.bench[i];
    const c = top(s, sl);
    oppBenchHp += Math.max(0, c.hp - sl.damage);
    oppBenchEn += usefulEnergyCount(s, sl);
    oppBenchStage += c.stage + (c.ability ? 0.65 : 0) + (c.passive ? 0.25 : 0);
    const ba = slotThreatProfile(s, 1 - p, sl, myAct, { ignoreTurnLock: true });
    if (ba.dmg > oppBenchReady) oppBenchReady = ba.dmg;
    if (ba.oneAwayDmg > oppBenchOneAway) oppBenchOneAway = ba.oneAwayDmg;
  }

  const myStatus = statusScore(myAct, s.turn);
  const oppStatus = statusScore(oppAct, s.turn);

  // Hand utility (strictly capped small so playing Evolutions / Energy / Basics is ALWAYS strictly better!)
  let myHandUtil = 0;
  for (const u of P.hand) {
    const c = card(s, u);
    if (c.id === 'boss-orders') myHandUtil += 0.45;
    else if (c.id === 'rare-candy') myHandUtil += 0.35;
    else if (isTrainer(c)) myHandUtil += 0.20;
    else if (isEnergy(c)) myHandUtil += 0.12;
    else if (isEvolution(c)) myHandUtil += 0.12;
    else myHandUtil += 0.05;
  }
  const oppHandUtil = O.hand.length * 0.16;

  const myDeckDanger = P.deck.length <= 4 ? (5 - P.deck.length) * 0.35 : 0;
  const oppDeckDanger = O.deck.length <= 4 ? (5 - O.deck.length) * 0.35 : 0;

  const myTTK = oppActRem > 0 && myAtk.dmg > 0 ? 1 / Math.ceil(oppActRem / myAtk.dmg) : 0;
  const oppTTK = myActRem > 0 && oppAtk.dmg > 0 ? 1 / Math.ceil(myActRem / oppAtk.dmg) : 0;

  // ── 10 Causally Monotonic Tactical Components ──
  // Include forward prize progress (+0.28 per Prize taken) so taking a KO and trading Prizes
  // is ALWAYS strictly preferred over stalling forever!
  tacOut[0] = prizeDiff + (6 - myPrizes) * 0.28;
  tacOut[1] = (myPrizes === 1 ? 1.0 : myPrizes === 2 ? 0.35 : 0) - (oppPrizes === 1 ? 1.0 : oppPrizes === 2 ? 0.35 : 0);
  tacOut[2] = ((myActRem - oppActRem) / 100) + (myActHpPct - oppActHpPct) * 0.45;
  tacOut[3] = ((myAtk.canAtk - oppAtk.canAtk) * 0.35)
    + ((myAtk.dmg - oppAtk.dmg) / 110)
    + ((myCanKO - oppCanKO) * 0.70)
    + ((myGuarKO ? 0.25 : 0))
    + ((myOneAwayKO - oppOneAwayKO) * 0.25)
    + ((myTTK - oppTTK) * 0.45);
  tacOut[4] = (myActStage + myBenchStage) - (oppActStage + oppBenchStage);
  tacOut[5] = (myActUsefulEn + myBenchEn * 0.85) - (oppActUsefulEn + oppBenchEn * 0.85);
  tacOut[6] = ((P.bench.length === 0 ? -1.1 : Math.min(4, P.bench.length) * 0.22)
    - (O.bench.length === 0 ? -1.1 : Math.min(4, O.bench.length) * 0.22))
    + ((myBenchHp - oppBenchHp) / 280)
    + ((myBenchReady - oppBenchReady) / 150) * 0.45
    + ((myBenchOneAway - oppBenchOneAway) / 180) * 0.25;
  tacOut[7] = myStatus - oppStatus;
  tacOut[8] = (oppWeak - myWeak) + (myResist - oppResist) * 0.4;
  tacOut[9] = Math.max(-1.5, Math.min(1.5, (myHandUtil - oppHandUtil) * 0.4)) + (oppDeckDanger - myDeckDanger);

  // ── 36 Clean Symmetric Differential Features for Nonlinear Residual MLP ──
  featOut[0] = prizeDiff / 6;
  featOut[1] = (6 - myPrizes) / 6;
  featOut[2] = (6 - oppPrizes) / 6;
  featOut[3] = myPrizes === 1 ? 1 : 0;
  featOut[4] = oppPrizes === 1 ? 1 : 0;
  featOut[5] = (P.bench.length - O.bench.length) / 5;
  featOut[6] = P.bench.length === 0 ? 1 : 0;
  featOut[7] = O.bench.length === 0 ? 1 : 0;
  featOut[8] = (myActRem - oppActRem) / 180;
  featOut[9] = myActHpPct - oppActHpPct;
  featOut[10] = (myActStage - oppActStage) / 2.5;
  featOut[11] = (myActUsefulEn - oppActUsefulEn) / 4;
  featOut[12] = myAtk.canAtk - oppAtk.canAtk;
  featOut[13] = (myAtk.dmg - oppAtk.dmg) / 160;
  featOut[14] = myCanKO - oppCanKO;
  featOut[15] = myCanKO;
  featOut[16] = oppCanKO;
  featOut[17] = myOneAwayKO - oppOneAwayKO;
  featOut[18] = oppOneAwayKO;
  featOut[19] = myTTK - oppTTK;
  featOut[20] = oppWeak - myWeak;
  featOut[21] = myResist - oppResist;
  featOut[22] = (myBenchHp - oppBenchHp) / 400;
  featOut[23] = (myBenchEn - oppBenchEn) / 6;
  featOut[24] = (myBenchStage - oppBenchStage) / 5;
  featOut[25] = (myBenchReady - oppBenchReady) / 150;
  featOut[26] = (myBenchOneAway - oppBenchOneAway) / 150;
  featOut[27] = myStatus - oppStatus;
  featOut[28] = myActCard ? (myActCard.retreat - (oppActCard?.retreat || 0)) / 3 : 0;
  featOut[29] = Math.max(-1, Math.min(1, (myHandUtil - oppHandUtil) / 3));
  featOut[30] = (oppDeckDanger - myDeckDanger);
  featOut[31] = (s.current === p ? 1 : -1) * 0.5;
  featOut[32] = (prizeDiff / 6) * ((6 - Math.min(myPrizes, oppPrizes)) / 6);
  featOut[33] = myPrizes === 1 && myCanKO ? 1 : 0;
  featOut[34] = oppPrizes === 1 && (oppCanKO || oppOneAwayKO) ? 1 : 0;
  featOut[35] = P.bench.length === 0 && (oppCanKO || oppOneAwayKO) ? 1 : 0;

  return { feat: featOut, tac: tacOut };
}

export function extractFeatures(s, p, out = new Float32Array(NUM_FEATURES)) {
  extractEvalBundle(s, p, out);
  return out;
}

// ───────────────────────────── Hybrid Tactical + Neural Residual Model ─────────────────────────────
export function createNet(seed = 42) {
  let rng = seed | 0;
  const rand = () => {
    rng = (rng + 0x6d2b79f5) | 0;
    let t = Math.imul(rng ^ (rng >>> 15), rng | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randn = () => (rand() + rand() + rand() - 1.5) * 0.8;

  const tac = new Float32Array(DEFAULT_TAC);
  const w1 = new Float32Array(HIDDEN_SIZE * NUM_FEATURES);
  const b1 = new Float32Array(HIDDEN_SIZE);
  const w2 = new Float32Array(HIDDEN_SIZE);
  const b2 = new Float32Array(1);
  const resScale = new Float32Array([1.2]);

  // Small zero-centered init on MLP residual so cold-start starts from clean domain-monotonic play!
  const s1 = Math.sqrt(1 / NUM_FEATURES) * 0.25;
  for (let i = 0; i < w1.length; i++) w1[i] = randn() * s1;
  const s2 = Math.sqrt(1 / HIDDEN_SIZE) * 0.08;
  for (let i = 0; i < w2.length; i++) w2[i] = randn() * s2;

  return { tac, w1, b1, w2, b2, resScale };
}

export function unpackNet(obj) {
  return {
    tac: new Float32Array(obj.tac || DEFAULT_TAC),
    w1: new Float32Array(obj.w1),
    b1: new Float32Array(obj.b1),
    w2: new Float32Array(obj.w2),
    b2: new Float32Array(obj.b2),
    resScale: new Float32Array(obj.resScale || [1.2]),
  };
}

export function packNet(net, decimals = 4) {
  const m = 10 ** decimals;
  const r = (arr) => Array.from(arr, (x) => Math.round(x * m) / m);
  return { tac: r(net.tac), w1: r(net.w1), b1: r(net.b1), w2: r(net.w2), b2: r(net.b2), resScale: r(net.resScale) };
}

export function cloneNet(net) {
  return {
    tac: new Float32Array(net.tac),
    w1: new Float32Array(net.w1),
    b1: new Float32Array(net.b1),
    w2: new Float32Array(net.w2),
    b2: new Float32Array(net.b2),
    resScale: new Float32Array(net.resScale),
  };
}

/** Clamp tactical weights strictly positive so domain monotonicity can NEVER invert! */
export function clampNet(net) {
  const mins = [2.2, 0.5, 0.2, 0.4, 0.22, 0.16, 0.22, 0.2, 0.15, 0.04];
  const maxs = [5.5, 2.8, 1.3, 2.2, 1.2,  0.9,  1.4,  1.3, 1.1,  0.20];
  for (let i = 0; i < NUM_TAC_WEIGHTS; i++) {
    net.tac[i] = Math.max(mins[i], Math.min(maxs[i], net.tac[i]));
  }
  net.resScale[0] = Math.max(0.0, Math.min(1.8, net.resScale[0]));
}

export function forwardResidual(net, x) {
  const { w1, b1, w2, b2 } = net;
  let sum = b2[0];
  for (let h = 0; h < HIDDEN_SIZE; h++) {
    let z = b1[h];
    const off = h * NUM_FEATURES;
    for (let i = 0; i < NUM_FEATURES; i++) z += w1[off + i] * x[i];
    sum += w2[h] * Math.tanh(z);
  }
  return Math.tanh(sum);
}

/** Normalized win-value in [-1, 1] for compatibility & TD learning. */
export function forwardNet(net, x, tac = null) {
  let raw = net.resScale[0] * forwardResidual(net, x);
  if (tac) {
    for (let i = 0; i < NUM_TAC_WEIGHTS; i++) raw += net.tac[i] * tac[i];
  }
  return Math.tanh(raw * 0.22);
}

const featScratch = new Float32Array(NUM_FEATURES);
const tacScratch = new Float32Array(NUM_TAC_WEIGHTS);

/**
 * Evaluate game state s from player p's perspective.
 * Returns a smooth unbounded tactical+neural score (wins = +50, losses = -50) so
 * evaluation NEVER saturates near tanh(±1) even when far ahead or behind!
 */
export function evaluateState(s, p, net) {
  if (s.phase === 'gameover') {
    if (s.winner === p) return 50.0;
    if (s.winner === 1 - p) return -50.0;
    return 0.0;
  }
  extractEvalBundle(s, p, featScratch, tacScratch);
  let score = net.resScale[0] * forwardResidual(net, featScratch);
  for (let i = 0; i < NUM_TAC_WEIGHTS; i++) score += net.tac[i] * tacScratch[i];
  return score;
}

/** Returns bounded win probability estimate in [-1, 1] for UI/testing. */
export function evaluateWinValue(s, p, net) {
  if (s.phase === 'gameover') return s.winner === p ? 1.0 : s.winner === 1 - p ? -1.0 : 0.0;
  return Math.tanh(evaluateState(s, p, net) * 0.22);
}

export function createAdam(net) {
  const z = (a) => new Float32Array(a.length);
  const mk = () => ({ tac: z(net.tac), w1: z(net.w1), b1: z(net.b1), w2: z(net.w2), b2: z(net.b2), resScale: z(net.resScale) });
  return { t: 0, m: mk(), v: mk(), g: mk() };
}

/** Accumulate gradient on win-probability tanh(0.22 * score) toward target z in [-1, 1]. */
export function accumGrad(net, opt, x, tac, target, weight = 1.0) {
  const { w1, b1, w2, b2, resScale } = net;
  const g = opt.g;
  const hAct = new Float32Array(HIDDEN_SIZE);

  let mlpSum = b2[0];
  for (let h = 0; h < HIDDEN_SIZE; h++) {
    let z = b1[h];
    const off = h * NUM_FEATURES;
    for (let i = 0; i < NUM_FEATURES; i++) z += w1[off + i] * x[i];
    const a = Math.tanh(z);
    hAct[h] = a;
    mlpSum += w2[h] * a;
  }
  const res = Math.tanh(mlpSum);
  let score = resScale[0] * res;
  for (let i = 0; i < NUM_TAC_WEIGHTS; i++) score += net.tac[i] * tac[i];

  const y = Math.tanh(score * 0.22);
  const err = y - target;
  const dScore = weight * err * (1 - y * y) * 0.22;

  for (let i = 0; i < NUM_TAC_WEIGHTS; i++) g.tac[i] += dScore * tac[i];
  g.resScale[0] += dScore * res;
  const dMlpSum = dScore * resScale[0] * (1 - res * res);
  g.b2[0] += dMlpSum;
  for (let h = 0; h < HIDDEN_SIZE; h++) {
    const a = hAct[h];
    g.w2[h] += dMlpSum * a;
    const dZ = dMlpSum * w2[h] * (1 - a * a);
    g.b1[h] += dZ;
    const off = h * NUM_FEATURES;
    for (let i = 0; i < NUM_FEATURES; i++) g.w1[off + i] += dZ * x[i];
  }
  return err * err;
}

export function stepAdam(net, opt, batchSize, { lr = 0.002, wd = 2e-4 } = {}) {
  opt.t++;
  const b1 = 0.9, b2 = 0.999, eps = 1e-8;
  const invN = 1 / Math.max(1, batchSize);
  const bc1 = 1 - b1 ** opt.t;
  const bc2 = 1 - b2 ** opt.t;

  for (const key of ['tac', 'w1', 'b1', 'w2', 'b2', 'resScale']) {
    const W = net[key];
    const G = opt.g[key];
    const M = opt.m[key];
    const V = opt.v[key];
    const decay = (key === 'w1' || key === 'w2') ? wd : 0;
    const keyLr = (key === 'tac' || key === 'resScale') ? lr * 0.35 : lr;
    for (let i = 0; i < W.length; i++) {
      const grad = G[i] * invN + decay * W[i];
      G[i] = 0;
      M[i] = b1 * M[i] + (1 - b1) * grad;
      V[i] = b2 * V[i] + (1 - b2) * grad * grad;
      W[i] -= (keyLr * (M[i] / bc1)) / (Math.sqrt(V[i] / bc2) + eps);
    }
  }
  clampNet(net);
}
