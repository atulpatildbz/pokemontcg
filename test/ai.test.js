import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARDS, PRESET_DECKS, expandDeck } from '../shared/cards.js';
import { applyAction, createGame } from '../shared/engine.js';
import { chooseAiAction } from '../shared/ai.js';
import { AI_WEIGHTS } from '../shared/ai-weights.js';
import { HIDDEN_SIZE, NUM_FEATURES, NUM_TAC_WEIGHTS, evaluateState, evaluateWinValue, unpackNet } from '../shared/value-net.js';

const deck = (k) => expandDeck(PRESET_DECKS[k].cards);

function putCard(s, id) {
  const uid = `a${++s.uidSeq}`;
  s.cards[uid] = id;
  return uid;
}

function rigged({ a = 'charmander', b = 'squirtle', turn = 3 } = {}) {
  const s = structuredClone(createGame({ seed: 7, players: [{ name: 'AI', deck: deck('charizard') }, { name: 'Opp', deck: deck('blastoise') }] }));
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

test('Hard AI uses Rare Candy to jump directly to Stage 2', () => {
  const s = rigged({ a: 'charmander', b: 'bulbasaur', turn: 3 });
  const candy = putCard(s, 'rare-candy');
  const zard = putCard(s, 'charizard');
  s.players[0].hand = [candy, zard];
  const a = chooseAiAction(s, 0, 'hard');
  assert.equal(a.type, 'playTrainer');
  assert.equal(a.uid, candy);
});

test('Hard AI plays Boss\'s Orders to snipe a KO on a Benched Pokémon', () => {
  const s = rigged({ a: 'raichu', b: 'snorlax', turn: 5 });
  s.players[0].active.energy = [putCard(s, 'energy-lightning'), putCard(s, 'energy-lightning'), putCard(s, 'energy-lightning')];
  // Snorlax has 140 HP + Thick Fat (-20), so Thunderbolt (120-20=100) does NOT KO Snorlax,
  // but Benched Squirtle (70 HP, weak to Lightning) IS a guaranteed KO!
  s.players[1].bench = [{
    uid: putCard(s, 'squirtle'), stack: [], energy: [], damage: 0,
    special: null, poisoned: false, burned: false,
    playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
  }];
  const boss = putCard(s, 'boss-orders');
  s.players[0].hand = [boss];
  const a = chooseAiAction(s, 0, 'hard');
  assert.equal(a.type, 'playTrainer');
  assert.equal(a.uid, boss);
  const r = applyAction(s, 0, a);
  assert.ok(r.ok);
  const pick = chooseAiAction(r.state, 0, 'hard');
  assert.equal(pick.type, 'respond');
  assert.deepEqual(pick.choices, ['1:bench:0']);
});

test('AI plays complete games cleanly at all 3 difficulties across all 7 decks', () => {
  const keys = Object.keys(PRESET_DECKS);
  const diffs = ['easy', 'medium', 'hard'];
  for (let i = 0; i < 14; i++) {
    const d0 = keys[i % keys.length];
    const d1 = keys[(i + 1) % keys.length];
    let s = createGame({
      seed: 500 + i * 97,
      players: [{ name: 'AI0', deck: deck(d0) }, { name: 'AI1', deck: deck(d1) }],
    });
    let steps = 0;
    while (s.phase !== 'gameover' && steps < 1200) {
      const p = s.prompts.length ? s.prompts[0].player : s.phase === 'setup' ? (s.players[0].setupDone ? 1 : 0) : s.current;
      const diff = diffs[(i + p) % diffs.length];
      const a = chooseAiAction(s, p, diff);
      assert.ok(a, `AI returned null action (game ${i}, step ${steps})`);
      const r = applyAction(s, p, a);
      assert.ok(r.ok, `AI illegal action: ${r.error}`);
      s = r.state;
      steps++;
      for (const P of s.players) {
        const total = P.deck.length + P.hand.length + P.discard.length + P.prizes.length
          + [P.active, ...P.bench].filter(Boolean).reduce((n, sl) => n + 1 + sl.stack.length + sl.energy.length, 0);
        assert.equal(total, 60);
      }
    }
    assert.equal(s.phase, 'gameover', `AI game ${i} (${d0} vs ${d1}) did not finish in 1200 steps`);
  }
});

test('trained hybrid neural weights are valid and evaluate game states cleanly', () => {
  assert.ok(AI_WEIGHTS.trainedGames >= 1000, 'weights should come from self-play training');
  for (const tier of ['easy', 'medium', 'hard']) {
    const net = unpackNet(AI_WEIGHTS[tier]);
    assert.equal(net.tac.length, NUM_TAC_WEIGHTS);
    assert.ok(Array.from(net.tac).every((w) => w > 0), `${tier} tactical weights must stay strictly positive`);
    assert.equal(net.w1.length, NUM_FEATURES * HIDDEN_SIZE);
    assert.equal(net.b1.length, HIDDEN_SIZE);
    assert.equal(net.w2.length, HIDDEN_SIZE);
    assert.equal(net.resScale.length, 1);
    const s = rigged({ a: 'charizard', b: 'squirtle', turn: 5 });
    const raw = evaluateState(s, 0, net);
    const prob = evaluateWinValue(s, 0, net);
    assert.ok(Number.isFinite(raw));
    assert.ok(Number.isFinite(prob) && prob >= -1 && prob <= 1);
  }
});

test('Medium and Hard AI play Cynthia on a dead 6-card hand with no Energy', () => {
  for (const diff of ['medium', 'hard']) {
    const s = rigged({ a: 'charmander', b: 'squirtle', turn: 4 });
    const cynthia = putCard(s, 'cynthia');
    // 6 cards in hand, none immediately useful (Stage 1/2 evolutions for missing Basics + Potion on full-HP Active)
    s.players[0].hand = [
      cynthia,
      putCard(s, 'blastoise'),
      putCard(s, 'venusaur'),
      putCard(s, 'dragonite'),
      putCard(s, 'potion'),
      putCard(s, 'potion'),
    ];
    const a = chooseAiAction(s, 0, diff);
    assert.equal(a.type, 'playTrainer', `${diff} should play Cynthia to unbrick a dead hand`);
    assert.equal(a.uid, cynthia);
  }
});

test('Medium and Hard AI attach Energy before playing Professor\'s Research', () => {
  for (const diff of ['medium', 'hard']) {
    const s = rigged({ a: 'charmander', b: 'bulbasaur', turn: 4 });
    const fire = putCard(s, 'energy-fire');
    const prof = putCard(s, 'professors-research');
    s.players[0].hand = [prof, fire];
    const a = chooseAiAction(s, 0, diff);
    assert.equal(a.type, 'attachEnergy', `${diff} should attach Energy before discarding hand to Professor's Research`);
    assert.equal(a.uid, fire);
  }
});

test('Medium and Hard AI take Charizard Fire Spin KO instead of stalling', () => {
  for (const diff of ['medium', 'hard']) {
    const s = rigged({ a: 'charizard', b: 'raichu', turn: 6 });
    s.players[0].active.energy = [
      putCard(s, 'energy-fire'), putCard(s, 'energy-fire'),
      putCard(s, 'energy-fire'), putCard(s, 'energy-fire'),
    ];
    s.players[1].bench = [{
      uid: putCard(s, 'pikachu'), stack: [], energy: [], damage: 0,
      special: null, poisoned: false, burned: false,
      playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
    }];
    const a = chooseAiAction(s, 0, diff);
    assert.equal(a.type, 'attack', `${diff} should KO Raichu with Fire Spin instead of passing`);
    assert.equal(a.index, 0);
  }
});

test('Medium and Hard AI choose guaranteed Ice Beam KO over Sing', () => {
  for (const diff of ['medium', 'hard']) {
    const s = rigged({ a: 'lapras', b: 'mew', turn: 6 });
    s.players[0].active.energy = [
      putCard(s, 'energy-water'), putCard(s, 'energy-water'), putCard(s, 'energy-water'),
    ];
    s.players[1].active.damage = 20; // Mew has 80 HP -> 60 HP remaining; Ice Beam deals 60 (guaranteed KO), Sing deals 0
    s.players[1].bench = [{
      uid: putCard(s, 'abra'), stack: [], energy: [], damage: 0,
      special: null, poisoned: false, burned: false,
      playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
    }];
    const a = chooseAiAction(s, 0, diff);
    assert.equal(a.type, 'attack', `${diff} should attack for guaranteed KO`);
    assert.equal(a.index, 1, `${diff} should pick Ice Beam (index 1) over Sing (index 0)`);
  }
});

test('Champion (Hard) discovers a multi-step Lethal Combo (Attach Energy -> Retreat -> KO for last Prize)', () => {
  // Active Scyther (0 retreat, 0 energy) cannot KO Squirtle (70 HP).
  // Benched Pikachu has 1 Lightning Energy; hand has 1 Lightning Energy.
  // Winning combo: Attach Lightning Energy to Bench Pikachu -> Free Retreat Scyther -> Thunder Jolt (40 x2 = 80) -> Last Prize Win!
  let s = rigged({ a: 'scyther', b: 'squirtle', turn: 5 });
  s.players[0].prizes = s.players[0].prizes.slice(0, 1);
  s.players[0].bench = [{
    uid: putCard(s, 'pikachu'), stack: [], energy: [putCard(s, 'energy-lightning')], damage: 0,
    special: null, poisoned: false, burned: false,
    playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
  }];
  s.players[0].hand = [putCard(s, 'energy-lightning')];
  s.players[1].bench = [{
    uid: putCard(s, 'lapras'), stack: [], energy: [], damage: 0,
    special: null, poisoned: false, burned: false,
    playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
  }];

  // Execute Champion's turn step-by-step and confirm it wins THIS turn!
  for (let i = 0; i < 6 && s.phase !== 'gameover' && s.current === 0; i++) {
    const a = chooseAiAction(s, 0, 'hard');
    const r = applyAction(s, 0, a);
    assert.ok(r.ok, r.error);
    s = r.state;
  }
  assert.equal(s.phase, 'gameover', 'Champion should execute the 3-step lethal combo this turn');
  assert.equal(s.winner, 0);
});
