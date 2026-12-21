import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESET_DECKS, expandDeck } from '../shared/cards.js';
import { applyAction, createGame, viewFor } from '../shared/engine.js';
import { getTutorAdvice } from '../shared/tutor.js';

const deck = (k) => expandDeck(PRESET_DECKS[k].cards);

test('Tutor Mode recommends legal moves with plain-English explanations across full games using ONLY sanitized player views', () => {
  const keys = Object.keys(PRESET_DECKS);
  for (let g = 0; g < 6; g++) {
    let s = createGame({
      seed: 333 + g * 41,
      players: [{ name: 'Learner', deck: deck(keys[g % keys.length]) }, { name: 'Bro', deck: deck(keys[(g + 2) % keys.length]) }],
      silent: true,
    });

    let sawSetup = false, sawTurn = false, sawPrompt = false, sawOppWait = false;

    for (let step = 0; step < 900 && s.phase !== 'gameover'; step++) {
      const p = s.prompts.length ? s.prompts[0].player : s.phase === 'setup' ? (s.players[0].setupDone ? 1 : 0) : s.current;
      const view = viewFor(s, p);
      const advice = getTutorAdvice(view);

      assert.ok(advice, `Tutor returned null on step ${step}`);
      assert.ok(advice.phaseLabel && advice.phaseExplain, 'Tutor should explain the current phase');
      assert.ok(advice.best && advice.best.action, `Tutor should recommend a best move (phase=${view.phase})`);
      assert.ok(advice.best.headline && advice.best.reason, 'Tutor should include headline + plain-English reason');

      if (view.phase === 'setup') sawSetup = true;
      else if (view.prompts.some((x) => x.mine)) sawPrompt = true;
      else sawTurn = true;

      // Also verify waiting-player advice never crashes
      const oppView = viewFor(s, 1 - p);
      const oppAdvice = getTutorAdvice(oppView);
      if (oppAdvice && !oppAdvice.best) sawOppWait = true;

      // Every listed option with an action must be legal on the real game state!
      for (const opt of advice.options) {
        assert.ok(opt.title && opt.effect, 'Every Tutor option should explain what it does');
        if (opt.action) {
          const check = applyAction(s, p, opt.action);
          assert.ok(check.ok, `Tutor listed illegal option: ${check.error} (${JSON.stringify(opt.action)})`);
        }
      }

      // Applying Champion Tutor's recommended move must succeed on the real authoritative state!
      const r = applyAction(s, p, advice.best.action);
      assert.ok(r.ok, `Tutor best move illegal: ${r.error} (${JSON.stringify(advice.best.action)})`);
      s = r.state;
    }

    assert.equal(s.phase, 'gameover', `Game ${g} played by Tutor should terminate cleanly`);
    assert.ok(sawSetup && sawTurn && sawPrompt && sawOppWait, 'Should exercise setup, main turn, prompt, and opponent wait');
  }
});

test('Tutor Mode recommends and explains a 3-step winning combo (Attach -> Retreat -> Lethal KO)', () => {
  let s = structuredClone(createGame({
    seed: 19,
    players: [{ name: 'Learner', deck: deck('pikachu') }, { name: 'Bro', deck: deck('blastoise') }],
  }));
  const put = (id) => { const uid = `t${++s.uidSeq}`; s.cards[uid] = id; return uid; };
  for (const p of [0, 1]) {
    s.players[p].setupDone = true;
    s.players[p].hand = [];
    s.players[p].bench = [];
  }
  s.phase = 'playing';
  s.turn = 5;
  s.current = 0;
  s.players[0].prizes = s.players[0].prizes.slice(0, 1);
  s.players[0].active = {
    uid: put('scyther'), stack: [], energy: [], damage: 0,
    special: null, poisoned: false, burned: false,
    playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
  };
  s.players[0].bench = [{
    uid: put('pikachu'), stack: [], energy: [put('energy-lightning')], damage: 0,
    special: null, poisoned: false, burned: false,
    playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
  }];
  const en = put('energy-lightning');
  s.players[0].hand = [en];
  s.players[1].active = {
    uid: put('squirtle'), stack: [], energy: [], damage: 0,
    special: null, poisoned: false, burned: false,
    playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
  };
  s.players[1].bench = [{
    uid: put('lapras'), stack: [], energy: [], damage: 0,
    special: null, poisoned: false, burned: false,
    playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
  }];

  const advice = getTutorAdvice(viewFor(s, 0));
  assert.ok(['attachEnergy', 'retreat'].includes(advice.best.action.type), `Expected winning combo starter, got ${advice.best.action.type}`);
  assert.match(advice.best.reason, /Winning combo/i, 'Tutor should call out the multi-step winning combo');
  assert.match(advice.best.reason, /→/, 'Tutor should show the chained combo steps');

  // Follow Tutor's step-by-step recommendations and verify it wins this exact turn!
  for (let i = 0; i < 6 && s.phase !== 'gameover' && s.current === 0; i++) {
    const stepAdvice = getTutorAdvice(viewFor(s, 0));
    const r = applyAction(s, 0, stepAdvice.best.action);
    assert.ok(r.ok, r.error);
    s = r.state;
  }
  assert.equal(s.phase, 'gameover', 'Following Tutor recommendations should win the game this turn');
  assert.equal(s.winner, 0);
});
