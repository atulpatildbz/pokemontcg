import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARDS, PRESET_DECKS, expandDeck, stage2BasicName, validateDeck } from '../shared/cards.js';
import { applyAction, canPayCost, createGame, legalActions, viewFor } from '../shared/engine.js';

const deck = (k) => expandDeck(PRESET_DECKS[k].cards);
const newGame = (a = 'charizard', b = 'blastoise', seed = 1) =>
  createGame({ seed, players: [{ name: 'Atul', deck: deck(a) }, { name: 'Bro', deck: deck(b) }] });

function act(s, p, a) {
  const r = applyAction(s, p, a);
  assert.ok(r.ok, r.error);
  return r.state;
}

function putCard(s, id) {
  const uid = `t${++s.uidSeq}`;
  s.cards[uid] = id;
  return uid;
}

function rigged({ a = 'charmander', b = 'squirtle', turn = 3 } = {}) {
  let s = newGame();
  s = structuredClone(s);
  for (const p of [0, 1]) {
    const P = s.players[p];
    P.hand = [];
    P.setupDone = true;
    P.active = {
      uid: putCard(s, p ? b : a), stack: [], energy: [], damage: 0,
      special: null, poisoned: false, burned: false,
      playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
    };
    P.bench = [];
  }
  s.phase = 'playing';
  s.turn = turn;
  s.current = 0;
  return s;
}

test('all 7 preset decks are legal 60-card decks', () => {
  assert.equal(Object.keys(PRESET_DECKS).length, 7);
  for (const [k, d] of Object.entries(PRESET_DECKS)) assert.equal(validateDeck(d.cards), null, k);
});

test('every evolution & Stage 2 Rare Candy line points at real Pokémon', () => {
  const names = new Set(Object.values(CARDS).map((c) => c.name));
  for (const c of Object.values(CARDS)) {
    if (c.evolvesFrom) assert.ok(names.has(c.evolvesFrom), c.id);
    if (c.stage === 2) assert.ok(stage2BasicName(c), `missing stage2 basic for ${c.id}`);
  }
  assert.equal(stage2BasicName(CARDS.charizard), 'Charmander');
  // Eevee branching evolutions
  const eeveelutions = Object.values(CARDS).filter((c) => c.evolvesFrom === 'Eevee');
  assert.equal(eeveelutions.length, 6);
});

test('energy cost matching & Double Colorless Energy', () => {
  assert.ok(canPayCost(['fire', 'water'], ['fire', 'colorless']));
  assert.ok(!canPayCost(['water', 'water'], ['fire', 'colorless']));
  assert.ok(!canPayCost(['fire'], ['fire', 'colorless']));
  assert.ok(canPayCost(['grass', 'grass', 'grass'], ['colorless', 'colorless', 'colorless']));
  // DCE provides 2 colorless at once
  assert.ok(canPayCost(['colorless', 'colorless'], ['colorless', 'colorless']));
});

test('setup: 7 card hands with a basic, 6 prizes, hidden opponent placement', () => {
  const s = newGame();
  for (const P of s.players) {
    assert.equal(P.prizes.length, 6);
    assert.ok(P.hand.length >= 7);
    assert.ok(P.hand.some((u) => CARDS[s.cards[u]].stage === 0 && CARDS[s.cards[u]].kind === 'creature'));
  }
  const [a0] = legalActions(s, 0);
  const s2 = act(s, 0, a0);
  const v = viewFor(s2, 1);
  assert.equal(v.players[0].active, null);
  assert.equal(v.players[0].hand, null);
  assert.ok(v.players[0].hiddenSetup);
  const s3 = act(s2, 1, legalActions(s2, 1)[0]);
  assert.equal(s3.phase, 'playing');
  assert.equal(s3.turn, 1);
});

test('weakness doubles damage and KO awards a prize', () => {
  let s = rigged({ a: 'pikachu', b: 'squirtle' });
  s.players[0].active.energy = [putCard(s, 'energy-lightning'), putCard(s, 'energy-lightning')];
  s.players[1].bench = [{ ...structuredClone(s.players[1].active), uid: putCard(s, 'lapras') }];
  s = act(s, 0, { type: 'attack', index: 1 }); // Thunder Jolt 40 ×2 = 80 ≥ 70
  assert.equal(s.players[0].prizes.length, 5);
  assert.equal(s.players[1].active, null);
  assert.equal(s.prompts[0].handler, 'promote');
  assert.equal(s.players[0].active.damage, 10); // self damage
  s = act(s, 1, { type: 'respond', id: s.prompts[0].id, choices: ['1:bench:0'] });
  assert.equal(s.current, 1);
  assert.equal(CARDS[s.cards[s.players[1].active.uid]].id, 'lapras');
});

test('resistance and passive damage reduction (Machamp Guts)', () => {
  let s = rigged({ a: 'machop', b: 'zapdos' });
  s.players[0].active.energy = [putCard(s, 'energy-fighting'), putCard(s, 'energy-fighting')];
  s = act(s, 0, { type: 'attack', index: 1 }); // Karate Chop 30 − 30 resistance = 0
  assert.equal(s.players[1].active.damage, 0);

  let t = rigged({ a: 'charmander', b: 'machamp' });
  t.players[0].active.energy = [putCard(t, 'energy-fire')];
  t = act(t, 0, { type: 'attack', index: 0 }); // Scratch 10 − 20 Guts = 0
  assert.equal(t.players[1].active.damage, 0);
});

test('evolution rules and Rare Candy direct Stage 2 evolution', () => {
  let s = rigged({ a: 'charmander', turn: 2 });
  const evo = putCard(s, 'charmeleon');
  s.players[0].hand = [evo];
  assert.match(applyAction(s, 0, { type: 'evolve', uid: evo, target: 'active' }).error, /first turn/);
  s.turn = 3;
  s = act(s, 0, { type: 'evolve', uid: evo, target: 'active' });
  assert.equal(s.players[0].active.uid, evo);
  assert.equal(s.players[0].active.stack.length, 1);
  const wrong = putCard(s, 'charizard');
  s.players[0].hand = [wrong];
  assert.match(applyAction(s, 0, { type: 'evolve', uid: wrong, target: 'active' }).error, /already evolved/);

  // Rare Candy directly evolves Charmander -> Charizard!
  let r = rigged({ a: 'charmander', turn: 3 });
  const candy = putCard(r, 'rare-candy');
  const zard = putCard(r, 'charizard');
  r.players[0].hand = [candy, zard];
  r = act(r, 0, { type: 'playTrainer', uid: candy });
  assert.equal(CARDS[r.cards[r.players[0].active.uid]].id, 'charizard');
  assert.equal(r.players[0].active.stack.length, 1);
});

test('Double Colorless Energy pays 2 retreat cost and boosts Hydro Pump by +40', () => {
  let s = rigged({ a: 'charmeleon', b: 'lapras' });
  const dce = putCard(s, 'energy-dce');
  s.players[0].active.energy = [dce]; // Charmeleon retreat cost is 2
  s.players[0].bench = [{ ...structuredClone(s.players[0].active), uid: putCard(s, 'vulpix'), energy: [] }];
  s = act(s, 0, { type: 'retreat', to: 0 });
  assert.equal(s.players[0].bench[0].energy.length, 0);
  assert.equal(s.players[0].discard.length, 1);
  assert.equal(CARDS[s.cards[s.players[0].active.uid]].id, 'vulpix');

  // Blastoise Hydro Pump: 60 + 20 per energy (2 Water + 1 DCE = 4 total energy -> 60 + 80 = 140)
  let b = rigged({ a: 'blastoise', b: 'snorlax' });
  b.players[0].active.energy = [putCard(b, 'energy-water'), putCard(b, 'energy-water'), putCard(b, 'energy-dce')];
  b = act(b, 0, { type: 'attack', index: 0 }); // 140 - 20 Thick Fat = 120
  assert.equal(b.players[1].active.damage, 120);
});

test('one energy per turn, one supporter per turn, no supporter on turn 1, Cynthia & Energy Retrieval', () => {
  let s = rigged();
  const [e1, e2] = [putCard(s, 'energy-fire'), putCard(s, 'energy-fire')];
  s.players[0].hand = [e1, e2];
  s = act(s, 0, { type: 'attachEnergy', uid: e1, target: 'active' });
  assert.ok(!applyAction(s, 0, { type: 'attachEnergy', uid: e2, target: 'active' }).ok);

  let t = rigged({ turn: 1 });
  const sup = putCard(t, 'hop');
  t.players[0].hand = [sup];
  assert.match(applyAction(t, 0, { type: 'playTrainer', uid: sup }).error, /first turn/);
  t.turn = 3;
  t = act(t, 0, { type: 'playTrainer', uid: sup });
  assert.equal(t.players[0].hand.length, 3);

  // Cynthia shuffles hand and draws 6
  let c = rigged({ turn: 3 });
  const cyn = putCard(c, 'cynthia');
  c.players[0].hand = [cyn, putCard(c, 'potion')];
  c = act(c, 0, { type: 'playTrainer', uid: cyn });
  assert.equal(c.players[0].hand.length, 6);

  // Energy Retrieval recovers up to 2 Basic Energy from discard
  let er = rigged({ turn: 3 });
  const ret = putCard(er, 'energy-retrieval');
  const d1 = putCard(er, 'energy-water');
  const d2 = putCard(er, 'energy-water');
  er.players[0].hand = [ret];
  er.players[0].discard = [d1, d2];
  er = act(er, 0, { type: 'playTrainer', uid: ret });
  assert.equal(er.prompts[0].max, 2);
  er = act(er, 0, { type: 'respond', id: er.prompts[0].id, choices: [d1, d2] });
  assert.equal(er.players[0].hand.length, 2);
});

test('abilities: Gengar Cursed Shadow can KO opponent Pokémon & Blastoise Rain Dance', () => {
  let s = rigged({ a: 'gengar', b: 'magikarp' });
  s.players[1].active.damage = 20; // Magikarp HP 30
  s.players[1].bench = [{ ...structuredClone(s.players[1].active), uid: putCard(s, 'lapras'), damage: 0 }];
  s = act(s, 0, { type: 'useAbility', target: 'active' });
  s = act(s, 0, { type: 'respond', id: s.prompts[0].id, choices: ['1:active'] });
  assert.equal(s.players[0].prizes.length, 5);
  assert.equal(s.players[1].active, null);
  assert.equal(s.prompts[0].handler, 'promote');

  // Rain Dance attaches extra Water Energy even after manual attachment
  let r = rigged({ a: 'blastoise', b: 'charmander' });
  const w1 = putCard(r, 'energy-water');
  const w2 = putCard(r, 'energy-water');
  r.players[0].hand = [w1, w2];
  r = act(r, 0, { type: 'attachEnergy', uid: w1, target: 'active' });
  r = act(r, 0, { type: 'useAbility', target: 'active' });
  assert.equal(r.players[0].active.energy.length, 2);
});

test('poison and between-turn checkup', () => {
  let s = rigged({ a: 'ivysaur', b: 'charmander' });
  s.players[0].active.energy = [putCard(s, 'energy-grass'), putCard(s, 'energy-grass'), putCard(s, 'energy-grass')];
  s = act(s, 0, { type: 'attack', index: 1 }); // Poison Powder 50 + 10 poison at checkup = 60
  assert.equal(s.players[1].active.damage, 60);
  assert.ok(s.players[1].active.poisoned);
  assert.equal(s.current, 1);
});

test('paralysis blocks attacking for exactly one turn', () => {
  let s = rigged({ a: 'charmander', b: 'charmander' });
  s.players[0].active.special = 'paralyzed';
  s.players[0].active.paraTurn = 2;
  s.players[0].active.energy = [putCard(s, 'energy-fire')];
  assert.match(applyAction(s, 0, { type: 'attack', index: 0 }).error, /Paralyzed/);
  s = act(s, 0, { type: 'endTurn' });
  assert.equal(s.players[0].active.special, null);
});

test('taking the last prize wins', () => {
  let s = rigged({ a: 'pikachu', b: 'squirtle' });
  s.players[0].prizes = s.players[0].prizes.slice(0, 1);
  s.players[0].active.energy = [putCard(s, 'energy-lightning'), putCard(s, 'energy-lightning')];
  s.players[1].bench = [{ ...structuredClone(s.players[1].active), uid: putCard(s, 'lapras') }];
  s = act(s, 0, { type: 'attack', index: 1 });
  assert.equal(s.phase, 'gameover');
  assert.equal(s.winner, 0);
});

test('fuzz: random legal games across all 7 decks terminate cleanly with 60-card conservation', () => {
  const keys = Object.keys(PRESET_DECKS);
  let finished = 0;
  for (let g = 0; g < 49; g++) {
    let s = createGame({
      seed: g * 7919 + 13,
      players: [{ name: 'A', deck: deck(keys[g % keys.length]) }, { name: 'B', deck: deck(keys[(g + 3) % keys.length]) }],
    });
    let r = g + 1;
    const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let step = 0; step < 4000 && s.phase !== 'gameover'; step++) {
      const p = s.prompts.length ? s.prompts[0].player : s.phase === 'setup' ? (s.players[0].setupDone ? 1 : 0) : s.current;
      const acts = legalActions(s, p);
      assert.ok(acts.length, `no legal actions (game ${g}, step ${step})`);
      const attacks = acts.filter((a) => a.type === 'attack');
      const a = attacks.length && rnd() < 0.55 ? attacks[0] : acts[Math.floor(rnd() * acts.length)];
      s = act(s, p, a);
      viewFor(s, 0);
      viewFor(s, 1);
      for (const P of s.players) {
        const total = P.deck.length + P.hand.length + P.discard.length + P.prizes.length
          + [P.active, ...P.bench].filter(Boolean).reduce((n, sl) => n + 1 + sl.stack.length + sl.energy.length, 0);
        assert.equal(total, 60, `card conservation (game ${g})`);
      }
    }
    if (s.phase === 'gameover') finished++;
  }
  assert.ok(finished >= 44, `only ${finished}/49 games finished`);
});
