// Champion-powered Tutor Mode for Pokémon TCG Private Arena.
// Reconstructs a strictly legal information-set state from the player's view,
// asks Champion v5 AI for the best move, and generates plain-English explanations
// of every legal option and why the recommended move is best.
import { CARDS, STAGE_NAMES, isBasicCreature, isCreature, isEnergy, isEvolution, isTrainer, stage2BasicName } from './cards.js';
import { CONDITION_NAMES, MAX_BENCH, applyAction, canPayCost, computeModifiedDamage, energyTypes, legalActions } from './engine.js';
import { chooseAiAction, planBestTurn } from './ai.js';
import { slotThreatProfile } from './value-net.js';

const slotLabel = (s, owner, ref) => {
  const P = s.players[owner];
  const sl = ref === 'active' ? P.active : P.bench[+ref.split(':')[1]];
  if (!sl) return ref;
  const c = CARDS[s.cards[sl.uid]];
  const place = ref === 'active' ? 'Active' : 'Bench';
  return `${c.name} (${place})`;
};

function slotObj(s, owner, ref) {
  const P = s.players[owner];
  return ref === 'active' ? P.active : P.bench[+ref.split(':')[1]] || null;
}

/**
 * Reconstruct an engine-compatible state strictly from a player's sanitized view.
 * Zero hidden information is ever accessed or guessed.
 */
export function viewToSimState(v) {
  const cards = {};
  let dummySeq = 0;
  const mkDummy = (tag, id = 'energy-fire') => {
    const u = `__t_${tag}_${++dummySeq}`;
    cards[u] = id;
    return u;
  };

  const mapSlot = (sl) => {
    if (!sl) return null;
    cards[sl.uid] = sl.id;
    const stack = (sl.stack || []).map((id) => mkDummy('stk', id));
    const energy = (sl.energy || []).map((e) => { cards[e.uid] = e.id; return e.uid; });
    return {
      uid: sl.uid,
      stack,
      energy,
      damage: sl.damage || 0,
      special: sl.special || null,
      poisoned: !!sl.poisoned,
      burned: !!sl.burned,
      playedTurn: sl.playedTurn ?? 0,
      evolvedTurn: sl.evolvedTurn ?? -1,
      abilityTurn: sl.abilityUsed ? v.turn : -1,
      shieldTurn: sl.shielded ? v.turn : -1,
      noAttackTurn: sl.noAttack ? v.turn : -1,
      paraTurn: sl.special === 'paralyzed' ? Math.max(0, v.turn - 1) : -1,
    };
  };

  const myPrompt = (v.prompts || []).find((pr) => pr.mine);

  const players = v.players.map((P, i) => {
    const hand = P.hand
      ? P.hand.map((h) => { cards[h.uid] = h.id; return h.uid; })
      : Array.from({ length: P.handCount || 0 }, () => mkDummy('oh'));
    const discard = (P.discard || []).map((d) => { cards[d.uid] = d.id; return d.uid; });

    // Populate revealed prompt card options into deck if searching deck
    const deck = [];
    if (i === v.you && myPrompt && myPrompt.kind === 'cards' && myPrompt.ctx?.from === 'deck') {
      for (const o of myPrompt.options) {
        cards[o.key] = o.id;
        deck.push(o.key);
      }
    }
    while (deck.length < (P.deckCount || 0)) deck.push(mkDummy('dk'));

    // Also register discard prompt options (if any)
    if (i === v.you && myPrompt && myPrompt.kind === 'cards' && myPrompt.ctx?.from === 'discard') {
      for (const o of myPrompt.options) {
        cards[o.key] = o.id;
        if (!discard.includes(o.key)) discard.push(o.key);
      }
    }

    const prizes = Array.from({ length: P.prizeCount || 0 }, () => mkDummy('pr'));

    let active = mapSlot(P.active);
    let bench = (P.bench || []).map(mapSlot);
    // During setup, opponent's placed Pokémon are face-down (hiddenSetup); use neutral placeholders for simulation.
    if (v.phase === 'setup' && P.hiddenSetup && !active) {
      const mkHidden = () => ({
        uid: mkDummy('hs', 'eevee'), stack: [], energy: [], damage: 0,
        special: null, poisoned: false, burned: false,
        playedTurn: 0, evolvedTurn: -1, abilityTurn: -1, shieldTurn: -1, noAttackTurn: -1, paraTurn: -1,
      });
      active = mkHidden();
      bench = Array.from({ length: P.hiddenSetup.bench || 0 }, mkHidden);
    }

    return {
      name: P.name,
      deck,
      hand,
      discard,
      prizes,
      active,
      bench,
      setupDone: !!P.setupDone,
      mulligans: 0,
    };
  });

  const prompts = (v.prompts || []).map((pr) => {
    if (!pr.mine) return { id: pr.id, player: pr.player, title: pr.title, kind: 'slots', handler: 'promote', min: 1, max: 1, options: [], ctx: {} };
    return {
      id: pr.id,
      player: v.you,
      title: pr.title,
      kind: pr.kind,
      handler: pr.handler,
      min: pr.min,
      max: pr.max,
      ctx: pr.ctx || {},
      options: pr.options.map((o) => {
        if (pr.kind === 'cards') cards[o.key] = o.id;
        return { key: o.key };
      }),
    };
  });

  return {
    v: 2,
    rng: 0x51a7b3c,
    phase: v.phase,
    turn: v.turn,
    current: v.current,
    firstPlayer: v.firstPlayer,
    stage: v.stage || null,
    silent: true,
    flags: { ...v.flags },
    prompts,
    promptSeq: prompts.length ? Math.max(...prompts.map((x) => x.id)) : 0,
    cards,
    uidSeq: 9000 + dummySeq,
    log: [],
    logSeq: 0,
    winner: v.winner ?? null,
    winReason: v.winReason ?? null,
    players,
  };
}

/** Compute plain-English details of an attack against opponent's current Active. */
function describeAttack(s, p, idx) {
  const act = s.players[p].active;
  const opp = s.players[1 - p].active;
  const aCard = CARDS[s.cards[act.uid]];
  const at = aCard.attacks[idx];
  const dCard = opp ? CARDS[s.cards[opp.uid]] : null;

  let base = at.damage || 0;
  for (const f of at.fx) {
    if (f.k === 'bonusPerSelfEnergy') base += f.per * energyTypes(act.energy.map((u) => s.cards[u])).length;
    if (f.k === 'bonusPerDefenderEnergy' && opp) base += f.per * energyTypes(opp.energy.map((u) => s.cards[u])).length;
    if (f.k === 'bonusPerOwnBench') base += f.per * s.players[p].bench.length;
    if (f.k === 'bonusIfStatus' && opp) {
      const has = f.cond === 'poisoned' ? opp.poisoned : f.cond === 'burned' ? opp.burned : opp.special === f.cond;
      if (has) base += f.amount;
    }
  }

  let dmgText = '';
  let isKO = false;
  let winsGame = false;
  if (dCard && base > 0) {
    if (opp.shieldTurn >= s.turn) {
      dmgText = `0 dmg (${dCard.name} is shielded this turn)`;
    } else {
      const mod = computeModifiedDamage(aCard, dCard, base, { wr: true });
      const remHp = Math.max(0, dCard.hp - opp.damage);
      isKO = mod.damage >= remHp && remHp > 0;
      winsGame = isKO && (s.players[p].prizes.length <= 1 || s.players[1 - p].bench.length === 0);
      const noteStr = mod.notes.length ? ` (${mod.notes.join(', ')})` : '';
      dmgText = `${mod.damage}${at.mod === '+' || at.mod === '×' ? at.mod : ''} dmg to ${dCard.name}${noteStr}`;
      if (winsGame) dmgText += ' → 🏆 WINNING KNOCK OUT!';
      else if (isKO) dmgText += ' → 💥 Knock Out (+1 Prize)!';
    }
  } else if (at.mod === '×') {
    dmgText = `Coin-flip attack (${at.text})`;
  } else {
    dmgText = at.text || 'Utility attack';
  }

  const extras = [];
  if (at.text && dCard && base > 0 && at.mod !== '×') extras.push(at.text);
  return {
    title: `Attack: ${at.name} (${aCard.name})`,
    effect: `${dmgText}${extras.length ? ` · ${extras[0]}` : ''} Ends your turn.`,
    isKO,
    winsGame,
  };
}

/** Generate plain-English headline, effect, and reasoning for any main-phase action. */
function describeAction(s, p, a) {
  const P = s.players[p];
  const O = s.players[1 - p];

  switch (a.type) {
    case 'playBasic': {
      const c = CARDS[s.cards[a.uid]];
      return {
        category: 'Play Pokémon',
        title: `Bench ${c.name} (${c.hp} HP)`,
        effect: `Places ${c.name} onto your Bench as backup so it can evolve next turn and prevents losing if your Active is Knocked Out.`,
        reason: `Putting ${c.name} on your Bench gives you backup attackers and lets you evolve it on a future turn.`,
        highlightUid: a.uid,
      };
    }

    case 'evolve': {
      const c = CARDS[s.cards[a.uid]];
      const sl = slotObj(s, p, a.target);
      const prev = CARDS[s.cards[sl.uid]];
      const hasCond = sl.special || sl.poisoned || sl.burned;
      const condNote = hasCond ? ' and cures all Special Conditions!' : '.';
      return {
        category: 'Evolve',
        title: `Evolve ${prev.name} → ${c.name}`,
        effect: `Upgrades ${prev.name} (${prev.hp} HP) into ${c.name} (${c.hp} HP), unlocking stronger attacks${c.ability ? ` + ${c.ability.name} Ability` : ''}${condNote}`,
        reason: `Evolving ${prev.name} into ${c.name} boosts HP from ${prev.hp} to ${c.hp}, unlocks bigger attacks${hasCond ? ', and cures status effects' : ''}.`,
        highlightUid: a.uid,
        highlightRef: a.target,
      };
    }

    case 'attachEnergy': {
      const en = CARDS[s.cards[a.uid]];
      const sl = slotObj(s, p, a.target);
      const targetCard = CARDS[s.cards[sl.uid]];
      const beforeEn = energyTypes(sl.energy.map((u) => s.cards[u]));
      const afterEn = beforeEn.concat(en.provides || []);
      const unlocked = targetCard.attacks.filter((at) => !canPayCost(beforeEn, at.cost) && canPayCost(afterEn, at.cost));
      let unlockNote = '';
      if (unlocked.length) {
        const bestAt = unlocked[unlocked.length - 1];
        unlockNote = ` Unlocks ${bestAt.name} (${bestAt.damage || 0}${bestAt.mod || ''} dmg)${a.target === 'active' && s.turn > 1 ? ' right now!' : '!'}`;
      } else {
        unlockNote = ` Builds up Energy toward ${targetCard.name}'s attacks.`;
      }
      return {
        category: 'Attach Energy (1/turn)',
        title: `Attach ${en.name} → ${slotLabel(s, p, a.target)}`,
        effect: `Uses your 1 Energy attachment for this turn on ${targetCard.name}.${unlockNote}`,
        reason: unlocked.length
          ? `Attaching ${en.name} to ${targetCard.name} immediately unlocks ${unlocked[unlocked.length - 1].name}!`
          : `Charging ${slotLabel(s, p, a.target)} with ${en.name} sets up your strongest attacker for upcoming turns.`,
        highlightUid: a.uid,
        highlightRef: a.target,
      };
    }

    case 'playTrainer': {
      const c = CARDS[s.cards[a.uid]];
      const kindTag = c.sub === 'supporter' ? 'Supporter (1/turn)' : 'Item (unlimited)';
      let why = c.text;
      if (c.id === 'rare-candy') why = 'Skips Stage 1 and evolves your Basic straight into a Stage 2 powerhouse immediately!';
      else if (c.id === 'boss-orders') why = 'Drags a weaker or wounded Benched Pokémon into the Active Spot to claim an easy Knock Out / Prize!';
      else if (c.id === 'professors-research') why = 'Refreshes your hand with 7 brand-new cards (good once you have played your free cards/Energy first).';
      else if (c.id === 'cynthia') why = 'Shuffles your hand back and draws 6 fresh cards without discarding anything valuable.';
      else if (c.id === 'hop') why = 'Free +3 cards with zero downside — gives you more options this turn.';
      else if (c.id === 'poke-ball') why = 'Searches your deck for any Basic Pokémon to build up your Bench.';
      else if (c.id === 'evolution-incense') why = 'Fetches the Evolution card you need straight from your deck!';
      else if (c.id === 'energy-search') why = 'Pulls the exact Basic Energy type your attacker needs right now.';
      else if (c.id === 'switch') why = 'Swaps your Active and Bench for FREE (keeps your Energy and removes Special Conditions).';
      else if (c.id === 'potion' || c.id === 'full-heal' || c.id === 'pokemon-center-lady') why = 'Heals damage / removes status effects to keep your Pokémon alive for another turn!';
      else if (c.id === 'judge') why = 'Resets both hands to 4 cards — great to disrupt a large opponent hand or refresh a stuck hand.';
      return {
        category: c.sub === 'supporter' ? 'Supporter (1/turn)' : 'Item Cards',
        title: `Play ${c.name} (${kindTag})`,
        effect: c.text,
        reason: why,
        highlightUid: a.uid,
      };
    }

    case 'useAbility': {
      const sl = slotObj(s, p, a.target);
      const c = CARDS[s.cards[sl.uid]];
      return {
        category: 'Abilities (Free)',
        title: `Use ${c.name}'s ${c.ability.name}`,
        effect: `${c.ability.text} (Free bonus — does not end your turn!)`,
        reason: `${c.ability.name} gives free value once per turn without ending your turn.`,
        highlightRef: a.target,
      };
    }

    case 'retreat': {
      const act = P.active;
      const actCard = CARDS[s.cards[act.uid]];
      const toCard = CARDS[s.cards[P.bench[a.to].uid]];
      const costStr = actCard.retreat ? `discards ${actCard.retreat} Energy` : 'FREE (0 Energy)';
      return {
        category: 'Retreat (1/turn)',
        title: `Retreat ${actCard.name} → send out ${toCard.name}`,
        effect: `Switches ${actCard.name} to Bench (${costStr}, cures status) and brings ${toCard.name} to the front.`,
        reason: `Switching ${toCard.name} into the Active Spot gives you a stronger attacker or saves ${actCard.name} from being Knocked Out.`,
        highlightRef: 'active',
      };
    }

    case 'attack': {
      const d = describeAttack(s, p, a.index);
      const act = P.active;
      const actCard = CARDS[s.cards[act.uid]];
      const reason = d.winsGame
        ? `Winning move! ${actCard.name}'s ${actCard.attacks[a.index].name} takes the final Knock Out to win the match!`
        : d.isKO
          ? `${actCard.name}'s ${actCard.attacks[a.index].name} scores a Knock Out and earns you a Prize card!`
          : `Best attack available: ${d.effect}`;
      return {
        category: 'Attack (Ends Turn)',
        title: d.title,
        effect: d.effect,
        reason,
        highlightRef: 'active',
      };
    }

    case 'endTurn': {
      const reason = s.turn === 1
        ? 'The player going first cannot attack or play Supporters on Turn 1. End your turn to pass to your opponent.'
        : 'No better plays or attacks are available right now — end your turn so you can draw a new card next turn.';
      return {
        category: 'End Turn',
        title: 'End your turn',
        effect: 'Passes play to your opponent (and triggers Poison/Burn/Sleep checks between turns).',
        reason,
        isEndTurn: true,
      };
    }

    default:
      return { category: 'Action', title: a.type, effect: '', reason: '' };
  }
}

/** Explain a prompt choice in plain English. */
function describePromptChoice(s, p, pr, keys) {
  if (!keys.length) return { title: 'Take nothing', effect: 'Skip taking a card and shuffle your deck.', reason: 'Skipping keeps your deck intact.' };
  if (pr.kind === 'cards') {
    const names = keys.map((k) => CARDS[s.cards[k]]?.name || k);
    let reason = `Adds ${names.join(' & ')} directly to your hand.`;
    const first = CARDS[s.cards[keys[0]]];
    if (first && isEvolution(first)) reason = `Grabs ${first.name} so you can evolve your Pokémon into a stronger stage!`;
    else if (first && isBasicCreature(first)) reason = `Grabs ${first.name} (${first.hp} HP) to strengthen your Bench or evolution line.`;
    else if (first && isEnergy(first)) reason = `Grabs ${names.join(' & ')} so you can power up your attackers!`;
    return { title: `Pick ${names.join(' & ')}`, effect: `Puts ${names.join(' & ')} into your hand.`, reason };
  }
  const key = keys[0];
  const idx = key.indexOf(':');
  const owner = +key.slice(0, idx);
  const ref = key.slice(idx + 1);
  const sl = slotObj(s, owner, ref);
  const c = sl ? CARDS[s.cards[sl.uid]] : null;
  if (!c) return { title: key, effect: '', reason: '' };
  const rem = Math.max(0, c.hp - sl.damage);

  switch (pr.handler) {
    case 'promote':
      return {
        title: `Send out ${c.name} (${rem}/${c.hp} HP)`,
        effect: `Makes ${c.name} your new Active Pokémon.`,
        reason: `${c.name} is your best Active choice right now based on HP, Energy attached, and matchup against your opponent.`,
      };
    case 'gust':
      return {
        title: `Drag in ${c.name} (${rem}/${c.hp} HP)`,
        effect: `Forces opponent's ${c.name} into the Active Spot.`,
        reason: `Dragging ${c.name} into Active gives you the highest-value attack / Knock Out opportunity this turn!`,
      };
    case 'snipe':
    case 'curse': {
      const dmg = pr.ctx?.amount || 10;
      const ko = rem <= dmg;
      return {
        title: `Hit ${c.name} (${rem} HP left)`,
        effect: `Deals ${dmg} damage to ${c.name}${ko ? ' → 💥 Knock Out!' : ''}.`,
        reason: ko ? `Finishes off ${c.name} for an immediate Knock Out & Prize card!` : `Weakens ${c.name} to set up a future Knock Out.`,
      };
    }
    case 'heal':
      return {
        title: `Heal ${c.name} (${sl.damage} dmg)`,
        effect: `Removes up to ${pr.ctx?.amount || 30} damage from ${c.name}.`,
        reason: `Healing ${c.name} keeps your key Pokémon out of Knock Out range!`,
      };
    case 'switchOwn':
      return {
        title: `Switch to ${c.name} (${rem}/${c.hp} HP)`,
        effect: `Moves ${c.name} to Active and sends your current Active safely to Bench.`,
        reason: `${c.name} gives you the strongest board position and attack option in the Active Spot.`,
      };
    case 'rainDance':
      return {
        title: `Attach Water Energy → ${c.name}`,
        effect: `Gives ${c.name} a bonus Water Energy from your hand.`,
        reason: `Accelerating Energy onto ${c.name} powers up your biggest Water attacks faster!`,
      };
    default:
      return {
        title: `Choose ${c.name}`,
        effect: `Selects ${c.name} for ${pr.title}.`,
        reason: `Champion AI rates ${c.name} as the highest-value target here.`,
      };
  }
}

/** Render a short human-readable summary of a planned follow-up action. */
function shortStepName(s, p, a) {
  if (!a) return '';
  if (a.type === 'attachEnergy') return `Attach ${CARDS[s.cards[a.uid]].name} → ${slotLabel(s, p, a.target)}`;
  if (a.type === 'evolve') return `Evolve → ${CARDS[s.cards[a.uid]].name}`;
  if (a.type === 'playBasic') return `Bench ${CARDS[s.cards[a.uid]].name}`;
  if (a.type === 'playTrainer') return `Play ${CARDS[s.cards[a.uid]].name}`;
  if (a.type === 'useAbility') return `Use ${CARDS[s.cards[slotObj(s, p, a.target).uid]].ability?.name || 'Ability'}`;
  if (a.type === 'retreat') return `Retreat → ${CARDS[s.cards[s.players[p].bench[a.to].uid]].name}`;
  if (a.type === 'attack') return `${CARDS[s.cards[s.players[p].active.uid]].attacks[a.index].name}`;
  if (a.type === 'endTurn') return 'End Turn';
  return a.type;
}

/** Build a step-by-step combo summary by simulating the planned sequence on a scratch copy. */
function describeComboPlan(sim, p, plan) {
  if (!plan || plan.length <= 1) return null;
  let cur = sim;
  const labels = [];
  for (let i = 0; i < plan.length; i++) {
    const step = plan[i];
    if (step.type === 'endTurn' && i === plan.length - 1) break;
    labels.push(shortStepName(cur, p, step));
    const r = applyAction(cur, p, step);
    if (!r.ok || r.state.prompts.length || r.state.phase === 'gameover') {
      if (r.ok && r.state.phase === 'gameover' && r.state.winner === p) labels.push('🏆 WIN!');
      break;
    }
    cur = r.state;
  }
  return labels.length > 1 ? labels.join(' → ') : null;
}

/** Main Tutor entry point: analyzes the player's live view with Champion AI. */
export function getTutorAdvice(view) {
  if (!view || view.phase === 'gameover') return null;

  const p = view.you;
  const P = view.players[p];

  // ── 1. Setup Phase ──
  if (view.phase === 'setup') {
    if (P.setupDone) {
      return {
        phaseLabel: 'Setup',
        phaseExplain: 'You are ready! Waiting for your opponent to place their opening Pokémon.',
        best: null,
        options: [],
      };
    }
    const sim = viewToSimState(view);
    const bestAct = chooseAiAction(sim, p, 'hard');
    const actCard = CARDS[sim.cards[bestAct.active]];
    const benchNames = (bestAct.bench || []).map((u) => CARDS[sim.cards[u]].name);
    const basics = P.hand.filter((h) => isBasicCreature(CARDS[h.id]));

    return {
      phaseLabel: 'Setup Phase',
      phaseExplain: 'Choose 1 Basic Pokémon for the Active Spot (front) and put your extra Basics on the Bench (backup). If you ever run out of Pokémon in play, you lose!',
      best: {
        action: bestAct,
        headline: `Start ${actCard.name} Active${benchNames.length ? ` + Bench ${benchNames.join(', ')}` : ''}`,
        reason: `${actCard.name} (${actCard.hp} HP, retreat ${actCard.retreat}) is your sturdiest opening Active.${benchNames.length ? ` Putting ${benchNames.join(', ')} on the Bench protects your backups and lets them evolve on Turn 2!` : ''}`,
        highlightUid: bestAct.active,
        isSetup: true,
      },
      options: basics.map((h) => {
        const c = CARDS[h.id];
        return {
          category: 'Basic Pokémon in Hand',
          title: `${c.name} (${c.hp} HP · Retreat ${c.retreat})`,
          effect: `Can be placed as your Active Pokémon or on your Bench.`,
          isBest: h.uid === bestAct.active,
          uid: h.uid,
        };
      }),
    };
  }

  // ── 2. Prompt Choice Phase ──
  const myPrompt = (view.prompts || []).find((pr) => pr.mine);
  if (myPrompt) {
    const sim = viewToSimState(view);
    const bestAct = chooseAiAction(sim, p, 'hard');
    const bestKeys = bestAct?.choices || [];
    const bestDesc = describePromptChoice(sim, p, myPrompt, bestKeys);

    const seenOpt = new Set();
    const options = [];
    for (const o of myPrompt.options) {
      const dedupeKey = myPrompt.kind === 'cards' ? o.id : o.key;
      if (seenOpt.has(dedupeKey) && !bestKeys.includes(o.key)) continue;
      seenOpt.add(dedupeKey);
      const d = describePromptChoice(sim, p, myPrompt, [o.key]);
      options.push({
        category: 'Your Choices',
        title: d.title,
        effect: d.effect,
        isBest: bestKeys.includes(o.key),
        action: { type: 'respond', id: myPrompt.id, choices: [o.key] },
      });
    }

    return {
      phaseLabel: 'Decision Required',
      phaseExplain: myPrompt.title,
      best: {
        action: bestAct,
        headline: bestDesc.title,
        reason: bestDesc.reason,
        highlightPromptKeys: bestKeys,
      },
      options,
    };
  }

  // ── 3. Waiting on Opponent ──
  if (view.current !== p || view.prompts.length || view.stage) {
    return {
      phaseLabel: `${view.players[1 - p].name}'s Turn`,
      phaseExplain: 'Your opponent is taking their turn. Watch which Pokémon they attach Energy to and whether your Active has a Weakness (×2) to them!',
      best: null,
      options: [],
    };
  }

  // ── 4. Your Main Turn! ──
  const sim = viewToSimState(view);
  const planned = planBestTurn(sim, p, 'hard');
  const bestAct = planned.action;
  const bestDesc = bestAct ? describeAction(sim, p, bestAct) : null;
  if (bestDesc && planned.plan?.length > 1) {
    const comboText = describeComboPlan(sim, p, planned.plan);
    if (comboText) {
      bestDesc.reason = `${planned.isLethal ? '🏆 Winning combo! ' : 'Combo plan: '}${comboText}.`;
    }
  }

  const legal = legalActions(sim, p);
  const seenSig = new Set();
  const options = [];

  const actionSig = (a) => {
    if (a.type === 'playBasic' || a.type === 'playTrainer') return `${a.type}:${sim.cards[a.uid]}`;
    if (a.type === 'evolve' || a.type === 'attachEnergy') return `${a.type}:${sim.cards[a.uid]}:${a.target}`;
    return JSON.stringify(a);
  };
  const bestSig = bestAct ? actionSig(bestAct) : '';

  for (const a of legal) {
    const sig = actionSig(a);
    const isBest = sig === bestSig;
    if (seenSig.has(sig) && !isBest) continue;
    seenSig.add(sig);
    const d = describeAction(sim, p, a);
    options.push({ ...d, isBest, action: a });
  }
  // Put Champion's best move first
  options.sort((a, b) => (b.isBest ? 1 : 0) - (a.isBest ? 1 : 0));

  const turnExplain = view.turn === 1
    ? 'Turn 1 (Going First): You can bench Basics, attach 1 Energy, and play Item cards — you cannot play Supporters or attack on Turn 1.'
    : 'Your Turn: Play Basics, Evolve, attach 1 Energy, use Items/1 Supporter/Abilities, Retreat if needed, then tap your Active Pokémon to Attack (which ends your turn).';

  return {
    phaseLabel: `Turn ${view.turn} · Your Turn`,
    phaseExplain: turnExplain,
    best: bestDesc ? { ...bestDesc, action: bestAct, headline: bestDesc.title } : null,
    options,
  };
}

/** Generate a short per-card coach tip when inspecting a card in hand during Tutor Mode. */
export function getHandCardTip(view, uid, advice) {
  if (!view || !advice) return null;
  if (advice.best?.highlightUid === uid) {
    return { isBest: true, text: `★ Champion AI recommends this move! ${advice.best.reason}` };
  }
  const match = advice.options.find((o) => o.action?.uid === uid);
  if (match) return { isBest: false, text: match.effect };
  return null;
}
