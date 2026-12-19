// Compact, zero-dependency Neural Value Network for Pokémon TCG.
// Architecture: 36-feature Pokémon TCG board encoder -> Residual Linear + 32-unit tanh MLP -> win-value in [-1, 1].
// Strictly information-set safe: never reads opponent's hidden hand, deck, or Prize cards.
import { CARDS, isCreature, isEnergy, isEvolution, isTrainer, stage2BasicName } from './cards.js';
import { canPayCost, computeModifiedDamage, energyTypes } from './engine.js';

export const NUM_FEATURES = 36;
export const HIDDEN_SIZE = 32;

const card = (s, uid) => CARDS[s.cards[uid]];
const top = (s, slot) => card(s, slot.uid);
const slotEn = (s, slot) => energyTypes(slot.energy.map((u) => s.cards[u]));

function hasCond(slot, cond) {
  if (cond === 'poisoned') return slot.poisoned;
  if (cond === 'burned') return slot.burned;
  return slot.special === cond;
}

/** Expected direct damage of a slot's best currently usable attack against defenderSlot. */
export function maxUsableDamage(s, owner, slot, defSlot) {
  if (!slot) return { canAtk: 0, dmg: 0, guaranteed: 0 };
  if (slot.special === 'asleep' || slot.special === 'paralyzed' || slot.noAttackTurn === s.turn) {
    return { canAtk: 0, dmg: 0, guaranteed: 0 };
  }
  const a = top(s, slot);
  const d = defSlot ? top(s, defSlot) : null;
  const prov = slotEn(s, slot);
  let canAtk = 0;
  let bestDmg = 0;
  let bestGuar = 0;

  for (const at of a.attacks) {
    if (!canPayCost(prov, at.cost)) continue;
    canAtk = 1;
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
    if (d && defSlot.shieldTurn !== s.turn) {
      const m = computeModifiedDamage(a, d, base, { wr: true }).damage;
      const mg = computeModifiedDamage(a, d, minD, { wr: true }).damage;
      if (m > bestDmg) bestDmg = m;
      if (mg > bestGuar) bestGuar = mg;
    } else if (!d) {
      if (base > bestDmg) bestDmg = base;
      if (minD > bestGuar) bestGuar = minD;
    }
  }
  return { canAtk, dmg: bestDmg, guaranteed: bestGuar };
}

function statusPenalty(slot) {
  if (!slot) return 0;
  let v = 0;
  if (slot.special === 'paralyzed') v += 1.0;
  else if (slot.special === 'asleep') v += 0.8;
  else if (slot.special === 'confused') v += 0.55;
  if (slot.poisoned) v += 0.3;
  if (slot.burned) v += 0.45;
  if (slot.noAttackTurn === slot.evolvedTurn) v += 0; // noop
  return Math.min(1.5, v);
}

/** Extract 36 normalized features from player p's legal viewpoint (zero hidden-info peeking). */
export function extractFeatures(s, p, out = new Float32Array(NUM_FEATURES)) {
  const P = s.players[p];
  const O = s.players[1 - p];
  const myAct = P.active;
  const oppAct = O.active;
  const myActCard = myAct ? top(s, myAct) : null;
  const oppActCard = oppAct ? top(s, oppAct) : null;

  const myPrizes = P.prizes.length;
  const oppPrizes = O.prizes.length;

  out[0] = (oppPrizes - myPrizes) / 6;
  out[1] = (6 - myPrizes) / 6;
  out[2] = (6 - oppPrizes) / 6;
  out[3] = myPrizes === 1 ? 1 : 0;
  out[4] = oppPrizes === 1 ? 1 : 0;
  out[5] = ((myAct ? 1 : 0) + P.bench.length) / 6;
  out[6] = ((oppAct ? 1 : 0) + O.bench.length) / 6;
  out[7] = P.bench.length === 0 ? 1 : 0;
  out[8] = O.bench.length === 0 ? 1 : 0;

  const myActRem = myAct ? Math.max(0, myActCard.hp - myAct.damage) : 0;
  const oppActRem = oppAct ? Math.max(0, oppActCard.hp - oppAct.damage) : 0;
  out[9] = myActRem / 180;
  out[10] = oppActRem / 180;
  out[11] = myAct ? myActCard.stage / 2 : 0;
  out[12] = oppAct ? oppActCard.stage / 2 : 0;

  const myActEn = myAct ? slotEn(s, myAct).length : 0;
  const oppActEn = oppAct ? slotEn(s, oppAct).length : 0;
  out[13] = Math.min(5, myActEn) / 4;
  out[14] = Math.min(5, oppActEn) / 4;

  const myAtk = maxUsableDamage(s, p, myAct, oppAct);
  const oppAtk = maxUsableDamage(s, 1 - p, oppAct, myAct);
  out[15] = myAtk.canAtk;
  out[16] = oppAtk.canAtk;
  out[17] = Math.min(200, myAtk.dmg) / 160;
  out[18] = Math.min(200, oppAtk.dmg) / 160;
  out[19] = oppAct && myAtk.dmg >= oppActRem && oppActRem > 0 ? 1 : 0;
  out[20] = myAct && oppAtk.dmg >= myActRem && myActRem > 0 ? 1 : 0;
  out[21] = myActCard && oppActCard && myActCard.weakness === oppActCard.type ? 1 : 0;
  out[22] = myActCard && oppActCard && oppActCard.weakness === myActCard.type ? 1 : 0;

  let myBenchHp = 0, myBenchEn = 0, myBenchBest = 0, myBenchStage = 0;
  for (let i = 0; i < P.bench.length; i++) {
    const sl = P.bench[i];
    const c = top(s, sl);
    myBenchHp += Math.max(0, c.hp - sl.damage);
    myBenchEn += slotEn(s, sl).length;
    myBenchStage += c.stage + (c.ability ? 0.5 : 0);
    const ba = maxUsableDamage(s, p, sl, oppAct);
    if (ba.dmg > myBenchBest) myBenchBest = ba.dmg;
  }
  let oppBenchHp = 0, oppBenchEn = 0, oppBenchBest = 0, oppBenchStage = 0;
  for (let i = 0; i < O.bench.length; i++) {
    const sl = O.bench[i];
    const c = top(s, sl);
    oppBenchHp += Math.max(0, c.hp - sl.damage);
    oppBenchEn += slotEn(s, sl).length;
    oppBenchStage += c.stage + (c.ability ? 0.5 : 0);
    const ba = maxUsableDamage(s, 1 - p, sl, myAct);
    if (ba.dmg > oppBenchBest) oppBenchBest = ba.dmg;
  }
  out[23] = Math.min(500, myBenchHp) / 400;
  out[24] = Math.min(500, oppBenchHp) / 400;
  out[25] = Math.min(8, myBenchEn) / 6;
  out[26] = Math.min(8, oppBenchEn) / 6;
  out[27] = Math.min(180, myBenchBest) / 150;
  out[28] = Math.min(180, oppBenchBest) / 150;
  out[29] = Math.min(8, myBenchStage) / 6;
  out[30] = Math.min(8, oppBenchStage) / 6;

  out[31] = statusPenalty(myAct);
  out[32] = statusPenalty(oppAct);
  out[33] = Math.max(-1, Math.min(1, (P.hand.length - O.hand.length) / 7));

  // My hand resource quality (strictly my own hand!)
  let res = 0;
  const inPlay = new Set();
  if (myActCard) inPlay.add(myActCard.name);
  for (const sl of P.bench) inPlay.add(top(s, sl).name);
  let hasCandy = false;
  for (const u of P.hand) {
    const c = card(s, u);
    if (c.id === 'rare-candy') hasCandy = true;
    else if (c.id === 'boss-orders') res += 0.9;
    else if (c.id === 'professors-research' || c.id === 'cynthia' || c.id === 'hop') res += 0.7;
    else if (c.id === 'poke-ball' || c.id === 'evolution-incense' || c.id === 'energy-search') res += 0.5;
    else if (isEnergy(c)) res += 0.35 * (c.provides?.length || 1);
    else if (isEvolution(c) && inPlay.has(c.evolvesFrom)) res += 1.0;
    else if (isCreature(c) && c.stage === 2 && hasCandy && inPlay.has(stage2BasicName(c))) res += 1.2;
  }
  out[34] = Math.min(1.5, res / 5);

  const myDeckDanger = P.deck.length <= 4 ? (5 - P.deck.length) / 5 : 0;
  const oppDeckDanger = O.deck.length <= 4 ? (5 - O.deck.length) / 5 : 0;
  out[35] = oppDeckDanger - myDeckDanger;

  return out;
}

// ───────────────────────────── Neural Value Network ─────────────────────────────
export function createNet(seed = 42) {
  let rng = seed | 0;
  const rand = () => {
    rng = (rng + 0x6d2b79f5) | 0;
    let t = Math.imul(rng ^ (rng >>> 15), rng | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randn = () => (rand() + rand() + rand() - 1.5) * 0.9;

  const wLin = new Float32Array(NUM_FEATURES);
  const w1 = new Float32Array(HIDDEN_SIZE * NUM_FEATURES);
  const b1 = new Float32Array(HIDDEN_SIZE);
  const w2 = new Float32Array(HIDDEN_SIZE);
  const b2 = new Float32Array(1);

  // Small Xavier init for hidden layers, gentle domain prior on prizeDiff for fast cold start
  const s1 = Math.sqrt(1 / NUM_FEATURES) * 0.4;
  for (let i = 0; i < w1.length; i++) w1[i] = randn() * s1;
  const s2 = Math.sqrt(1 / HIDDEN_SIZE) * 0.4;
  for (let i = 0; i < w2.length; i++) w2[i] = randn() * s2;
  wLin[0] = 0.8; // prizeDiff prior

  return { wLin, w1, b1, w2, b2 };
}

export function unpackNet(obj) {
  return {
    wLin: new Float32Array(obj.wLin),
    w1: new Float32Array(obj.w1),
    b1: new Float32Array(obj.b1),
    w2: new Float32Array(obj.w2),
    b2: new Float32Array(obj.b2),
  };
}

export function packNet(net, decimals = 4) {
  const m = 10 ** decimals;
  const r = (arr) => Array.from(arr, (x) => Math.round(x * m) / m);
  return { wLin: r(net.wLin), w1: r(net.w1), b1: r(net.b1), w2: r(net.w2), b2: r(net.b2) };
}

/** Fast inference: returns win value in [-1, 1] for player p. */
export function forwardNet(net, x) {
  const { wLin, w1, b1, w2, b2 } = net;
  let sum = b2[0];
  for (let i = 0; i < NUM_FEATURES; i++) sum += wLin[i] * x[i];
  for (let h = 0; h < HIDDEN_SIZE; h++) {
    let z = b1[h];
    const off = h * NUM_FEATURES;
    for (let i = 0; i < NUM_FEATURES; i++) z += w1[off + i] * x[i];
    sum += w2[h] * Math.tanh(z);
  }
  return Math.tanh(sum);
}

const featScratch = new Float32Array(NUM_FEATURES);

/** Evaluate game state s from player p's perspective in [-1, 1]. */
export function evaluateState(s, p, net) {
  if (s.phase === 'gameover') {
    if (s.winner === p) return 1.0;
    if (s.winner === 1 - p) return -1.0;
    return 0.0;
  }
  extractFeatures(s, p, featScratch);
  return forwardNet(net, featScratch);
}

/** Create Adam optimizer buffers for training the value net. */
export function createAdam(net) {
  const zeroLike = (a) => new Float32Array(a.length);
  const mk = () => ({
    wLin: zeroLike(net.wLin), w1: zeroLike(net.w1), b1: zeroLike(net.b1), w2: zeroLike(net.w2), b2: zeroLike(net.b2),
  });
  return { t: 0, m: mk(), v: mk(), g: mk() };
}

/** Accumulate MSE gradient d(0.5 * (y - target)^2)/dW for one feature sample x. */
export function accumGrad(net, opt, x, target, weight = 1.0) {
  const { wLin, w1, b1, w2, b2 } = net;
  const g = opt.g;
  const hAct = new Float32Array(HIDDEN_SIZE);

  let sum = b2[0];
  for (let i = 0; i < NUM_FEATURES; i++) sum += wLin[i] * x[i];
  for (let h = 0; h < HIDDEN_SIZE; h++) {
    let z = b1[h];
    const off = h * NUM_FEATURES;
    for (let i = 0; i < NUM_FEATURES; i++) z += w1[off + i] * x[i];
    const a = Math.tanh(z);
    hAct[h] = a;
    sum += w2[h] * a;
  }
  const y = Math.tanh(sum);
  const err = y - target;
  const dSum = weight * err * (1 - y * y);

  g.b2[0] += dSum;
  for (let i = 0; i < NUM_FEATURES; i++) g.wLin[i] += dSum * x[i];
  for (let h = 0; h < HIDDEN_SIZE; h++) {
    const a = hAct[h];
    g.w2[h] += dSum * a;
    const dZ = dSum * w2[h] * (1 - a * a);
    g.b1[h] += dZ;
    const off = h * NUM_FEATURES;
    for (let i = 0; i < NUM_FEATURES; i++) g.w1[off + i] += dZ * x[i];
  }
  return err * err;
}

/** Apply Adam step with L2 weight decay and zero out gradients. */
export function stepAdam(net, opt, batchSize, { lr = 0.003, wd = 1e-4 } = {}) {
  opt.t++;
  const b1 = 0.9, b2 = 0.999, eps = 1e-8;
  const invN = 1 / Math.max(1, batchSize);
  const bc1 = 1 - b1 ** opt.t;
  const bc2 = 1 - b2 ** opt.t;

  for (const key of ['wLin', 'w1', 'b1', 'w2', 'b2']) {
    const W = net[key];
    const G = opt.g[key];
    const M = opt.m[key];
    const V = opt.v[key];
    const decay = key.startsWith('b') ? 0 : wd;
    for (let i = 0; i < W.length; i++) {
      const grad = G[i] * invN + decay * W[i];
      G[i] = 0;
      M[i] = b1 * M[i] + (1 - b1) * grad;
      V[i] = b2 * V[i] + (1 - b2) * grad * grad;
      const mHat = M[i] / bc1;
      const vHat = V[i] / bc2;
      W[i] -= (lr * mHat) / (Math.sqrt(vHat) + eps);
    }
  }
}
