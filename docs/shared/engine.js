// Pokémon TCG rules engine. Pure state machine: the server owns the state,
// clients send actions and receive per-player views (hidden info stripped).
import { CARDS, isBasicCreature, isCreature, isEnergy, isEvolution, isTrainer, stage2BasicName } from './cards.js';

export const MAX_BENCH = 5;
export const PRIZE_COUNT = 6;
export const HAND_SIZE = 7;
export const CONDITION_NAMES = { asleep: 'Asleep', confused: 'Confused', paralyzed: 'Paralyzed', poisoned: 'Poisoned', burned: 'Burned' };

// ───────────────────────────── helpers ─────────────────────────────
function rand(s) {
  s.rng = (s.rng + 0x6d2b79f5) | 0;
  let t = s.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function shuffle(s, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand(s) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function log(s, text, kind = 'info', data = {}) {
  if (s.silent) return;
  s.logSeq++;
  s.log.push({ id: s.logSeq, text, kind, ...data });
  if (s.log.length > 250) s.log.shift();
}

function flip(s, player, reason) {
  const heads = rand(s) < 0.5;
  log(s, `${reason} — ${heads ? 'Heads!' : 'Tails.'}`, 'coin', { heads, player });
  return heads;
}

const card = (s, uid) => CARDS[s.cards[uid]];
const top = (s, slot) => card(s, slot.uid);
const pname = (s, p) => s.players[p].name;
const freshFlags = () => ({ energy: false, supporter: false, retreated: false });

function newSlot(s, uid) {
  return {
    uid, stack: [], energy: [], damage: 0,
    special: null, poisoned: false, burned: false,
    playedTurn: s.turn, evolvedTurn: -1, abilityTurn: -1,
    shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
  };
}

function clearConditions(slot) {
  slot.special = null;
  slot.poisoned = false;
  slot.burned = false;
}

function moveToBench(slot) {
  clearConditions(slot);
  slot.shieldTurn = -1;
  slot.noAttackTurn = -1;
}

export function parseRef(ref) {
  if (ref === 'active') return { zone: 'active' };
  const m = /^bench:(\d)$/.exec(ref || '');
  return m ? { zone: 'bench', index: +m[1] } : null;
}

function getSlot(s, owner, ref) {
  const r = parseRef(ref);
  if (!r) return null;
  const P = s.players[owner];
  return r.zone === 'active' ? P.active : P.bench[r.index] || null;
}

function slotsOf(s, owner) {
  const P = s.players[owner];
  const out = [];
  if (P.active) out.push({ ref: 'active', slot: P.active });
  P.bench.forEach((slot, i) => out.push({ ref: `bench:${i}`, slot }));
  return out;
}

const slotKey = (owner, ref) => `${owner}:${ref}`;
function fromSlotKey(key) {
  const i = key.indexOf(':');
  return { owner: +key.slice(0, i), ref: key.slice(i + 1) };
}

function draw(s, p, n) {
  const P = s.players[p];
  const got = P.deck.splice(0, n);
  P.hand.push(...got);
  return got.length;
}

export function energyTypes(ids) {
  return ids.flatMap((id) => CARDS[id]?.provides || []);
}

export function energyValue(ids) {
  return energyTypes(ids).length;
}

/** Can the given energy types pay this attack cost? */
export function canPayCost(provided, cost) {
  const pool = {};
  for (const t of provided) pool[t] = (pool[t] || 0) + 1;
  let colorless = 0;
  for (const t of cost) {
    if (t === 'colorless') { colorless++; continue; }
    if (!pool[t]) return false;
    pool[t]--;
  }
  const left = Object.values(pool).reduce((a, b) => a + b, 0);
  return left >= colorless;
}

const slotEnergyTypes = (s, slot) => energyTypes(slot.energy.map((u) => s.cards[u]));

/** Compute modified damage after Weakness, Resistance, and defender Passive. */
export function computeModifiedDamage(attackerCard, defenderCard, rawDamage, { wr = true } = {}) {
  if (!rawDamage || rawDamage <= 0) return { damage: 0, notes: [] };
  let dmg = rawDamage;
  const notes = [];
  if (wr && defenderCard?.weakness && defenderCard.weakness === attackerCard.type) {
    dmg *= 2;
    notes.push('Weakness ×2');
  }
  if (wr && defenderCard?.resistance && defenderCard.resistance === attackerCard.type) {
    dmg -= 30;
    notes.push('Resistance −30');
  }
  if (defenderCard?.passive?.k === 'reduce') {
    dmg -= defenderCard.passive.amount;
    notes.push(`${defenderCard.passive.name} −${defenderCard.passive.amount}`);
  }
  return { damage: Math.max(0, dmg), notes };
}

function heal(s, slot, amount) {
  const healed = Math.min(slot.damage, amount);
  slot.damage -= healed;
  return healed;
}

function addPrompt(s, player, o) {
  s.prompts.push({ id: ++s.promptSeq, player, min: 1, max: 1, ctx: {}, ...o });
}

function endGame(s, winner, reason) {
  s.phase = 'gameover';
  s.winner = winner;
  s.winReason = reason;
  s.prompts = [];
  s.stage = null;
  log(s, reason, 'win', { winner });
}

/** Find all valid Rare Candy (stage2 uid in hand, basic slot ref) pairs for player p. */
export function rareCandyPairs(s, p) {
  if (s.turn <= 2) return [];
  const P = s.players[p];
  const pairs = [];
  const slots = slotsOf(s, p);
  for (const uid of P.hand) {
    const c = card(s, uid);
    if (!isCreature(c) || c.stage !== 2) continue;
    const basicName = stage2BasicName(c);
    if (!basicName) continue;
    for (const { ref, slot } of slots) {
      const from = top(s, slot);
      if (from.stage === 0 && from.name === basicName && slot.playedTurn !== s.turn && slot.evolvedTurn !== s.turn) {
        pairs.push({ uid, cardId: c.id, ref, slot });
      }
    }
  }
  return pairs;
}

function cloneSlot(sl) {
  if (!sl) return null;
  return {
    uid: sl.uid,
    stack: sl.stack.length ? sl.stack.slice() : [],
    energy: sl.energy.length ? sl.energy.slice() : [],
    damage: sl.damage,
    special: sl.special,
    poisoned: sl.poisoned,
    burned: sl.burned,
    playedTurn: sl.playedTurn,
    evolvedTurn: sl.evolvedTurn,
    abilityTurn: sl.abilityTurn,
    shieldTurn: sl.shieldTurn,
    noAttackTurn: sl.noAttackTurn,
    paraTurn: sl.paraTurn,
  };
}

/** Fast structural clone of game state (shares immutable card uid map). */
export function fastCloneState(s, { silent = s.silent } = {}) {
  return {
    v: s.v, rng: s.rng, phase: s.phase, turn: s.turn, current: s.current,
    firstPlayer: s.firstPlayer, stage: s.stage, silent: !!silent,
    flags: { energy: s.flags.energy, supporter: s.flags.supporter, retreated: s.flags.retreated },
    prompts: s.prompts.length ? s.prompts.map((pr) => ({
      id: pr.id, player: pr.player, title: pr.title, kind: pr.kind, handler: pr.handler,
      min: pr.min, max: pr.max, options: pr.options, ctx: pr.ctx,
    })) : [],
    promptSeq: s.promptSeq,
    cards: s.cards, // uid -> cardId map is immutable during play
    uidSeq: s.uidSeq,
    log: silent ? [] : s.log.slice(),
    logSeq: s.logSeq,
    winner: s.winner,
    winReason: s.winReason,
    players: [
      {
        name: s.players[0].name,
        deck: s.players[0].deck.slice(),
        hand: s.players[0].hand.slice(),
        discard: s.players[0].discard.slice(),
        prizes: s.players[0].prizes.slice(),
        active: cloneSlot(s.players[0].active),
        bench: s.players[0].bench.map(cloneSlot),
        setupDone: s.players[0].setupDone,
        mulligans: s.players[0].mulligans,
      },
      {
        name: s.players[1].name,
        deck: s.players[1].deck.slice(),
        hand: s.players[1].hand.slice(),
        discard: s.players[1].discard.slice(),
        prizes: s.players[1].prizes.slice(),
        active: cloneSlot(s.players[1].active),
        bench: s.players[1].bench.map(cloneSlot),
        setupDone: s.players[1].setupDone,
        mulligans: s.players[1].mulligans,
      },
    ],
  };
}

// ───────────────────────────── game creation ─────────────────────────────
export function createGame({ seed = Date.now(), players, silent = false }) {
  const s = {
    v: 2, rng: seed | 0, phase: 'setup', turn: 0, current: 0, firstPlayer: 0, stage: null, silent: !!silent,
    flags: freshFlags(), prompts: [], promptSeq: 0, cards: {}, uidSeq: 0, log: [], logSeq: 0,
    winner: null, winReason: null, players: [],
  };
  for (const pl of players) {
    const P = { name: pl.name, deck: [], hand: [], discard: [], prizes: [], active: null, bench: [], setupDone: false, mulligans: 0 };
    for (const id of pl.deck) {
      const uid = `u${++s.uidSeq}`;
      s.cards[uid] = id;
      P.deck.push(uid);
    }
    shuffle(s, P.deck);
    s.players.push(P);
  }
  s.firstPlayer = rand(s) < 0.5 ? 0 : 1;
  log(s, `Coin flip: ${pname(s, s.firstPlayer)} goes first!`, 'coin', { heads: true, player: s.firstPlayer });

  for (const p of [0, 1]) {
    const P = s.players[p];
    for (let tries = 0; tries < 100; tries++) {
      draw(s, p, HAND_SIZE);
      if (P.hand.some((u) => isBasicCreature(card(s, u)))) break;
      P.mulligans++;
      log(s, `${P.name} has no Basic Pokémon — mulligan! (reveals hand and reshuffles)`, 'info', { player: p });
      P.deck.push(...P.hand.splice(0));
      shuffle(s, P.deck);
    }
  }
  for (const p of [0, 1]) {
    const extra = s.players[1 - p].mulligans;
    if (extra) {
      const n = draw(s, p, extra);
      log(s, `${pname(s, p)} draws ${n} extra card${n === 1 ? '' : 's'} for the opponent's mulligan.`, 'info', { player: p });
    }
  }
  for (const p of [0, 1]) {
    const P = s.players[p];
    P.prizes = P.deck.splice(0, PRIZE_COUNT);
  }
  log(s, 'Choose your Active Pokémon and up to 5 Benched Pokémon.', 'turn');
  return s;
}

// ───────────────────────────── turn flow ─────────────────────────────
function startTurn(s, p) {
  s.turn++;
  s.current = p;
  s.flags = freshFlags();
  log(s, `Turn ${s.turn} — ${pname(s, p)}'s turn`, 'turn', { player: p });
  const P = s.players[p];
  if (!P.deck.length) {
    endGame(s, 1 - p, `${P.name} can't draw a card at the start of their turn. ${pname(s, 1 - p)} wins!`);
    return;
  }
  draw(s, p, 1);
  log(s, `${P.name} drew a card.`, 'info', { player: p });
}

function checkup(s) {
  for (const p of [s.current, 1 - s.current]) {
    const sl = s.players[p].active;
    if (!sl) continue;
    const nm = top(s, sl).name;
    if (sl.poisoned) {
      sl.damage += 10;
      log(s, `${nm} takes 10 damage from Poison.`, 'damage', { player: p, amount: 10 });
    }
    if (sl.burned) {
      sl.damage += 20;
      log(s, `${nm} takes 20 damage from its Burn.`, 'damage', { player: p, amount: 20 });
      if (flip(s, p, `${nm}'s Burn check`)) {
        sl.burned = false;
        log(s, `${nm} is no longer Burned.`, 'info', { player: p });
      }
    }
    if (sl.special === 'asleep') {
      if (flip(s, p, `${nm} tries to wake up`)) {
        sl.special = null;
        log(s, `${nm} woke up!`, 'info', { player: p });
      } else log(s, `${nm} is still Asleep.`, 'info', { player: p });
    }
    if (sl.special === 'paralyzed' && p === s.current && sl.paraTurn < s.turn) {
      sl.special = null;
      log(s, `${nm} is no longer Paralyzed.`, 'info', { player: p });
    }
  }
}

function checkKOs(s) {
  if (s.phase !== 'playing') return;
  const prizesFor = [0, 0];
  for (const p of [0, 1]) {
    const P = s.players[p];
    const ko = (sl) => {
      const c = top(s, sl);
      if (sl.damage < c.hp) return false;
      log(s, `${P.name}'s ${c.name} was Knocked Out!`, 'ko', { player: p });
      P.discard.push(sl.uid, ...sl.stack, ...sl.energy);
      prizesFor[1 - p]++;
      return true;
    };
    if (P.active && ko(P.active)) P.active = null;
    P.bench = P.bench.filter((sl) => !ko(sl));
  }
  for (const p of [0, 1]) {
    if (!prizesFor[p]) continue;
    const P = s.players[p];
    const got = P.prizes.splice(0, prizesFor[p]);
    P.hand.push(...got);
    log(s, `${P.name} took ${got.length} Prize card${got.length === 1 ? '' : 's'} (${P.prizes.length} left).`, 'prize', { player: p });
  }
  const out = [0, 1].map((p) => !s.players[p].active && s.players[p].bench.length === 0);
  const prizeWin = [0, 1].map((p) => prizesFor[p] > 0 && s.players[p].prizes.length === 0);
  const wins = [0, 1].map((p) => prizeWin[p] || out[1 - p]);
  if (wins[0] && wins[1]) return endGame(s, null, 'Both Trainers reached a win condition at the same time — it\'s a draw!');
  if (wins[0] || wins[1]) {
    const w = wins[0] ? 0 : 1;
    return endGame(s, w, prizeWin[w]
      ? `${pname(s, w)} took their last Prize card and wins!`
      : `${pname(s, 1 - w)} has no Pokémon left in play. ${pname(s, w)} wins!`);
  }
  for (const p of [0, 1]) {
    const P = s.players[p];
    if (!P.active && P.bench.length && !s.prompts.some((x) => x.player === p && x.handler === 'promote')) {
      addPrompt(s, p, {
        title: 'Choose a new Active Pokémon', kind: 'slots', handler: 'promote',
        options: P.bench.map((_, i) => ({ key: slotKey(p, `bench:${i}`) })),
      });
    }
  }
}

function advance(s) {
  for (let guard = 0; guard < 20; guard++) {
    if (s.phase !== 'playing' || s.prompts.length) return;
    if (s.stage === 'afterAttack') { checkKOs(s); s.stage = 'checkup'; continue; }
    if (s.stage === 'checkup') { checkup(s); checkKOs(s); s.stage = 'nextTurn'; continue; }
    if (s.stage === 'nextTurn') { s.stage = null; startTurn(s, 1 - s.current); continue; }
    return;
  }
}

// ───────────────────────────── damage & effects ─────────────────────────────
function applyAttackDamage(s, attackerSlot, defOwner, defSlot, amount, { wr }) {
  const a = top(s, attackerSlot);
  const d = top(s, defSlot);
  if (defSlot.shieldTurn === s.turn) {
    log(s, `${d.name} is protected — all damage was prevented!`, 'info', { player: defOwner });
    return 0;
  }
  const { damage: dmg, notes } = computeModifiedDamage(a, d, amount, { wr });
  defSlot.damage += dmg;
  log(s, `${d.name} took ${dmg} damage${notes.length ? ` (${notes.join(', ')})` : ''}.`, 'damage', { player: defOwner, amount: dmg, superEffective: notes.some((n) => n.startsWith('Weakness')) });
  return dmg;
}

function applyStatus(s, owner, slot, cond) {
  if (cond === 'poisoned') slot.poisoned = true;
  else if (cond === 'burned') slot.burned = true;
  else {
    slot.special = cond;
    if (cond === 'paralyzed') slot.paraTurn = s.turn;
  }
  log(s, `${top(s, slot).name} is now ${CONDITION_NAMES[cond]}!`, 'status', { player: owner, cond });
}

function hasCondition(slot, cond) {
  if (cond === 'poisoned') return slot.poisoned;
  if (cond === 'burned') return slot.burned;
  return slot.special === cond;
}

function discardEnergyFrom(s, owner, slot, count, type) {
  const P = s.players[owner];
  let n = 0;
  for (let i = slot.energy.length - 1; i >= 0 && n < count; i--) {
    const c = card(s, slot.energy[i]);
    if (!type || c.provides.includes(type)) {
      P.discard.push(...slot.energy.splice(i, 1));
      n++;
    }
  }
  if (n) log(s, `Discarded ${n} Energy from ${top(s, slot).name}.`, 'info', { player: owner });
}

const PRE_FX = {
  flipBonus(s, c, f) { if (flip(s, c.p, `${c.atkName}: flip for +${f.amount}`)) c.damage += f.amount; },
  flipBonusMulti(s, c, f) {
    let heads = 0;
    for (let i = 0; i < f.coins; i++) if (flip(s, c.p, `${c.atkName}: coin ${i + 1} of ${f.coins}`)) heads++;
    c.damage += f.per * heads;
  },
  thrash(s, c, f) {
    if (flip(s, c.p, `${c.atkName}: flip for +${f.bonus}`)) {
      c.damage += f.bonus;
    } else {
      c.attacker.damage += f.recoil;
      log(s, `${top(s, c.attacker).name} did ${f.recoil} damage to itself.`, 'damage', { player: c.p, amount: f.recoil });
    }
  },
  flipFail(s, c) { if (!flip(s, c.p, `${c.atkName}`)) c.failed = true; },
  multiFlip(s, c, f) {
    let heads = 0;
    for (let i = 0; i < f.coins; i++) if (flip(s, c.p, `${c.atkName}: coin ${i + 1} of ${f.coins}`)) heads++;
    c.damage = f.per * heads;
  },
  bonusPerSelfEnergy(s, c, f) { c.damage += f.per * slotEnergyTypes(s, c.attacker).length; },
  bonusPerDefenderEnergy(s, c, f) { c.damage += f.per * (c.defender ? slotEnergyTypes(s, c.defender).length : 0); },
  bonusPerOwnBench(s, c, f) { c.damage += f.per * s.players[c.p].bench.length; },
  bonusIfStatus(s, c, f) { if (c.defender && hasCondition(c.defender, f.cond)) c.damage += f.amount; },
};

const POST_FX = {
  status(s, c, f) {
    if (!c.defender) return;
    if (f.flip && !flip(s, c.p, `${c.atkName}: flip for ${CONDITION_NAMES[f.cond]}`)) return;
    applyStatus(s, c.o, c.defender, f.cond);
  },
  sleepSelf(s, c) {
    applyStatus(s, c.p, c.attacker, 'asleep');
  },
  selfDamage(s, c, f) {
    c.attacker.damage += f.amount;
    log(s, `${top(s, c.attacker).name} did ${f.amount} damage to itself.`, 'damage', { player: c.p, amount: f.amount });
  },
  healSelf(s, c, f) {
    const h = heal(s, c.attacker, f.amount);
    if (h) log(s, `${top(s, c.attacker).name} healed ${h} damage.`, 'heal', { player: c.p });
  },
  healAll(s, c, f) {
    let total = 0;
    for (const { slot } of slotsOf(s, c.p)) total += heal(s, slot, f.amount);
    if (total) log(s, `${pname(s, c.p)}'s Pokémon healed ${total} total damage.`, 'heal', { player: c.p });
  },
  drawCards(s, c, f) {
    const n = draw(s, c.p, f.count);
    if (n) log(s, `${pname(s, c.p)} drew ${n} card${n === 1 ? '' : 's'}.`, 'info', { player: c.p });
  },
  discardSelfEnergy(s, c, f) { discardEnergyFrom(s, c.p, c.attacker, f.count, f.type); },
  discardOppEnergy(s, c, f) {
    if (!c.defender || !c.defender.energy.length) return;
    if (f.flip && !flip(s, c.p, `${c.atkName}: flip to discard Energy`)) return;
    discardEnergyFrom(s, c.o, c.defender, f.count, f.type);
  },
  benchAll(s, c, f) {
    for (const sl of s.players[c.o].bench) applyAttackDamage(s, c.attacker, c.o, sl, f.amount, { wr: false });
  },
  snipe(s, c, f) {
    const bench = s.players[c.o].bench;
    if (!bench.length) return;
    addPrompt(s, c.p, {
      title: `Choose an opponent's Benched Pokémon to take ${f.amount} damage`, kind: 'slots', handler: 'snipe',
      options: bench.map((_, i) => ({ key: slotKey(c.o, `bench:${i}`) })), ctx: { amount: f.amount },
    });
  },
  shield(s, c, f) {
    if (f.flip && !flip(s, c.p, `${c.atkName}: flip for protection`)) return;
    c.attacker.shieldTurn = s.turn + 1;
    log(s, `${top(s, c.attacker).name} braces itself — damage will be prevented next turn.`, 'info', { player: c.p });
  },
  noAttackNext(s, c) { c.attacker.noAttackTurn = s.turn + 2; },
};

// ───────────────────────────── trainers ─────────────────────────────
const damagedSlots = (s, p) => slotsOf(s, p).filter((x) => x.slot.damage > 0);

function searchPrompt(s, p, title, from, filter, { min = 0, max = 1 } = {}) {
  const P = s.players[p];
  const pile = from === 'deck' ? P.deck : P.discard;
  const options = pile.filter((u) => filter(card(s, u))).map((u) => ({ key: u }));
  if (!options.length) {
    log(s, `${P.name} didn't find anything.`, 'info', { player: p });
    if (from === 'deck') shuffle(s, P.deck);
    return;
  }
  const actualMax = Math.min(max, options.length);
  addPrompt(s, p, { title, kind: 'cards', handler: 'toHand', min: Math.min(min, actualMax), max: actualMax, options, ctx: { from } });
}

function evolveViaRareCandy(s, p, stage2Uid, targetRef) {
  const P = s.players[p];
  const c = card(s, stage2Uid);
  const slot = getSlot(s, p, targetRef);
  if (!slot || !P.hand.includes(stage2Uid)) return;
  const from = top(s, slot);
  P.hand.splice(P.hand.indexOf(stage2Uid), 1);
  slot.stack.push(slot.uid);
  slot.uid = stage2Uid;
  slot.evolvedTurn = s.turn;
  clearConditions(slot);
  log(s, `${P.name} used Rare Candy to evolve ${from.name} straight into ${c.name}!`, 'evolve', { player: p });
}

const TRAINERS = {
  heal: {
    check: (s, p) => (damagedSlots(s, p).length ? null : 'None of your Pokémon are damaged.'),
    play: (s, p, t) => addPrompt(s, p, {
      title: `Heal ${t.amount} damage from which Pokémon?`, kind: 'slots', handler: 'heal', ctx: { amount: t.amount },
      options: damagedSlots(s, p).map((x) => ({ key: slotKey(p, x.ref) })),
    }),
  },
  medic: {
    check: (s, p) => (slotsOf(s, p).some((x) => x.slot.damage > 0 || (x.ref === 'active' && (x.slot.special || x.slot.poisoned || x.slot.burned))) ? null : 'None of your Pokémon need healing.'),
    play: (s, p, t) => addPrompt(s, p, {
      title: `Heal ${t.amount} damage from which Pokémon?`, kind: 'slots', handler: 'heal', ctx: { amount: t.amount, cure: true },
      options: slotsOf(s, p).map((x) => ({ key: slotKey(p, x.ref) })),
    }),
  },
  switch: {
    check: (s, p) => (s.players[p].bench.length ? null : 'You have no Benched Pokémon.'),
    play: (s, p) => addPrompt(s, p, {
      title: 'Switch your Active Pokémon with…', kind: 'slots', handler: 'switchOwn',
      options: s.players[p].bench.map((_, i) => ({ key: slotKey(p, `bench:${i}`) })),
    }),
  },
  gust: {
    check: (s, p) => (s.players[1 - p].bench.length ? null : 'Your opponent has no Benched Pokémon.'),
    play: (s, p) => addPrompt(s, p, {
      title: 'Bring which opposing Pokémon to the Active Spot?', kind: 'slots', handler: 'gust',
      options: s.players[1 - p].bench.map((_, i) => ({ key: slotKey(1 - p, `bench:${i}`) })),
    }),
  },
  searchBasic: {
    check: (s, p) => (s.players[p].deck.length ? null : 'Your deck is empty.'),
    play: (s, p) => searchPrompt(s, p, 'Choose a Basic Pokémon from your deck', 'deck', isBasicCreature),
  },
  searchEvo: {
    check: (s, p) => (s.players[p].deck.length ? null : 'Your deck is empty.'),
    play: (s, p) => searchPrompt(s, p, 'Choose an Evolution Pokémon from your deck', 'deck', isEvolution),
  },
  searchEnergy: {
    check: (s, p) => (s.players[p].deck.length ? null : 'Your deck is empty.'),
    play: (s, p) => searchPrompt(s, p, 'Choose a Basic Energy card from your deck', 'deck', (c) => isEnergy(c) && c.basic),
  },
  recoverCreature: {
    check: (s, p) => (s.players[p].discard.some((u) => isCreature(card(s, u))) ? null : 'There are no Pokémon in your discard pile.'),
    play: (s, p) => searchPrompt(s, p, 'Choose a Pokémon from your discard pile', 'discard', isCreature),
  },
  recoverEnergy: {
    check: (s, p) => (s.players[p].discard.some((u) => isEnergy(card(s, u)) && card(s, u).basic) ? null : 'There are no Basic Energy cards in your discard pile.'),
    play: (s, p) => searchPrompt(s, p, 'Choose up to 2 Basic Energy from your discard pile', 'discard', (c) => isEnergy(c) && c.basic, { min: 1, max: 2 }),
  },
  rareCandy: {
    check: (s, p) => {
      if (s.turn <= 2) return 'You can\'t use Rare Candy on your first turn.';
      return rareCandyPairs(s, p).length ? null : 'Needs a Stage 2 Pokémon in hand and its matching Basic Pokémon in play from a prior turn.';
    },
    play: (s, p) => {
      const pairs = rareCandyPairs(s, p);
      if (!pairs.length) return;
      const uniqueCardUids = [];
      const seenIds = new Set();
      for (const pair of pairs) {
        if (!seenIds.has(pair.cardId)) { seenIds.add(pair.cardId); uniqueCardUids.push(pair.uid); }
      }
      if (uniqueCardUids.length === 1) {
        const uid = uniqueCardUids[0];
        const targets = pairs.filter((x) => x.uid === uid);
        if (targets.length === 1) {
          evolveViaRareCandy(s, p, uid, targets[0].ref);
          return;
        }
        addPrompt(s, p, {
          title: `Evolve which ${stage2BasicName(card(s, uid))} into ${card(s, uid).name}?`, kind: 'slots', handler: 'rareCandySlot',
          options: targets.map((x) => ({ key: slotKey(p, x.ref) })), ctx: { stage2Uid: uid },
        });
        return;
      }
      addPrompt(s, p, {
        title: 'Choose a Stage 2 Pokémon from your hand to evolve into', kind: 'cards', handler: 'rareCandyCard',
        options: uniqueCardUids.map((u) => ({ key: u })),
      });
    },
  },
  cure: {
    check: (s, p) => {
      const sl = s.players[p].active;
      if (!sl) return 'You have no Active Pokémon.';
      if (sl.damage > 0 || sl.special || sl.poisoned || sl.burned) return null;
      return 'Your Active Pokémon is already healthy.';
    },
    play: (s, p) => {
      const sl = s.players[p].active;
      clearConditions(sl);
      heal(s, sl, 20);
      log(s, `${top(s, sl).name} recovered from all Special Conditions and healed!`, 'heal', { player: p });
    },
  },
  scholar: {
    check: (s, p) => (s.players[p].deck.length ? null : 'Your deck is empty.'),
    play: (s, p) => {
      const P = s.players[p];
      const n = P.hand.length;
      P.discard.push(...P.hand.splice(0));
      const d = draw(s, p, 7);
      log(s, `${P.name} discarded ${n} card${n === 1 ? '' : 's'} and drew ${d}.`, 'info', { player: p });
    },
  },
  cynthia: {
    check: (s, p) => (s.players[p].deck.length || s.players[p].hand.length ? null : 'Your deck and hand are empty.'),
    play: (s, p) => {
      const P = s.players[p];
      P.deck.push(...P.hand.splice(0));
      shuffle(s, P.deck);
      const d = draw(s, p, 6);
      log(s, `${P.name} shuffled their hand into their deck and drew ${d} cards.`, 'info', { player: p });
    },
  },
  draw3: {
    check: (s, p) => (s.players[p].deck.length ? null : 'Your deck is empty.'),
    play: (s, p) => log(s, `${pname(s, p)} drew ${draw(s, p, 3)} cards.`, 'info', { player: p }),
  },
  freshStart: {
    check: () => null,
    play: (s) => {
      for (const p of [0, 1]) {
        const P = s.players[p];
        P.deck.push(...P.hand.splice(0));
        shuffle(s, P.deck);
        draw(s, p, 4);
      }
      log(s, 'Both Trainers shuffled their hands into their decks and drew 4 cards.', 'info');
    },
  },
};

// ───────────────────────────── abilities ─────────────────────────────
const waterSlots = (s, p) => slotsOf(s, p).filter((x) => top(s, x.slot).type === 'water');

const ABILITIES = {
  fireBlaze: {
    check: (s, p) => (s.players[p].hand.some((u) => s.cards[u] === 'energy-fire') ? null : 'You have no Fire Energy in your hand.'),
    run: (s, p, slot) => {
      const P = s.players[p];
      const i = P.hand.findIndex((u) => s.cards[u] === 'energy-fire');
      slot.energy.push(...P.hand.splice(i, 1));
      log(s, `${top(s, slot).name} used Infernal Reign and attached a Fire Energy.`, 'info', { player: p });
    },
  },
  rainDance: {
    check: (s, p) => {
      if (!s.players[p].hand.some((u) => s.cards[u] === 'energy-water')) return 'You have no Water Energy in your hand.';
      return waterSlots(s, p).length ? null : 'You have no Water Pokémon in play.';
    },
    run: (s, p, slot) => {
      const targets = waterSlots(s, p);
      if (targets.length === 1) {
        const P = s.players[p];
        const i = P.hand.findIndex((u) => s.cards[u] === 'energy-water');
        targets[0].slot.energy.push(...P.hand.splice(i, 1));
        log(s, `${top(s, slot).name} used Rain Dance — attached Water Energy to ${top(s, targets[0].slot).name}.`, 'info', { player: p });
        return;
      }
      log(s, `${top(s, slot).name} used Rain Dance.`, 'info', { player: p });
      addPrompt(s, p, {
        title: 'Attach a Water Energy from hand to which Water Pokémon?', kind: 'slots', handler: 'rainDance',
        options: targets.map((x) => ({ key: slotKey(p, x.ref) })),
      });
    },
  },
  tranquilFlower: {
    check: (s, p) => (damagedSlots(s, p).length ? null : 'None of your Pokémon are damaged.'),
    run: (s, p, slot) => {
      log(s, `${top(s, slot).name} used Tranquil Flower.`, 'info', { player: p });
      addPrompt(s, p, {
        title: 'Heal 30 damage from which Pokémon?', kind: 'slots', handler: 'heal', ctx: { amount: 30 },
        options: damagedSlots(s, p).map((x) => ({ key: slotKey(p, x.ref) })),
      });
    },
  },
  magneticCircuit: {
    check: (s, p) => (s.players[p].discard.some((u) => s.cards[u] === 'energy-lightning') ? null : 'No Lightning Energy in your discard pile.'),
    run: (s, p, slot) => {
      const P = s.players[p];
      const i = P.discard.findIndex((u) => s.cards[u] === 'energy-lightning');
      slot.energy.push(...P.discard.splice(i, 1));
      slot.damage += 10;
      log(s, `${top(s, slot).name} used Magnetic Circuit: attached a Lightning Energy and took 10 damage.`, 'info', { player: p });
    },
  },
  psychicDraw: {
    check: (s, p) => (s.players[p].deck.length ? null : 'Your deck is empty.'),
    run: (s, p, slot) => { draw(s, p, 1); log(s, `${top(s, slot).name} used Mind Read — ${pname(s, p)} drew a card.`, 'info', { player: p }); },
  },
  airMail: {
    check: (s, p) => (s.players[p].deck.length ? null : 'Your deck is empty.'),
    run: (s, p, slot) => { draw(s, p, 1); log(s, `${top(s, slot).name} used Air Mail — ${pname(s, p)} drew a card.`, 'info', { player: p }); },
  },
  shadowCurse: {
    check: (s, p) => (slotsOf(s, 1 - p).length ? null : 'Your opponent has no Pokémon in play.'),
    run: (s, p, slot) => {
      const oppSlots = slotsOf(s, 1 - p);
      if (oppSlots.length === 1) {
        oppSlots[0].slot.damage += 10;
        log(s, `${top(s, slot).name} used Cursed Shadow — put 10 damage on ${top(s, oppSlots[0].slot).name}.`, 'damage', { player: 1 - p, amount: 10 });
        return;
      }
      log(s, `${top(s, slot).name} used Cursed Shadow.`, 'info', { player: p });
      addPrompt(s, p, {
        title: 'Put 10 damage on which opposing Pokémon?', kind: 'slots', handler: 'curse', ctx: { amount: 10 },
        options: oppSlots.map((x) => ({ key: slotKey(1 - p, x.ref) })),
      });
    },
  },
};

// ───────────────────────────── prompt handlers ─────────────────────────────
const HANDLERS = {
  promote(s, pr, [key]) {
    const { owner, ref } = fromSlotKey(key);
    const P = s.players[owner];
    const i = parseRef(ref).index;
    P.active = P.bench.splice(i, 1)[0];
    log(s, `${P.name} sent out ${top(s, P.active).name}!`, 'info', { player: owner });
  },
  snipe(s, pr, [key]) {
    const { owner, ref } = fromSlotKey(key);
    const attacker = s.players[pr.player].active;
    const target = getSlot(s, owner, ref);
    if (attacker && target) applyAttackDamage(s, attacker, owner, target, pr.ctx.amount, { wr: false });
  },
  curse(s, pr, [key]) {
    const { owner, ref } = fromSlotKey(key);
    const target = getSlot(s, owner, ref);
    if (target) {
      target.damage += pr.ctx.amount;
      log(s, `Cursed Shadow put ${pr.ctx.amount} damage on ${top(s, target).name}.`, 'damage', { player: owner, amount: pr.ctx.amount });
    }
  },
  rainDance(s, pr, [key]) {
    const { owner, ref } = fromSlotKey(key);
    const P = s.players[owner];
    const sl = getSlot(s, owner, ref);
    const i = P.hand.findIndex((u) => s.cards[u] === 'energy-water');
    if (sl && i >= 0) {
      sl.energy.push(...P.hand.splice(i, 1));
      log(s, `Rain Dance attached a Water Energy to ${top(s, sl).name}.`, 'info', { player: owner });
    }
  },
  heal(s, pr, [key]) {
    const { owner, ref } = fromSlotKey(key);
    const sl = getSlot(s, owner, ref);
    const h = heal(s, sl, pr.ctx.amount);
    if (pr.ctx.cure && ref === 'active') clearConditions(sl);
    log(s, `${top(s, sl).name} healed ${h} damage.`, 'heal', { player: owner });
  },
  switchOwn(s, pr, [key]) {
    const { owner, ref } = fromSlotKey(key);
    const P = s.players[owner];
    const i = parseRef(ref).index;
    const old = P.active;
    P.active = P.bench[i];
    P.bench[i] = old;
    moveToBench(old);
    log(s, `${P.name} switched ${top(s, old).name} with ${top(s, P.active).name}.`, 'info', { player: owner });
  },
  gust(s, pr, [key]) {
    const { owner, ref } = fromSlotKey(key);
    const P = s.players[owner];
    const i = parseRef(ref).index;
    const old = P.active;
    P.active = P.bench[i];
    if (old) { P.bench[i] = old; moveToBench(old); } else P.bench.splice(i, 1);
    log(s, `${pname(s, pr.player)} dragged ${P.name}'s ${top(s, P.active).name} into the Active Spot!`, 'info', { player: pr.player });
  },
  rareCandyCard(s, pr, [stage2Uid]) {
    const p = pr.player;
    const targets = rareCandyPairs(s, p).filter((x) => x.uid === stage2Uid);
    if (!targets.length) return;
    if (targets.length === 1) {
      evolveViaRareCandy(s, p, stage2Uid, targets[0].ref);
      return;
    }
    addPrompt(s, p, {
      title: `Evolve which ${stage2BasicName(card(s, stage2Uid))} into ${card(s, stage2Uid).name}?`, kind: 'slots', handler: 'rareCandySlot',
      options: targets.map((x) => ({ key: slotKey(p, x.ref) })), ctx: { stage2Uid },
    });
  },
  rareCandySlot(s, pr, [key]) {
    const { ref } = fromSlotKey(key);
    evolveViaRareCandy(s, pr.player, pr.ctx.stage2Uid, ref);
  },
  toHand(s, pr, keys) {
    const P = s.players[pr.player];
    const pile = pr.ctx.from === 'deck' ? P.deck : P.discard;
    for (const uid of keys) {
      const i = pile.indexOf(uid);
      if (i >= 0) P.hand.push(...pile.splice(i, 1));
    }
    const names = keys.map((u) => card(s, u).name);
    log(s, names.length ? `${P.name} put ${names.join(', ')} into their hand.` : `${P.name} didn't take anything.`, 'info', { player: pr.player });
    if (pr.ctx.from === 'deck') shuffle(s, P.deck);
  },
};

// ───────────────────────────── actions ─────────────────────────────
class RuleError extends Error {}
const fail = (msg) => { throw new RuleError(msg); };

function handCard(s, p, uid) {
  if (!s.players[p].hand.includes(uid)) fail('That card is not in your hand.');
  return card(s, uid);
}

function removeFromHand(s, p, uid) {
  const h = s.players[p].hand;
  h.splice(h.indexOf(uid), 1);
}

function pickRetreatEnergy(s, act, cost) {
  // Prefer discarding basic energy for odd/small costs, or DCE if cost >= 2
  const basics = act.energy.filter((u) => (card(s, u).provides?.length || 1) === 1);
  const doubles = act.energy.filter((u) => (card(s, u).provides?.length || 1) >= 2);
  const chosen = [];
  let paid = 0;
  // Use doubles first while remaining >= 2
  for (const u of doubles) {
    if (cost - paid >= 2) { chosen.push(u); paid += card(s, u).provides.length; }
  }
  for (const u of basics) {
    if (paid < cost) { chosen.push(u); paid += 1; }
  }
  // If still short (e.g. cost = 1 and only DCE attached), discard a double
  for (const u of doubles) {
    if (paid < cost && !chosen.includes(u)) { chosen.push(u); paid += card(s, u).provides.length; }
  }
  return chosen;
}

const ACTIONS = {
  setup(s, p, a) {
    if (s.phase !== 'setup') fail('Setup is over.');
    const P = s.players[p];
    if (P.setupDone) fail('You already finished setup.');
    const bench = Array.isArray(a.bench) ? a.bench : [];
    const ids = [a.active, ...bench];
    if (new Set(ids).size !== ids.length) fail('Duplicate cards selected.');
    if (bench.length > MAX_BENCH) fail(`Your Bench can hold at most ${MAX_BENCH} Pokémon.`);
    for (const u of ids) if (!isBasicCreature(handCard(s, p, u))) fail('Only Basic Pokémon can be placed during setup.');
    P.active = newSlot(s, a.active);
    P.bench = bench.map((u) => newSlot(s, u));
    for (const u of ids) removeFromHand(s, p, u);
    P.setupDone = true;
    log(s, `${P.name} is ready.`, 'info', { player: p });
    if (s.players.every((x) => x.setupDone)) {
      s.phase = 'playing';
      for (const q of [0, 1]) {
        const Q = s.players[q];
        log(s, `${Q.name} reveals ${top(s, Q.active).name} as their Active Pokémon${Q.bench.length ? ` with ${Q.bench.length} on the Bench` : ''}.`, 'info', { player: q });
      }
      startTurn(s, s.firstPlayer);
    }
  },

  playBasic(s, p, a) {
    const c = handCard(s, p, a.uid);
    if (!isBasicCreature(c)) fail('Only Basic Pokémon can be put onto the Bench.');
    const P = s.players[p];
    if (P.bench.length >= MAX_BENCH) fail('Your Bench is full.');
    removeFromHand(s, p, a.uid);
    P.bench.push(newSlot(s, a.uid));
    log(s, `${P.name} put ${c.name} onto the Bench.`, 'info', { player: p });
  },

  evolve(s, p, a) {
    const c = handCard(s, p, a.uid);
    if (!isCreature(c) || c.stage === 0) fail('That is not an Evolution card.');
    const slot = getSlot(s, p, a.target);
    if (!slot) fail('Choose one of your Pokémon to evolve.');
    const from = top(s, slot);
    if (c.evolvesFrom !== from.name) fail(`${c.name} evolves from ${c.evolvesFrom}, not ${from.name}.`);
    if (s.turn <= 2) fail('You can\'t evolve during your first turn.');
    if (slot.playedTurn === s.turn) fail(`${from.name} was just played this turn.`);
    if (slot.evolvedTurn === s.turn) fail(`${from.name} already evolved this turn.`);
    removeFromHand(s, p, a.uid);
    slot.stack.push(slot.uid);
    slot.uid = a.uid;
    slot.evolvedTurn = s.turn;
    clearConditions(slot);
    log(s, `${pname(s, p)} evolved ${from.name} into ${c.name}!`, 'evolve', { player: p });
  },

  attachEnergy(s, p, a) {
    const c = handCard(s, p, a.uid);
    if (!isEnergy(c)) fail('That is not an Energy card.');
    if (s.flags.energy) fail('You already attached an Energy this turn.');
    const slot = getSlot(s, p, a.target);
    if (!slot) fail('Choose one of your Pokémon.');
    removeFromHand(s, p, a.uid);
    slot.energy.push(a.uid);
    s.flags.energy = true;
    log(s, `${pname(s, p)} attached ${c.name} to ${top(s, slot).name}.`, 'info', { player: p });
  },

  playTrainer(s, p, a) {
    const c = handCard(s, p, a.uid);
    if (!isTrainer(c)) fail('That is not a Trainer card.');
    if (c.sub === 'supporter') {
      if (s.flags.supporter) fail('You can only play 1 Supporter per turn.');
      if (s.turn === 1) fail('The player who goes first can\'t play a Supporter on their first turn.');
    }
    const T = TRAINERS[c.effect];
    const err = T.check(s, p, c);
    if (err) fail(err);
    removeFromHand(s, p, a.uid);
    s.players[p].discard.push(a.uid);
    if (c.sub === 'supporter') s.flags.supporter = true;
    log(s, `${pname(s, p)} played ${c.name}.`, 'trainer', { player: p, cardId: c.id });
    T.play(s, p, c);
  },

  retreat(s, p, a) {
    const P = s.players[p];
    const act = P.active;
    if (!act) fail('No Active Pokémon.');
    if (s.flags.retreated) fail('You already retreated this turn.');
    if (act.special === 'asleep' || act.special === 'paralyzed') fail(`${top(s, act).name} is ${CONDITION_NAMES[act.special]} and can't retreat.`);
    const to = P.bench[a.to];
    if (!to) fail('Choose a Benched Pokémon to switch in.');
    const cost = top(s, act).retreat;
    if (slotEnergyTypes(s, act).length < cost) fail(`Retreating costs ${cost} Energy.`);
    let discard;
    if (Array.isArray(a.energy) && a.energy.length) {
      if (a.energy.some((u) => !act.energy.includes(u)) || new Set(a.energy).size !== a.energy.length) fail('Invalid Energy selection.');
      if (energyValue(a.energy.map((u) => s.cards[u])) < cost) fail(`Choose Energy worth at least ${cost} to retreat.`);
      discard = a.energy;
    } else discard = cost ? pickRetreatEnergy(s, act, cost) : [];
    act.energy = act.energy.filter((u) => !discard.includes(u));
    P.discard.push(...discard);
    P.bench[a.to] = act;
    P.active = to;
    moveToBench(act);
    s.flags.retreated = true;
    log(s, `${P.name} retreated ${top(s, act).name} and sent out ${top(s, to).name}.`, 'info', { player: p });
  },

  useAbility(s, p, a) {
    const slot = getSlot(s, p, a.target);
    if (!slot) fail('Choose one of your Pokémon.');
    const c = top(s, slot);
    if (!c.ability) fail(`${c.name} has no Ability.`);
    if (slot.abilityTurn === s.turn) fail(`${c.ability.name} was already used this turn.`);
    const A = ABILITIES[c.ability.key];
    const err = A.check(s, p, slot);
    if (err) fail(err);
    slot.abilityTurn = s.turn;
    A.run(s, p, slot);
  },

  attack(s, p, a) {
    const P = s.players[p];
    const o = 1 - p;
    const attacker = P.active;
    if (!attacker) fail('No Active Pokémon.');
    if (s.turn === 1) fail('The player who goes first can\'t attack on their first turn.');
    const c = top(s, attacker);
    const at = c.attacks[a.index];
    if (!at) fail('Unknown attack.');
    if (attacker.special === 'asleep' || attacker.special === 'paralyzed') fail(`${c.name} is ${CONDITION_NAMES[attacker.special]} and can't attack.`);
    if (attacker.noAttackTurn === s.turn) fail(`${c.name} can't attack this turn.`);
    if (!canPayCost(slotEnergyTypes(s, attacker), at.cost)) fail(`Not enough Energy for ${at.name}.`);
    log(s, `${c.name} used ${at.name}!`, 'attack', { player: p, cardId: c.id, attack: at.name });
    s.stage = 'afterAttack';
    if (attacker.special === 'confused' && !flip(s, p, `${c.name} is Confused`)) {
      attacker.damage += 30;
      log(s, `${c.name} hurt itself in its confusion! (30 damage)`, 'damage', { player: p, amount: 30 });
      return;
    }
    const ctx = { p, o, attacker, defender: s.players[o].active, damage: at.damage, failed: false, atkName: at.name };
    for (const f of at.fx) PRE_FX[f.k]?.(s, ctx, f);
    if (ctx.failed) { log(s, 'But the attack failed!', 'info', { player: p }); return; }
    if (ctx.defender && ctx.damage > 0) applyAttackDamage(s, attacker, o, ctx.defender, ctx.damage, { wr: true });
    for (const f of at.fx) POST_FX[f.k]?.(s, ctx, f);
  },

  endTurn(s, p) {
    log(s, `${pname(s, p)} ended their turn.`, 'info', { player: p });
    s.stage = 'checkup';
  },
};

const OFF_TURN = new Set(['setup', 'respond', 'concede']);

/**
 * Apply an action for player p. Returns { ok, error?, state }.
 * By default the input state is never mutated; pass { mutate: true } in fast simulations.
 */
export function applyAction(state, p, action, { mutate = false } = {}) {
  const s = mutate ? state : fastCloneState(state);
  try {
    if (!action || typeof action.type !== 'string') fail('Bad action.');
    if (s.phase === 'gameover') fail('The game is over.');
    if (action.type === 'concede') {
      endGame(s, 1 - p, `${pname(s, p)} conceded. ${pname(s, 1 - p)} wins!`);
      return { ok: true, state: s };
    }
    if (action.type === 'respond') {
      const pr = s.prompts.find((x) => x.id === action.id);
      if (!pr || pr.player !== p) fail('That choice is no longer available.');
      const choices = Array.isArray(action.choices) ? action.choices : [];
      if (new Set(choices).size !== choices.length) fail('Duplicate choices.');
      if (choices.length < pr.min || choices.length > pr.max) fail(pr.min === pr.max ? `Choose ${pr.min}.` : `Choose ${pr.min}–${pr.max}.`);
      for (const k of choices) if (!pr.options.some((o) => o.key === k)) fail('Invalid choice.');
      s.prompts = s.prompts.filter((x) => x !== pr);
      HANDLERS[pr.handler](s, pr, choices);
      checkKOs(s);
      advance(s);
      return { ok: true, state: s };
    }
    const fn = ACTIONS[action.type];
    if (!fn) fail('Unknown action.');
    if (action.type !== 'setup') {
      if (s.phase !== 'playing') fail('The game has not started yet.');
      if (!OFF_TURN.has(action.type) && s.current !== p) fail('It is not your turn.');
      if (s.prompts.length) fail('Waiting for a choice to be made first.');
      if (s.stage) fail('The turn is ending.');
    }
    fn(s, p, action);
    if (s.phase === 'playing') {
      if (!s.stage) checkKOs(s);
      advance(s);
    }
    return { ok: true, state: s };
  } catch (e) {
    if (e instanceof RuleError) return { ok: false, error: e.message, state };
    throw e;
  }
}

// ───────────────────────────── views ─────────────────────────────
function slotView(s, sl) {
  if (!sl) return null;
  return {
    uid: sl.uid, id: s.cards[sl.uid], stack: sl.stack.map((u) => s.cards[u]),
    energy: sl.energy.map((u) => ({ uid: u, id: s.cards[u] })),
    damage: sl.damage, special: sl.special, poisoned: sl.poisoned, burned: sl.burned,
    playedTurn: sl.playedTurn, evolvedTurn: sl.evolvedTurn, abilityUsed: sl.abilityTurn === s.turn,
    shielded: sl.shieldTurn >= s.turn, noAttack: sl.noAttackTurn === s.turn + 2 || sl.noAttackTurn === s.turn,
  };
}

/** Everything player p is allowed to see. */
export function viewFor(s, p) {
  const hideSetup = (i) => s.phase === 'setup' && i !== p;
  return {
    you: p, phase: s.phase, turn: s.turn, current: s.current, firstPlayer: s.firstPlayer, stage: s.stage,
    winner: s.winner, winReason: s.winReason, flags: s.flags,
    players: s.players.map((P, i) => ({
      name: P.name,
      hand: i === p ? P.hand.map((u) => ({ uid: u, id: s.cards[u] })) : null,
      handCount: P.hand.length,
      deckCount: P.deck.length,
      discard: P.discard.map((u) => ({ uid: u, id: s.cards[u] })),
      prizeCount: P.prizes.length,
      setupDone: P.setupDone,
      active: hideSetup(i) ? null : slotView(s, P.active),
      bench: hideSetup(i) ? [] : P.bench.map((sl) => slotView(s, sl)),
      hiddenSetup: hideSetup(i) && P.setupDone ? { bench: P.bench.length } : null,
    })),
    prompts: s.prompts.map((pr) => (pr.player === p
      ? {
        id: pr.id, mine: true, title: pr.title, kind: pr.kind, min: pr.min, max: pr.max, handler: pr.handler, ctx: pr.ctx || {},
        options: pr.options.map((o) => {
          if (pr.kind === 'cards') return { key: o.key, id: s.cards[o.key] };
          const { owner, ref } = fromSlotKey(o.key);
          return { key: o.key, owner, ref, slot: slotView(s, getSlot(s, owner, ref)) };
        }),
      }
      : { id: pr.id, mine: false, player: pr.player, title: pr.title })),
    log: s.log.slice(-120),
  };
}

// ───────────────────────────── legal move enumeration (bots/tests) ─────────────────────────────
export function legalActions(s, p) {
  const out = [];
  if (s.phase === 'gameover') return out;
  const mine = s.prompts.find((x) => x.player === p);
  if (mine) {
    const keys = mine.options.map((o) => o.key);
    if (mine.max === 1) {
      for (const k of keys) out.push({ type: 'respond', id: mine.id, choices: [k] });
    } else {
      if (keys.length >= mine.max) out.push({ type: 'respond', id: mine.id, choices: keys.slice(0, mine.max) });
      for (const k of keys) out.push({ type: 'respond', id: mine.id, choices: [k] });
    }
    if (mine.min === 0) out.push({ type: 'respond', id: mine.id, choices: [] });
    return out;
  }
  const P = s.players[p];
  if (s.phase === 'setup') {
    if (P.setupDone) return out;
    const basics = P.hand.filter((u) => isBasicCreature(card(s, u)));
    out.push({ type: 'setup', active: basics[0], bench: basics.slice(1, 1 + MAX_BENCH) });
    return out;
  }
  if (s.current !== p || s.prompts.length || s.stage) return out;
  const slots = slotsOf(s, p);
  const canBench = P.bench.length < MAX_BENCH;
  const canEvolveTurn = s.turn > 2;
  const canAttach = !s.flags.energy;
  const canSupporter = !s.flags.supporter && s.turn !== 1;
  for (const u of P.hand) {
    const c = card(s, u);
    if (isBasicCreature(c)) {
      if (canBench) out.push({ type: 'playBasic', uid: u });
    } else if (isCreature(c)) {
      if (canEvolveTurn) {
        for (const x of slots) {
          if (x.slot.playedTurn !== s.turn && x.slot.evolvedTurn !== s.turn && c.evolvesFrom === top(s, x.slot).name) {
            out.push({ type: 'evolve', uid: u, target: x.ref });
          }
        }
      }
    } else if (isEnergy(c)) {
      if (canAttach) for (const x of slots) out.push({ type: 'attachEnergy', uid: u, target: x.ref });
    } else if (isTrainer(c)) {
      if (c.sub === 'supporter' && !canSupporter) continue;
      if (!TRAINERS[c.effect].check(s, p, c)) out.push({ type: 'playTrainer', uid: u });
    }
  }
  for (const x of slots) {
    const c = top(s, x.slot);
    if (c.ability && x.slot.abilityTurn !== s.turn && !ABILITIES[c.ability.key].check(s, p, x.slot)) {
      out.push({ type: 'useAbility', target: x.ref });
    }
  }
  if (P.active) {
    const act = P.active;
    const actCard = top(s, act);
    const actEn = slotEnergyTypes(s, act);
    if (!s.flags.retreated && P.bench.length && act.special !== 'asleep' && act.special !== 'paralyzed' && actEn.length >= actCard.retreat) {
      for (let i = 0; i < P.bench.length; i++) out.push({ type: 'retreat', to: i });
    }
    if (s.turn !== 1 && act.special !== 'asleep' && act.special !== 'paralyzed' && act.noAttackTurn !== s.turn) {
      actCard.attacks.forEach((at, i) => {
        if (canPayCost(actEn, at.cost)) out.push({ type: 'attack', index: i });
      });
    }
  }
  out.push({ type: 'endTurn' });
  return out;
}
