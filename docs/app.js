import {
  CARDS, CARD_LIST, PRESET_DECKS, TYPE_INFO, TYPES, STAGE_NAMES, DECK_SIZE,
  validateDeck, isBasicCreature, isCreature, isEnergy, isTrainer, stage2BasicName,
} from './shared/cards.js';
import { cardArt, typeIcon, CARD_BACK } from './shared/art.js';
import { canPayCost, computeModifiedDamage, energyTypes, energyValue, CONDITION_NAMES, MAX_BENCH } from './shared/engine.js';
import { AI_DIFFICULTIES } from './shared/ai.js';
import { getHandCardTip, getTutorAdvice } from './shared/tutor.js';
import { createTransport } from './transport.js';

// ───────────────────────────── state ─────────────────────────────
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const queryRoom = new URLSearchParams(location.search).get('room');
const pathRoom = /^\/room\/([A-Za-z]{4})/.exec(location.pathname)?.[1];
const initialRoomCode = (queryRoom || pathRoom || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

function baseAppUrl() {
  const cleanPath = location.pathname.replace(/\/room\/[A-Za-z]{4}\/?$/, '/');
  return `${location.origin}${cleanPath}`;
}

function roomShareUrl(code) {
  return `${baseAppUrl()}?room=${code}`;
}

const S = {
  connected: false, everConnected: false, staticMode: false,
  screen: 'home',
  mode: initialRoomCode ? 'friend' : store.get('ptcg-mode', 'ai'),
  name: store.get('ptcg-name', store.get('cb-name', '')),
  deckChoice: store.get('ptcg-deck', { preset: 'charizard' }),
  aiDifficulty: store.get('ptcg-ai-diff', 'medium'),
  aiDeck: store.get('ptcg-ai-deck', 'random'),
  customDecks: store.get('ptcg-decks', []),
  session: store.get('ptcg-session', null),
  joinCode: initialRoomCode,
  roomPin: '',
  joinPin: '',
  needJoinPin: false,
  password: store.get('ptcg-pass', ''),
  passwordRequired: false,
  lanUrl: null,
  muted: store.get('ptcg-muted', false),
  tutor: store.get('ptcg-tutor', false),
  room: null, view: null,
  ui: { setup: { active: null, bench: [] }, target: null, overlay: null, chatUnread: 0, builder: null, rematchPicking: false },
  chat: [],
  lastLogId: 0,
  prevDamage: new Map(),
  hits: new Set(),
};

// Migrate invalid saved deck preset cleanly
if (S.deckChoice?.preset && !PRESET_DECKS[S.deckChoice.preset]) {
  S.deckChoice = { preset: 'charizard' };
}

const app = document.getElementById('app');
const overlayRoot = document.getElementById('overlay-root');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ───────────────────────────── synthesized SFX (Web Audio API) ─────────────────────────────
let audioCtx = null;
function playTone(freq, dur, type = 'sine', vol = 0.08, delay = 0) {
  if (S.muted) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t0 = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  } catch { /* audio blocked */ }
}

function sfx(kind) {
  if (S.muted) return;
  switch (kind) {
    case 'turn': playTone(523, 0.12, 'triangle', 0.07, 0); playTone(659, 0.16, 'triangle', 0.07, 0.09); break;
    case 'attack': playTone(220, 0.14, 'sawtooth', 0.07, 0); playTone(140, 0.18, 'square', 0.06, 0.06); break;
    case 'ko': playTone(300, 0.14, 'sawtooth', 0.08, 0); playTone(190, 0.18, 'sawtooth', 0.08, 0.1); playTone(110, 0.3, 'triangle', 0.09, 0.22); break;
    case 'evolve': playTone(440, 0.1, 'triangle', 0.07, 0); playTone(554, 0.1, 'triangle', 0.07, 0.08); playTone(659, 0.12, 'triangle', 0.07, 0.16); playTone(880, 0.22, 'sine', 0.08, 0.24); break;
    case 'heal': playTone(587, 0.12, 'sine', 0.06, 0); playTone(784, 0.18, 'sine', 0.06, 0.1); break;
    case 'coin': playTone(980, 0.08, 'sine', 0.05, 0); playTone(1320, 0.12, 'sine', 0.05, 0.07); break;
    case 'trainer': playTone(494, 0.09, 'triangle', 0.05, 0); playTone(622, 0.12, 'triangle', 0.05, 0.07); break;
    case 'win': playTone(523, 0.12, 'triangle', 0.08, 0); playTone(659, 0.12, 'triangle', 0.08, 0.11); playTone(784, 0.14, 'triangle', 0.08, 0.22); playTone(1046, 0.35, 'triangle', 0.09, 0.34); break;
    default:
  }
}

// ───────────────────────────── networking / transport ─────────────────────────────
const transport = createTransport({
  onMessage,
  onStatus: ({ connected }) => {
    S.connected = connected;
    if (connected) S.everConnected = true;
    render();
  },
  onConfig: (c) => {
    S.passwordRequired = !!c.passwordRequired;
    S.lanUrl = c.lanUrl || null;
    S.staticMode = !!c.staticMode;
    render();
  },
});

function send(msg) {
  transport.send(msg);
}

function act(action) {
  S.ui.target = null;
  send({ t: 'action', action });
}

function onMessage(msg) {
  switch (msg.t) {
    case 'joined': {
      S.session = { code: msg.code, token: msg.token, seat: msg.seat, p2p: S.staticMode };
      store.set('ptcg-session', S.session);
      const targetUrl = roomShareUrl(msg.code);
      if (location.href !== targetUrl) history.replaceState(null, '', targetUrl);
      S.needJoinPin = false;
      break;
    }
    case 'rejoinFailed':
      S.session = null;
      store.del('ptcg-session');
      S.screen = 'home';
      render();
      break;
    case 'room': {
      const wasGame = !!S.view;
      const prevPhase = S.view?.phase;
      S.room = msg.room;
      S.view = msg.view;
      if (msg.view) {
        if (prevPhase === 'gameover' && msg.view.phase === 'setup') { S.lastLogId = 0; S.prevDamage.clear(); S.ui.rematchPicking = false; }
        if (msg.view.phase !== 'setup') S.ui.setup = { active: null, bench: [] };
        if (msg.view.phase === 'setup' && !wasGame) S.ui.setup = { active: null, bench: [] };
        processEvents(msg.view, wasGame);
        if (S.screen !== 'game') S.screen = 'game';
        if (S.ui.overlay?.type === 'prompt' && !msg.view.prompts.some((p) => p.mine)) S.ui.overlay = null;
      } else if (S.screen !== 'builder') S.screen = 'lobby';
      render();
      break;
    }
    case 'error':
      if (msg.needPin) { S.needJoinPin = true; render(); }
      toast(msg.msg, 'error');
      break;
    case 'actionError':
      toast(msg.msg, 'error');
      render();
      break;
    case 'chat':
      S.chat.push(msg);
      if (S.chat.length > 100) S.chat.shift();
      if (msg.seat !== S.session?.seat) {
        if (S.ui.overlay?.type !== 'chat') { S.ui.chatUnread++; toast(`💬 ${msg.from}: ${msg.text}`, 'chat'); }
      }
      render();
      break;
    default:
  }
}

// ───────────────────────────── events / animations ─────────────────────────────
const coinQueue = [];
let coinBusy = false;

function processEvents(v, animate) {
  const fresh = v.log.filter((e) => e.id > S.lastLogId);
  const maxId = v.log.length ? v.log[v.log.length - 1].id : 0;
  const dmg = new Map();
  for (const P of v.players) for (const sl of [P.active, ...P.bench]) if (sl) dmg.set(sl.uid, sl.damage);
  S.hits = new Set();
  if (animate) for (const [uid, d] of dmg) if (S.prevDamage.has(uid) && d > S.prevDamage.get(uid)) S.hits.add(uid);
  S.prevDamage = dmg;
  if (!animate || S.lastLogId === 0) { S.lastLogId = maxId; return; }
  S.lastLogId = maxId;
  for (const e of fresh) {
    if (e.kind === 'coin') { coinQueue.push(e); sfx('coin'); }
    else if (e.kind === 'win') { toast(e.text, 'win'); sfx('win'); }
    else if (e.kind === 'ko') { toast(e.text, 'ko'); sfx('ko'); }
    else if (e.kind === 'evolve') { toast(e.text, 'evolve'); sfx('evolve'); }
    else if (e.kind === 'attack') { toast(e.text, 'attack'); sfx('attack'); }
    else if (e.kind === 'heal') { sfx('heal'); }
    else if (e.kind === 'trainer') { toast(e.text, 'trainer'); sfx('trainer'); }
    else if (['prize', 'status'].includes(e.kind)) toast(e.text, e.kind);
    else if (e.kind === 'turn' && e.player === v.you) { toast('Your turn!', 'attack'); sfx('turn'); }
  }
  runCoins();
  if (fresh.some((e) => e.kind === 'turn' && e.player === v.you)) navigator.vibrate?.(50);
}

function runCoins() {
  if (coinBusy || !coinQueue.length) return;
  coinBusy = true;
  const e = coinQueue.shift();
  const el = document.createElement('div');
  el.className = 'coin-overlay';
  const label = e.text.replace(/ — (Heads!|Tails\.)$/, '');
  el.innerHTML = `<div class="coin-box"><div class="coin ${e.heads ? '' : 't'}"><div class="face heads">★</div><div class="face tails">✕</div></div>
    <div class="coin-label">${esc(label)}</div><div class="coin-result" style="visibility:hidden">${e.heads ? 'HEADS' : 'TAILS'}</div></div>`;
  document.body.appendChild(el);
  setTimeout(() => { el.querySelector('.coin-result').style.visibility = 'visible'; }, 900);
  setTimeout(() => { el.remove(); coinBusy = false; runCoins(); }, 1550);
}

function toast(text, kind = 'info') {
  const box = document.getElementById('toasts');
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = text;
  box.appendChild(t);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, kind === 'error' ? 3200 : 2500);
}

// ───────────────────────────── card rendering ─────────────────────────────
const typeVars = (c) => {
  if (c.kind === 'trainer') return '';
  const t = TYPE_INFO[c.type] || TYPE_INFO.colorless;
  return `--tc:${t.color};--tl:${t.light};--td:${t.dark}`;
};
const costIcons = (cost) => cost.map((t) => typeIcon(t)).join('');
const COND_SHORT = { asleep: 'SLEEP', paralyzed: 'PARA', confused: 'CONF', poisoned: 'POISON', burned: 'BURN' };

function cardFull(id) {
  const c = CARDS[id];
  if (c.kind === 'energy') {
    return `<div class="card k-energy" style="${typeVars(c)}"><div class="c-top"><span class="c-name">${esc(c.name)}</span>${typeIcon(c.type)}</div>
      <div class="c-art">${cardArt(c)}</div><div class="c-body">${c.basic ? 'Basic Energy' : esc(c.text || 'Special Energy')}</div></div>`;
  }
  if (c.kind === 'trainer') {
    return `<div class="card k-trainer ${c.sub}"><div class="c-top"><span class="c-banner">Trainer · ${c.sub === 'supporter' ? 'Supporter' : 'Item'}</span></div>
      <div class="c-top" style="padding-top:0"><span class="c-name">${esc(c.name)}</span></div>
      <div class="c-art">${cardArt(c)}</div>
      <div class="c-body"><div>${esc(c.text)}</div>
      <div class="c-rule">${c.sub === 'supporter' ? 'You may play only 1 Supporter card during your turn.' : 'You may play any number of Item cards during your turn.'}</div></div></div>`;
  }
  const ab = c.ability ? `<div class="c-ability"><span class="tag">Ability</span><b>${esc(c.ability.name)}</b><p class="c-text">${esc(c.ability.text)}</p></div>` : '';
  const pa = c.passive ? `<div class="c-ability"><span class="tag passive">Trait</span><b>${esc(c.passive.name)}</b><p class="c-text">${esc(c.passive.text)}</p></div>` : '';
  const atks = c.attacks.map((a) => `<div><div class="c-atk"><div class="c-cost">${costIcons(a.cost)}</div><div class="c-atk-name">${esc(a.name)}</div><div class="c-dmg">${a.damage || a.mod ? `${a.damage}${a.mod}` : ''}</div></div>${a.text ? `<p class="c-text">${esc(a.text)}</p>` : ''}</div>`).join('');
  const dexTag = c.dex ? `<span class="c-dex">#${String(c.dex).padStart(3, '0')}${c.genus ? ` · ${esc(c.genus)}` : ''}</span>` : '';
  const darkCls = c.type === 'darkness' ? 'darkness-text' : '';
  return `<div class="card k-creature ${c.holo ? 'holo' : ''} ${darkCls}" style="${typeVars(c)}">
    <div class="c-top"><span class="c-stage">${STAGE_NAMES[c.stage]}</span><span class="c-name">${esc(c.name)}</span><span class="c-hp"><small>HP</small>${c.hp}</span>${typeIcon(c.type)}</div>
    <div class="c-art">${cardArt(c)}${dexTag}</div>
    ${c.evolvesFrom ? `<div class="c-evo">Evolves from ${esc(c.evolvesFrom)}</div>` : ''}
    <div class="c-body">${ab}${pa}${atks}</div>
    <div class="c-foot"><span>weak ${c.weakness ? `${typeIcon(c.weakness)}×2` : '—'}</span><span>resist ${c.resistance ? `${typeIcon(c.resistance)}−30` : '—'}</span><span>retreat ${c.retreat ? costIcons(Array(c.retreat).fill('colorless')) : '0'}</span></div>
    <div class="c-flavor">${esc(c.flavor || '')}</div></div>`;
}

function cardMini(id, { hp = null } = {}) {
  const c = CARDS[id];
  const k = `k-${c.kind}${c.sub ? ` ${c.sub}` : ''}${c.holo ? ' holo' : ''}`;
  let sub = '';
  let corner = '';
  if (c.kind === 'creature') {
    corner = `<div class="m-hp">${hp ?? c.hp}</div><div class="m-type">${typeIcon(c.type)}</div>`;
    if (c.stage) sub = `<div class="m-stage">${STAGE_NAMES[c.stage]}</div>`;
  } else if (c.kind === 'trainer') sub = `<div class="m-sub">${c.sub === 'supporter' ? 'Supporter' : 'Item'}</div>`;
  else sub = `<div class="m-sub">${c.basic ? 'Energy' : 'Special'}</div>`;
  return `<div class="mini ${k}" style="${typeVars(c)}"><div class="m-art">${cardArt(c)}</div>${corner}<div class="m-name">${esc(c.name)}</div>${sub}</div>`;
}

const backHtml = () => `<div class="card-back">${CARD_BACK}</div>`;

// ───────────────────────────── game helpers ─────────────────────────────
const me = () => S.view.players[S.view.you];
const opp = () => S.view.players[1 - S.view.you];
const myTurn = () => S.view.phase === 'playing' && S.view.current === S.view.you;
const canAct = () => myTurn() && !S.view.prompts.length && !S.view.stage;

function slotsOf(P) {
  const out = [];
  if (P.active) out.push({ ref: 'active', slot: P.active });
  P.bench.forEach((slot, i) => out.push({ ref: `bench:${i}`, slot }));
  return out;
}

function evoTargets(id) {
  const c = CARDS[id];
  const v = S.view;
  return slotsOf(me()).filter(({ slot }) => CARDS[slot.id].name === c.evolvesFrom && v.turn > 2 && slot.playedTurn !== v.turn && slot.evolvedTurn !== v.turn);
}

function hasRareCandyPair() {
  const v = S.view;
  if (v.turn <= 2) return false;
  const P = me();
  const slots = slotsOf(P);
  for (const h of P.hand) {
    const c = CARDS[h.id];
    if (c.kind !== 'creature' || c.stage !== 2) continue;
    const basicName = stage2BasicName(c);
    if (slots.some(({ slot }) => CARDS[slot.id].stage === 0 && CARDS[slot.id].name === basicName && slot.playedTurn !== v.turn && slot.evolvedTurn !== v.turn)) {
      return true;
    }
  }
  return false;
}

function previewAttack(slot, i) {
  const aCard = CARDS[slot.id];
  const at = aCard.attacks[i];
  const oAct = opp().active;
  if (!oAct) return null;
  const dCard = CARDS[oAct.id];
  let base = at.damage || 0;
  for (const f of at.fx) {
    if (f.k === 'bonusPerSelfEnergy') base += f.per * energyValue(slot.energy.map((e) => e.id));
    if (f.k === 'bonusPerDefenderEnergy') base += f.per * energyValue(oAct.energy.map((e) => e.id));
    if (f.k === 'bonusPerOwnBench') base += f.per * me().bench.length;
    if (f.k === 'bonusIfStatus') {
      const has = f.cond === 'poisoned' ? oAct.poisoned : f.cond === 'burned' ? oAct.burned : oAct.special === f.cond;
      if (has) base += f.amount;
    }
  }
  if (base <= 0) return null;
  const mod = computeModifiedDamage(aCard, dCard, base, { wr: true });
  const ko = mod.damage >= Math.max(0, dCard.hp - oAct.damage);
  return { damage: mod.damage, base, notes: mod.notes, ko };
}

function attackBlock(slot, i) {
  const v = S.view;
  const c = CARDS[slot.id];
  if (!canAct()) return myTurn() ? 'Finish the current choice first' : 'Wait for your turn';
  if (v.turn === 1) return 'The first player can\'t attack on turn 1';
  if (slot.special === 'asleep' || slot.special === 'paralyzed') return `${c.name} is ${CONDITION_NAMES[slot.special]}`;
  if (slot.noAttack) return `${c.name} can't attack this turn`;
  if (!canPayCost(energyTypes(slot.energy.map((e) => e.id)), c.attacks[i].cost)) return 'Not enough Energy attached';
  return null;
}

function retreatBlock() {
  const a = me().active;
  if (!canAct()) return 'Not now';
  if (!me().bench.length) return 'No Benched Pokémon to switch in';
  if (S.view.flags.retreated) return 'Already retreated this turn';
  if (a.special === 'asleep' || a.special === 'paralyzed') return `Can't retreat while ${CONDITION_NAMES[a.special]}`;
  const cost = CARDS[a.id].retreat;
  if (energyValue(a.energy.map((e) => e.id)) < cost) return `Needs ${cost} Energy to retreat`;
  return null;
}

function handCardBlock(id) {
  const v = S.view;
  const c = CARDS[id];
  if (!canAct()) return 'wait';
  if (isBasicCreature(c)) return me().bench.length >= MAX_BENCH ? 'Your Bench is full' : null;
  if (isCreature(c)) return evoTargets(id).length ? null : (v.turn <= 2 ? 'Can\'t evolve on your first turn' : `Needs a ${c.evolvesFrom} in play since last turn`);
  if (isEnergy(c)) return v.flags.energy ? 'Already attached Energy this turn' : null;
  if (isTrainer(c) && c.sub === 'supporter') {
    if (v.flags.supporter) return 'Already played a Supporter this turn';
    if (v.turn === 1) return 'The first player can\'t play a Supporter on turn 1';
  }
  if (isTrainer(c)) return trainerBlock(c);
  return null;
}

function trainerBlock(c) {
  const P = me();
  const O = opp();
  const mine = slotsOf(P).map((x) => x.slot);
  const hurt = mine.some((s) => s.damage > 0);
  switch (c.effect) {
    case 'heal': return hurt ? null : 'None of your Pokémon are damaged';
    case 'medic': return hurt || (P.active && (P.active.special || P.active.poisoned || P.active.burned)) ? null : 'None of your Pokémon need healing';
    case 'switch': return P.bench.length ? null : 'You have no Benched Pokémon';
    case 'gust': return O.bench.length ? null : 'Your opponent has no Benched Pokémon';
    case 'recoverCreature': return P.discard.some((d) => isCreature(CARDS[d.id])) ? null : 'No Pokémon in your discard pile';
    case 'recoverEnergy': return P.discard.some((d) => isEnergy(CARDS[d.id]) && CARDS[d.id].basic) ? null : 'No Basic Energy in your discard pile';
    case 'rareCandy':
      if (S.view.turn <= 2) return 'Can\'t use Rare Candy on your first turn';
      return hasRareCandyPair() ? null : 'Needs a Stage 2 in hand & its Basic in play from a prior turn';
    case 'cure':
      if (!P.active) return 'You have no Active Pokémon';
      return (P.active.damage > 0 || P.active.special || P.active.poisoned || P.active.burned) ? null : 'Your Active Pokémon is already healthy';
    case 'cynthia': return (P.deckCount > 0 || P.hand.length > 1) ? null : 'Your deck and hand are empty';
    case 'freshStart': return null;
    default: return P.deckCount ? null : 'Your deck is empty';
  }
}

function abilityBlock(slot) {
  if (!canAct()) return 'Not now';
  if (slot.abilityUsed) return 'Already used this turn';
  const P = me();
  const ab = CARDS[slot.id].ability?.key;
  if (ab === 'fireBlaze' && !P.hand.some((h) => h.id === 'energy-fire')) return 'No Fire Energy in hand';
  if (ab === 'rainDance' && !P.hand.some((h) => h.id === 'energy-water')) return 'No Water Energy in hand';
  if (ab === 'tranquilFlower' && !slotsOf(P).some((x) => x.slot.damage > 0)) return 'No damaged Pokémon';
  if (ab === 'magneticCircuit' && !P.discard.some((d) => d.id === 'energy-lightning')) return 'No Lightning Energy in discard';
  if ((ab === 'psychicDraw' || ab === 'airMail') && !P.deckCount) return 'Your deck is empty';
  return null;
}

// ───────────────────────────── tutor cache ─────────────────────────────
let tutorCache = { view: null, advice: null };
function currentTutor() {
  if (!S.tutor || !S.view) return null;
  if (tutorCache.view === S.view) return tutorCache.advice;
  try {
    tutorCache = { view: S.view, advice: getTutorAdvice(S.view) };
  } catch (e) {
    console.error('Tutor analysis error:', e);
    tutorCache = { view: S.view, advice: null };
  }
  return tutorCache.advice;
}

// ───────────────────────────── screens ─────────────────────────────
function render() {
  const activeEl = document.activeElement;
  const focusKey = activeEl?.dataset?.input || null;
  const selStart = activeEl?.selectionStart ?? null;

  const banner = !S.connected && S.everConnected ? '<div class="conn-banner pulse">Connection lost — reconnecting…</div>' : '';
  if (S.screen === 'builder') app.innerHTML = renderBuilder();
  else if (S.screen === 'game' && S.view) app.innerHTML = renderGame();
  else if (S.screen === 'lobby' && S.room) app.innerHTML = renderLobby();
  else app.innerHTML = renderHome();
  app.insertAdjacentHTML('beforeend', banner);
  renderOverlay();

  const hand = app.querySelector('.hand');
  if (hand) hand.scrollLeft = S.handScroll || 0;

  if (focusKey) {
    const restore = app.querySelector(`[data-input="${focusKey}"]`);
    if (restore) {
      restore.focus();
      if (selStart != null && restore.setSelectionRange) {
        try { restore.setSelectionRange(selStart, selStart); } catch { /* ignore */ }
      }
    }
  }
}

function deckTiles(selected, attr = 'pick-deck') {
  const tiles = Object.entries(PRESET_DECKS).map(([k, d]) => {
    const sel = selected?.preset === k;
    return `<button class="deck-tile ${sel ? 'sel' : ''}" data-act="${attr}" data-preset="${k}">
      <div class="dt-art">${cardArt(CARDS[d.mascot])}</div>
      <div class="dt-info"><div class="dt-name">${d.types.map((t) => typeIcon(t)).join('')}${esc(d.name)}</div><div class="dt-blurb">${esc(d.blurb)}</div></div>
      ${sel ? '<div class="dt-check">✓</div>' : ''}</button>`;
  });
  for (const d of S.customDecks) {
    const sel = selected?.custom === d.id;
    const valid = !validateDeck(d.cards);
    const mascot = Object.keys(d.cards).find((id) => CARDS[id]?.kind === 'creature' && d.cards[id] > 0) || 'pikachu';
    tiles.push(`<button class="deck-tile ${sel ? 'sel' : ''}" data-act="${attr}" data-custom="${d.id}" ${valid ? '' : 'disabled style="opacity:.5"'}>
      <div class="dt-art">${cardArt(CARDS[mascot])}</div>
      <div class="dt-info"><div class="dt-name">${esc(d.name)}</div><div class="dt-blurb">${valid ? 'Custom 60-card deck' : 'Incomplete — edit in Deck Builder'}</div></div>
      ${sel ? '<div class="dt-check">✓</div>' : ''}</button>`);
  }
  return `<div class="deck-grid">${tiles.join('')}</div>`;
}

function deckSpec(choice = S.deckChoice) {
  if (choice?.custom) {
    const d = S.customDecks.find((x) => x.id === choice.custom);
    if (d) return { name: d.name, cards: d.cards };
  }
  return { preset: choice?.preset && PRESET_DECKS[choice.preset] ? choice.preset : 'charizard' };
}

function renderHome() {
  const showcase = ['charizard', 'blastoise', 'venusaur', 'pikachu'].map((id) => cardFull(id)).join('');
  const aiDeckOptions = `<option value="random" ${S.aiDeck === 'random' ? 'selected' : ''}>🎲 Random Opponent Deck</option>`
    + Object.entries(PRESET_DECKS).map(([k, d]) => `<option value="${k}" ${S.aiDeck === k ? 'selected' : ''}>${esc(d.name)} (${esc(d.leader)})</option>`).join('');

  const playPanel = S.mode === 'ai'
    ? `<div class="stack">
        <div>
          <label class="field-label">AI Difficulty</label>
          <div class="diff-row">
            ${Object.values(AI_DIFFICULTIES).map((d) => `<button class="diff-btn ${S.aiDifficulty === d.id ? 'on' : ''}" data-act="pick-diff" data-diff="${d.id}"><b>${esc(d.label)}</b><small>${esc(d.subtitle)}</small></button>`).join('')}
          </div>
        </div>
        <div>
          <label class="field-label" for="ai-deck">Opponent Deck</label>
          <select id="ai-deck" class="select-input" data-select="ai-deck">${aiDeckOptions}</select>
        </div>
        <button class="btn primary" data-act="play-ai">⚡ Start Battle vs AI</button>
      </div>`
    : `<div class="stack">
        <div class="row wrap">
          <div class="grow">
            <label class="field-label" for="room-pin">Optional Room PIN (private lock)</label>
            <input id="room-pin" class="text-input" maxlength="16" placeholder="Leave blank for open code" value="${esc(S.roomPin)}" data-input="room-pin" autocomplete="off">
          </div>
        </div>
        <button class="btn primary" data-act="create">⚔️ Create Private Game</button>
        <div style="border-top:1px solid var(--line);margin:4px 0;padding-top:10px" class="stack">
          <label class="field-label" style="margin-bottom:0">Or join your brother's room</label>
          <div class="row">
            <input class="text-input code-input grow" maxlength="4" placeholder="CODE" value="${esc(S.joinCode)}" data-input="code" autocapitalize="characters" autocomplete="off">
            <button class="btn blue" data-act="join">Join</button>
          </div>
          ${S.needJoinPin || S.joinPin ? `<input class="text-input" maxlength="16" placeholder="Enter Room PIN" value="${esc(S.joinPin)}" data-input="join-pin" autocomplete="off">` : ''}
        </div>
        <p style="margin:0;color:var(--muted);font-size:.82rem;font-weight:700;text-align:center">Create a private room and share the 4-letter code or Wi-Fi/invite link with your brother.</p>
      </div>`;

  return `<div class="screen-scroll"><div class="home">
    <div class="logo"><div class="logo-cards">${showcase}</div><h1>Pokémon TCG</h1><p>Private 2-Player &amp; AI Battle Arena</p></div>
    <div class="panel">
      <label class="field-label" for="name">Trainer Name</label>
      <input id="name" class="text-input" maxlength="20" placeholder="e.g. Atul" value="${esc(S.name)}" data-input="name" autocomplete="nickname">
      ${S.passwordRequired ? `<label class="field-label" for="pw" style="margin-top:12px">Server Password</label><input id="pw" type="password" class="text-input" value="${esc(S.password)}" data-input="password">` : ''}
      <div class="tutor-toggle-row">
        <div class="grow">
          <b>🎓 Tutor Mode (Beginner Coach)</b>
          <small>Explains every option &amp; shows Champion AI's recommended move + reasoning. Off by default.</small>
        </div>
        <button class="switch-pill ${S.tutor ? 'on' : ''}" data-act="toggle-tutor">${S.tutor ? 'ON' : 'OFF'}</button>
      </div>
    </div>
    <div class="panel">
      <div class="row" style="margin-bottom:10px"><h2 class="grow" style="margin:0">Choose your deck</h2><button class="btn small" data-act="open-builder">🛠 Deck Builder</button></div>
      ${deckTiles(S.deckChoice)}
    </div>
    <div class="panel">
      <div class="mode-tabs">
        <button class="mode-tab ${S.mode === 'ai' ? 'on' : ''}" data-act="mode" data-mode="ai">🤖 Play vs AI</button>
        <button class="mode-tab ${S.mode === 'friend' ? 'on' : ''}" data-act="mode" data-mode="friend">👥 Play with Brother</button>
      </div>
      ${playPanel}
    </div>
    <div class="row" style="justify-content:center"><button class="btn ghost" data-act="rules">📖 How to play</button></div>
  </div></div>`;
}

function renderLobby() {
  const r = S.room;
  const link = roomShareUrl(r.code);
  const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const lanLink = isLocal && S.lanUrl ? `${S.lanUrl}/?room=${r.code}` : null;
  const seats = r.players.map((p) => (p
    ? `<div class="seat"><span class="dot ${p.connected ? '' : 'off'}"></span><b class="grow" style="flex:1">${esc(p.name)}</b><span style="color:var(--muted);font-weight:700;font-size:.85rem">${esc(p.deckName)}</span></div>`
    : '<div class="seat empty pulse">Waiting for your opponent to join…</div>')).join('');
  return `<div class="screen-scroll"><div class="lobby">
    <p style="color:var(--muted);font-weight:800;margin:0">PRIVATE ROOM CODE ${r.hasPin ? '🔒 PIN LOCKED' : ''}</p>
    <div class="room-code">${esc(r.code)}</div>
    <div class="row" style="justify-content:center;margin-bottom:14px">
      <button class="btn blue" data-act="share" data-link="${esc(lanLink || link)}">📤 Share invite</button>
      <button class="btn" data-act="copy" data-link="${esc(link)}">📋 Copy link</button>
    </div>
    ${lanLink ? `<div class="lan-box"><b>📶 Same Wi-Fi link (open on your brother's phone or laptop):</b><code>${esc(lanLink)}</code><button class="btn small blue" data-act="copy" data-link="${esc(lanLink)}">📋 Copy Wi-Fi link</button></div>` : ''}
    <div class="panel" style="text-align:left">${seats}</div>
    <p style="color:var(--muted);font-weight:700;font-size:.9rem">${r.p2p ? 'Keep this tab open — your brother connects directly phone-to-phone via WebRTC!' : 'The battle starts automatically when your opponent joins.'}</p>
    <button class="btn ghost" data-act="leave">← Leave</button>
  </div></div>`;
}

// ── board ──
function slotHtml(slot, owner, ref) {
  if (!slot) return '<div class="slot empty"></div>';
  const c = CARDS[slot.id];
  const left = Math.max(0, c.hp - slot.damage);
  const pct = left / c.hp;
  const conds = [];
  if (slot.special) conds.push(`<span class="cond ${slot.special}">${COND_SHORT[slot.special]}</span>`);
  if (slot.poisoned) conds.push('<span class="cond poisoned">POISON</span>');
  if (slot.burned) conds.push('<span class="cond burned">BURN</span>');
  if (slot.shielded) conds.push('<span class="cond shield">SHIELD</span>');
  const t = S.ui.target;
  const targetable = t && t.owner === owner && t.refs.includes(ref);
  const advice = currentTutor();
  const tutorSlot = owner === S.view.you && advice?.best && !advice.best.highlightUid && advice.best.highlightRef === ref;
  const cls = ['slot', 'tappable', targetable ? 'targetable' : '', tutorSlot ? 'tutor-pick' : '', S.hits.has(slot.uid) ? 'hit' : '', ref === 'active' && slot.special ? `cond-${slot.special}` : ''].join(' ');
  const energyIcons = slot.energy.flatMap((e) => (CARDS[e.id]?.provides || [CARDS[e.id].type]).map((tp) => typeIcon(tp))).join('');
  return `<div class="${cls}" data-act="slot" data-owner="${owner}" data-ref="${ref}">
    ${cardMini(slot.id, { hp: left })}
    ${slot.damage ? `<div class="dmg">${slot.damage}</div>` : ''}
    <div class="hpbar ${pct <= 0.25 ? 'low' : pct <= 0.5 ? 'mid' : ''}"><i style="width:${pct * 100}%"></i></div>
    <div class="energies">${energyIcons}</div>
    ${slot.stack.length ? `<div class="stack-count">${STAGE_NAMES[c.stage]}</div>` : ''}
    <div class="conds">${conds.join('')}</div>
  </div>`;
}

function sideHtml(P, owner, isMe) {
  const v = S.view;
  let active = P.active;
  let bench = P.bench;
  if (isMe && v.phase === 'setup' && !P.setupDone) {
    const mk = (uid) => ({ uid, id: P.hand.find((h) => h.uid === uid).id, stack: [], energy: [], damage: 0, setupPreview: true });
    active = S.ui.setup.active ? mk(S.ui.setup.active) : null;
    bench = S.ui.setup.bench.map(mk);
  }
  const benchSlots = [];
  for (let i = 0; i < MAX_BENCH; i++) benchSlots.push(slotHtml(bench[i], owner, `bench:${i}`));
  let activeHtml = slotHtml(active, owner, 'active');
  let benchHtml = `<div class="bench">${benchSlots.join('')}</div>`;
  if (P.hiddenSetup) {
    activeHtml = `<div class="slot">${backHtml()}</div>`;
    benchHtml = `<div class="bench">${Array.from({ length: MAX_BENCH }, (_, i) => (i < P.hiddenSetup.bench ? `<div class="slot">${backHtml()}</div>` : '<div class="slot empty"></div>')).join('')}</div>`;
  }
  const discardTop = P.discard.length ? cardMini(P.discard[P.discard.length - 1].id) : '';
  const prizes = Array.from({ length: 6 }, (_, i) => (i < P.prizeCount ? backHtml() : '<div class="taken"></div>')).join('');
  return `<div class="side ${isMe ? 'mine' : 'opp'}">
    <div class="fieldrow">
      <div class="left"><div><div class="prizes">${prizes}</div><div class="prize-label">PRIZES ${P.prizeCount}</div></div></div>
      <div class="active-wrap">${activeHtml}</div>
      <div class="right"><div class="piles">
        <div class="pile">${backHtml()}<div class="count">${P.deckCount}</div>DECK</div>
        <button class="pile" data-act="discard" data-owner="${owner}"><div class="discard-top">${discardTop}</div><div class="count">${P.discard.length}</div>DISCARD</button>
      </div></div>
    </div>
    ${benchHtml}
  </div>`;
}

function renderGame() {
  const v = S.view;
  const P = me();
  const O = opp();
  const vsAi = !!S.room?.vsAi;
  const diffLabel = S.room?.aiDifficulty ? AI_DIFFICULTIES[S.room.aiDifficulty]?.label : '';
  let pill = '';
  let hint = '';
  let mainBtn = '';
  const advice = currentTutor();
  if (v.phase === 'setup') {
    pill = '<span class="turn-pill">Setup</span>';
    if (P.setupDone) hint = O.setupDone ? '' : `Waiting for ${esc(O.name)} to set up…`;
    else hint = S.ui.setup.active ? 'Add up to 5 Basic Pokémon to your Bench, then tap Ready.' : 'Tap a Basic Pokémon in your hand to make it your Active Pokémon.';
    if (!P.setupDone) mainBtn = `<button class="btn primary" data-act="setup-done" ${S.ui.setup.active ? '' : 'disabled'}>Ready!</button>`;
  } else if (v.phase === 'playing') {
    const mine = myTurn();
    pill = `<span class="turn-pill ${mine ? 'mine' : ''}">${mine ? `Your turn · T${v.turn}` : `${esc(O.name)}'s turn`}</span>`;
    const waiting = v.prompts.find((p) => !p.mine);
    const myPrompt = v.prompts.find((p) => p.mine);
    if (myPrompt) {
      hint = esc(myPrompt.title);
      mainBtn = '<button class="btn primary" data-act="open-prompt">Choose</button>';
    } else if (waiting) hint = `Waiting for ${esc(v.players[waiting.player].name)} to choose…`;
    else if (mine) {
      const f = v.flags;
      hint = `Energy ${f.energy ? '✓' : '○'} · Supporter ${f.supporter ? '✓' : '○'} · Retreat ${f.retreated ? '✓' : '○'} — tap cards to play, tap your Active to attack.`;
      mainBtn = `<button class="btn blue ${advice?.best?.isEndTurn ? 'tutor-pick' : ''}" data-act="end-turn">End turn</button>`;
    } else hint = vsAi ? `${esc(O.name)} is thinking…` : `${esc(O.name)} is playing…`;
  } else {
    pill = '<span class="turn-pill">Game over</span>';
    mainBtn = '<button class="btn primary" data-act="show-gameover">Results</button>';
  }

  const hand = P.hand.map((h) => {
    let cls = '';
    if (v.phase === 'setup') cls = isBasicCreature(CARDS[h.id]) && !P.setupDone ? 'playable' : 'dim';
    else if (canAct()) cls = handCardBlock(h.id) ? '' : 'playable';
    if (advice?.best?.highlightUid === h.uid) cls += ' tutor-pick';
    const placed = S.ui.setup.active === h.uid || S.ui.setup.bench.includes(h.uid);
    if (placed) return '';
    return `<button class="hcard ${cls}" data-act="hand" data-uid="${h.uid}">${cardMini(h.id)}</button>`;
  }).join('');

  let tutorBarHtml = '';
  if (S.tutor && advice) {
    const head = advice.best ? `🎓 Best: ${advice.best.headline}` : `🎓 ${advice.phaseLabel}`;
    const why = advice.best ? advice.best.reason : advice.phaseExplain;
    const doBtn = advice.best
      ? `<button class="btn small primary" data-act="tutor-do">${advice.best.isSetup ? '✨ Place' : '✨ Do it'}</button>`
      : '';
    const optBtn = advice.options.length
      ? `<button class="btn small" data-act="open-tutor">📖 Options (${advice.options.length})</button>`
      : '';
    tutorBarHtml = `<div class="tutor-bar"><div class="tb-text"><div class="tb-head">${esc(head)}</div><div class="tb-why">${esc(why)}</div></div><div class="tb-btns">${optBtn}${doBtn}</div></div>`;
  }

  const t = S.ui.target;
  const targetBanner = t ? `<div class="target-banner">🎯 ${esc(t.label)} <button class="btn small" data-act="cancel-target">Cancel</button></div>` : '';
  const logHtml = renderLogList();

  return `<div class="game wide">
    <div class="topbar">
      <div class="title">${esc(O.name)}${vsAi && diffLabel ? `<span class="ai-pill">${esc(diffLabel)}</span>` : ''} <small>✋${O.handCount}</small></div>
      ${pill}
      <button class="icon-btn ${S.tutor ? 'tutor-on' : ''}" data-act="toggle-tutor" title="${S.tutor ? 'Tutor Mode: ON' : 'Tutor Mode: OFF'}">🎓</button>
      <button class="icon-btn" data-act="toggle-mute" title="${S.muted ? 'Unmute sounds' : 'Mute sounds'}">${S.muted ? '🔇' : '🔊'}</button>
      <button class="icon-btn" data-act="chat" title="Chat">💬${S.ui.chatUnread ? `<span class="badge">${S.ui.chatUnread}</span>` : ''}</button>
      <button class="icon-btn log-btn" data-act="log" title="Battle log">📜</button>
      <button class="icon-btn" data-act="menu" title="Menu">☰</button>
    </div>
    <div class="board">
      ${sideHtml(O, 1 - v.you, false)}
      <div class="midline">${O.hiddenSetup || v.phase !== 'setup' ? '' : '<span class="who pulse">Opponent is choosing…</span>'}</div>
      ${sideHtml(P, v.you, true)}
      ${targetBanner}
    </div>
    <div class="actionwrap">${tutorBarHtml}<div class="actionbar"><div class="hint">${hint}</div>${mainBtn}</div></div>
    <div class="handbar"><div class="hand">${hand || '<div class="hand-empty">No cards in hand</div>'}</div></div>
    <div class="side-log"><div class="log">${logHtml}</div></div>
  </div>`;
}

function renderLogList() {
  const v = S.view;
  return v.log.slice().reverse().map((e) => {
    const pc = e.player == null ? '' : (e.player === v.you ? 'p0' : 'p1');
    return `<div class="le k-${e.kind} ${pc}">${esc(e.text)}</div>`;
  }).join('');
}

// ───────────────────────────── overlays ─────────────────────────────
function openOverlay(o) { S.ui.overlay = o; renderOverlay(); }
function closeOverlay() { S.ui.overlay = null; renderOverlay(); }

function renderOverlay() {
  const o = S.ui.overlay;
  const v = S.view;
  if (S.screen === 'game' && v) {
    const mine = v.prompts.find((p) => p.mine);
    if (mine && (!o || (o.type !== 'prompt' && o.type !== 'chat' && o.type !== 'menu')) && !S.ui.promptDismissed?.[mine.id]) {
      S.ui.overlay = { type: 'prompt', id: mine.id, sel: [] };
      return renderOverlay();
    }
    if (v.phase === 'gameover' && !o && !S.ui.gameoverSeen) {
      S.ui.gameoverSeen = true;
      S.ui.overlay = { type: 'gameover' };
      return renderOverlay();
    }
    if (v.phase !== 'gameover') S.ui.gameoverSeen = false;
  }
  if (!S.ui.overlay) { overlayRoot.innerHTML = ''; return; }
  const ov = S.ui.overlay;
  let html = '';
  let center = false;
  switch (ov.type) {
    case 'hand': html = overlayHand(ov); break;
    case 'slot': html = overlaySlot(ov); break;
    case 'prompt': html = overlayPrompt(ov); break;
    case 'discard': html = overlayDiscard(ov); break;
    case 'log': html = `<div class="sheet-head"><h3>Battle log</h3><button class="btn small" data-act="close">Close</button></div><div class="log">${renderLogList()}</div>`; break;
    case 'chat': html = overlayChat(); break;
    case 'menu': html = overlayMenu(); center = true; break;
    case 'tutor': html = overlayTutor(); break;
    case 'rules': html = overlayRules(); break;
    case 'gameover': html = overlayGameOver(); center = true; break;
    case 'card': html = `<div class="sheet-head"><h3>${esc(CARDS[ov.id].name)}</h3><button class="btn small" data-act="close">Close</button></div><div style="max-width:300px;margin:0 auto">${cardFull(ov.id)}</div>`; break;
    default:
  }
  if (!html) { S.ui.overlay = null; overlayRoot.innerHTML = ''; return; }
  const draft = overlayRoot.querySelector('[data-form="chat"] input');
  const draftVal = draft?.value || '';
  const hadFocus = draft && document.activeElement === draft;
  overlayRoot.innerHTML = `<div class="overlay ${center ? 'center' : ''}" data-act="backdrop"><div class="sheet" data-stop>${center ? '' : '<div class="sheet-grip"></div>'}${html}</div></div>`;
  if (ov.type === 'chat') {
    const box = overlayRoot.querySelector('.chat-msgs');
    if (box) box.scrollTop = box.scrollHeight;
    const input = overlayRoot.querySelector('[data-form="chat"] input');
    if (input) { input.value = draftVal; if (hadFocus) input.focus(); }
  }
}

function overlayHand(ov) {
  const v = S.view;
  const h = me().hand.find((x) => x.uid === ov.uid);
  if (!h) return '';
  const c = CARDS[h.id];
  const acts = [];
  if (v.phase === 'setup') {
    if (isBasicCreature(c) && !me().setupDone) {
      acts.push(`<button class="btn primary" data-act="setup-active" data-uid="${h.uid}">${S.ui.setup.active ? 'Make Active (swap)' : 'Make Active'}</button>`);
      if (S.ui.setup.active) acts.push(`<button class="btn blue" data-act="setup-bench" data-uid="${h.uid}" ${S.ui.setup.bench.length >= MAX_BENCH ? 'disabled' : ''}>Put on Bench</button>`);
    }
  } else if (myTurn()) {
    const why = handCardBlock(h.id);
    const label = isBasicCreature(c) ? 'Play to Bench' : isCreature(c) ? `Evolve ${c.evolvesFrom}…` : isEnergy(c) ? 'Attach to a Pokémon…' : `Play ${c.name}`;
    acts.push(`<button class="btn primary" data-act="play-hand" data-uid="${h.uid}" ${why ? 'disabled' : ''}><span>${esc(label)}${why && why !== 'wait' ? `<span class="why">${esc(why)}</span>` : ''}</span></button>`);
  }
  const advice = currentTutor();
  const tip = advice ? getHandCardTip(v, h.uid, advice) : null;
  const tipHtml = tip ? `<div class="tutor-tip ${tip.isBest ? 'best' : ''}">🎓 ${esc(tip.text)}</div>` : '';
  return `<div class="sheet-head"><h3>${esc(c.name)}</h3><button class="btn small" data-act="close">Close</button></div>
    <div class="detail">${cardFull(h.id)}<div class="acts">${tipHtml}${acts.join('') || '<p class="info-line">You can play this card during your turn.</p>'}</div></div>`;
}

function overlaySlot(ov) {
  const v = S.view;
  const P = v.players[ov.owner];
  const slot = ov.ref === 'active' ? P.active : P.bench[+ov.ref.split(':')[1]];
  if (!slot) return '';
  const c = CARDS[slot.id];
  const mine = ov.owner === v.you;
  const acts = [];
  if (v.phase === 'setup' && mine && !P.setupDone) {
    acts.push(`<button class="btn" data-act="setup-remove" data-uid="${slot.uid}">Return to hand</button>`);
  } else if (mine && v.phase === 'playing') {
    if (ov.ref === 'active') {
      c.attacks.forEach((a, i) => {
        const why = attackBlock(slot, i);
        const prev = previewAttack(slot, i);
        let eff = '';
        if (prev && (prev.damage !== a.damage || prev.ko)) {
          const tags = [];
          if (prev.notes.some((x) => x.startsWith('Weakness'))) tags.push('×2 Weak');
          if (prev.notes.some((x) => x.startsWith('Resistance'))) tags.push('−30 Res');
          if (prev.ko) tags.push('KO!');
          eff = `<span class="eff-tag">→ ${prev.damage}${tags.length ? ` (${tags.join(', ')})` : ''}</span>`;
        }
        acts.push(`<button class="btn ${why ? '' : 'primary'} atk-btn" data-act="attack" data-index="${i}" ${why ? 'disabled' : ''}>
          <span class="cost">${costIcons(a.cost)}</span><span>${esc(a.name)}${why ? `<span class="why">${esc(why)}</span>` : ''}</span><span class="dmgv">${a.damage || a.mod ? `${a.damage}${a.mod}` : ''}${eff}</span></button>`);
      });
      const rw = retreatBlock();
      acts.push(`<button class="btn" data-act="retreat" ${rw ? 'disabled' : ''}><span>↩ Retreat (${c.retreat ? `discard ${c.retreat} Energy` : 'Free!'})${rw ? `<span class="why">${esc(rw)}</span>` : ''}</span></button>`);
    }
    if (c.ability) {
      const why = abilityBlock(slot);
      acts.push(`<button class="btn blue" data-act="ability" data-ref="${ov.ref}" ${why ? 'disabled' : ''}><span>✦ ${esc(c.ability.name)}${why ? `<span class="why">${esc(why)}</span>` : ''}</span></button>`);
    }
  }
  const conds = [slot.special && CONDITION_NAMES[slot.special], slot.poisoned && 'Poisoned', slot.burned && 'Burned', slot.shielded && 'Protected'].filter(Boolean);
  const energyHtml = slot.energy.length
    ? slot.energy.flatMap((e) => (CARDS[e.id]?.provides || [CARDS[e.id].type]).map((tp) => typeIcon(tp))).join('')
    : 'none';
  const info = `<div class="info-line" style="margin-bottom:6px">
      <span class="pill">❤ ${Math.max(0, c.hp - (slot.damage || 0))}/${c.hp}</span>
      <span class="pill">Energy: ${energyHtml}</span>
      ${conds.map((x) => `<span class="pill">${esc(x)}</span>`).join('')}
      ${slot.stack?.length ? `<span class="pill">Evolved from ${slot.stack.map((id) => esc(CARDS[id].name)).join(' → ')}</span>` : ''}
    </div>`;
  const advice = currentTutor();
  let slotTipHtml = '';
  if (mine && advice?.best && advice.best.highlightRef === ov.ref && !advice.best.highlightUid) {
    slotTipHtml = `<div class="tutor-tip best">🎓 ★ Champion AI recommends: <b>${esc(advice.best.headline)}</b> — ${esc(advice.best.reason)}</div>`;
  }
  return `<div class="sheet-head"><h3>${mine ? '' : `${esc(P.name)}'s `}${esc(c.name)}</h3><button class="btn small" data-act="close">Close</button></div>
    <div class="detail">${cardFull(slot.id)}<div class="acts">${slotTipHtml}${info}${acts.join('')}</div></div>`;
}

function overlayPrompt(ov) {
  const p = S.view.prompts.find((x) => x.id === ov.id && x.mine);
  if (!p) return '';
  const advice = currentTutor();
  const bestKeys = advice?.best?.highlightPromptKeys || [];
  const tipHtml = advice?.best
    ? `<div class="tutor-tip best">🎓 ★ Champion AI suggests: <b>${esc(advice.best.headline)}</b> — ${esc(advice.best.reason)}</div>`
    : '';
  const opts = p.options.map((o) => {
    const sel = ov.sel.includes(o.key);
    const bestCls = bestKeys.includes(o.key) ? 'tutor-pick' : '';
    if (p.kind === 'cards') return `<button class="choice ${sel ? 'sel' : ''} ${bestCls}" data-act="pick" data-key="${esc(o.key)}">${cardMini(o.id)}</button>`;
    const c = CARDS[o.slot.id];
    const who = o.owner === S.view.you ? 'Your' : 'Their';
    return `<button class="choice ${sel ? 'sel' : ''} ${bestCls}" data-act="pick" data-key="${esc(o.key)}">${cardMini(o.slot.id, { hp: Math.max(0, c.hp - o.slot.damage) })}<div class="choice-meta">${who} ${o.ref === 'active' ? 'Active' : 'Bench'}${o.slot.damage ? ` · ${o.slot.damage} dmg` : ''}</div></button>`;
  }).join('');
  const ok = ov.sel.length >= p.min && ov.sel.length <= p.max;
  return `<div class="sheet-head"><h3>${esc(p.title)}</h3></div>
    ${tipHtml}
    <div class="choice-grid">${opts}</div>
    <div class="row">${p.min === 0 ? '<button class="btn" data-act="prompt-none">Take nothing</button>' : ''}<button class="btn small ghost" data-act="prompt-peek">👀 Look at board</button><span class="grow"></span>
    <button class="btn primary" data-act="prompt-ok" ${ok ? '' : 'disabled'}>Confirm${p.max > 1 ? ` (${ov.sel.length}/${p.max})` : ''}</button></div>`;
}

function overlayTutor() {
  const advice = currentTutor();
  if (!advice) return '<div class="sheet-head"><h3>🎓 Tutor Coach</h3><button class="btn small" data-act="close">Close</button></div><p class="info-line">Turn on Tutor Mode to see Champion AI coaching.</p>';
  const bestBox = advice.best
    ? `<div class="tutor-tip best">
        <div style="font-size:.72rem;text-transform:uppercase;letter-spacing:.05em;margin-bottom:3px">★ Champion AI Recommended Move</div>
        <div style="font-family:var(--head);font-size:1.05rem;color:#fff">${esc(advice.best.headline)}</div>
        <div style="margin-top:4px">${esc(advice.best.reason)}</div>
        <div style="margin-top:8px"><button class="btn small primary" data-act="tutor-do">${advice.best.isSetup ? '✨ Place Suggested Setup' : '✨ Play Recommended Move'}</button></div>
      </div>`
    : '';
  const optsHtml = advice.options.map((o, i) => `
    <div class="tutor-opt ${o.isBest ? 'best' : ''}">
      <div class="to-info">
        <div class="to-cat">${o.isBest ? '★ BEST · ' : ''}${esc(o.category)}</div>
        <div class="to-title">${esc(o.title)}</div>
        <div class="to-desc">${esc(o.effect)}</div>
      </div>
      ${o.action ? `<button class="btn small ${o.isBest ? 'primary' : ''}" data-act="tutor-opt" data-idx="${i}">Play</button>` : ''}
    </div>`).join('');
  return `<div class="sheet-head"><h3>🎓 ${esc(advice.phaseLabel)}</h3><button class="btn small" data-act="close">Close</button></div>
    <div class="tutor-tip">${esc(advice.phaseExplain)}</div>
    ${bestBox}
    ${optsHtml ? `<h4 style="margin:10px 0 8px;font-family:var(--head);color:var(--muted);font-size:.88rem;text-transform:uppercase;letter-spacing:.05em">All Legal Options Right Now (${advice.options.length})</h4>${optsHtml}` : ''}`;
}

function overlayDiscard(ov) {
  const P = S.view.players[ov.owner];
  const cards = P.discard.slice().reverse().map((d) => `<button data-act="view-card" data-id="${d.id}">${cardMini(d.id)}</button>`).join('');
  return `<div class="sheet-head"><h3>${ov.owner === S.view.you ? 'Your' : `${esc(P.name)}'s`} discard pile (${P.discard.length})</h3><button class="btn small" data-act="close">Close</button></div>
    ${cards ? `<div class="pile-grid">${cards}</div>` : '<p class="info-line">Empty.</p>'}`;
}

const EMOTES = ['Good game! 🤝', 'Nice move! 👏', 'Oh no! 😱', 'Haha 😂', 'Your turn ⏰', 'Rematch? 🔁'];
function overlayChat() {
  const msgs = S.chat.map((c) => `<div class="msg ${c.seat === S.session?.seat ? 'me' : ''}"><small>${esc(c.from)}</small>${esc(c.text)}</div>`).join('');
  return `<div class="sheet-head"><h3>Chat</h3><button class="btn small" data-act="close">Close</button></div>
    <div class="chat-msgs">${msgs || '<p class="info-line">Say hi to your opponent!</p>'}</div>
    <div class="emotes">${EMOTES.map((e) => `<button class="btn small" data-act="emote" data-text="${esc(e)}">${esc(e)}</button>`).join('')}</div>
    <form class="row" data-form="chat"><input class="text-input grow" name="text" maxlength="200" placeholder="Type a message…" autocomplete="off"><button class="btn blue">Send</button></form>`;
}

function overlayMenu() {
  const inGame = S.view?.phase === 'playing' || S.view?.phase === 'setup';
  const vsAi = !!S.room?.vsAi;
  return `<div class="sheet-head"><h3>Menu</h3><button class="btn small" data-act="close">Close</button></div>
    <div class="acts">
      <button class="btn ${S.tutor ? 'primary' : ''}" data-act="toggle-tutor">🎓 Tutor Mode: ${S.tutor ? 'ON' : 'OFF'}</button>
      <button class="btn" data-act="rules">📖 How to play</button>
      ${!vsAi ? `<button class="btn" data-act="copy" data-link="${esc(roomShareUrl(S.room?.code || ''))}">📋 Copy room link (${esc(S.room?.code)})</button>` : ''}
      ${inGame ? '<button class="btn danger" data-act="concede">🏳 Concede battle</button>' : ''}
      <button class="btn ghost" data-act="go-home">🏠 Leave to home screen</button>
    </div>`;
}

function overlayGameOver() {
  const v = S.view;
  const win = v.winner === v.you;
  const draw = v.winner == null;
  const r = S.room?.rematch || [false, false];
  const iWant = r[v.you];
  const theyWant = r[1 - v.you];
  const picking = S.ui.rematchPicking;
  const vsAi = !!S.room?.vsAi;
  const rematchAiControls = picking && vsAi
    ? `<div class="stack" style="margin:10px 0;text-align:left">
        <label class="field-label">AI Difficulty</label>
        <div class="diff-row">
          ${Object.values(AI_DIFFICULTIES).map((d) => `<button class="diff-btn ${(S.ui.rematchAiDiff || S.aiDifficulty) === d.id ? 'on' : ''}" data-act="pick-rematch-diff" data-diff="${d.id}"><b>${esc(d.label)}</b><small>${esc(d.subtitle)}</small></button>`).join('')}
        </div>
        <label class="field-label" style="margin-top:4px">Opponent Deck</label>
        <select class="select-input" data-select="rematch-ai-deck">
          <option value="random" ${(S.ui.rematchAiDeck || S.aiDeck) === 'random' ? 'selected' : ''}>🎲 Random Opponent Deck</option>
          ${Object.entries(PRESET_DECKS).map(([k, d]) => `<option value="${k}" ${(S.ui.rematchAiDeck || S.aiDeck) === k ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
        </select>
      </div>`
    : '';
  return `<div class="gameover ${win ? 'win' : ''}">
    <h2>${draw ? 'Draw!' : win ? '🏆 Victory!' : 'Defeat'}</h2>
    <p>${esc(v.winReason || '')}</p>
    ${theyWant && !iWant && !vsAi ? `<p style="color:var(--gold)">${esc(opp().name)} wants a rematch!</p>` : ''}
    ${picking ? `<div style="margin:10px 0">${deckTiles(S.ui.rematchDeck || S.deckChoice, 'pick-rematch-deck')}</div>${rematchAiControls}` : ''}
    <div class="acts" style="margin-top:12px">
      ${iWant ? `<button class="btn" disabled>Waiting for ${esc(opp().name)}…</button>`
        : `<button class="btn primary" data-act="rematch">🔁 Rematch${picking ? ' with these settings' : ''}</button>${picking ? '' : `<button class="btn" data-act="rematch-pick">🃏 Rematch &amp; change deck${vsAi ? ' / AI' : ''}</button>`}`}
      <button class="btn ghost" data-act="close">View the board</button>
      <button class="btn ghost" data-act="go-home">🏠 Home</button>
    </div></div>`;
}

function overlayRules() {
  return `<div class="sheet-head"><h3>How to play Pokémon TCG</h3><button class="btn small" data-act="close">Close</button></div>
  <div class="rules">
    <p><b>Goal:</b> Win by taking all 6 Prize cards (1 per opponent Pokémon Knocked Out), Knocking Out your opponent's last Pokémon in play, or if your opponent can't draw at the start of their turn.</p>
    <h3>Setup</h3>
    <p>Each Trainer draws 7 cards and places 1 Basic Pokémon face down in the Active Spot plus up to 5 on the Bench. If you have no Basic Pokémon, you automatically mulligan (reshuffle & redraw) and your opponent draws an extra card. 6 Prize cards are set aside, and a coin flip decides who goes first.</p>
    <h3>Your Turn</h3>
    <ul>
      <li>Draw a card automatically at the start of your turn.</li>
      <li>Put Basic Pokémon onto your Bench (max 5).</li>
      <li>Evolve Pokémon (Stage 1 onto Basic, Stage 2 onto Stage 1 — or skip straight from Basic to Stage 2 with <b>Rare Candy</b>!). You can't evolve on your first turn, or a Pokémon played/evolved this turn.</li>
      <li>Attach <b>1 Energy</b> per turn (Basic Energy or <b>Double Colorless Energy</b>).</li>
      <li>Play any number of <b>Item</b> cards and <b>1 Supporter</b> card per turn.</li>
      <li>Use once-per-turn <b>Abilities</b> and retreat your Active once per turn by discarding Energy equal to its retreat cost.</li>
      <li><b>Attack</b> with your Active Pokémon! Attacking ends your turn. (The player going first can't play a Supporter or attack on Turn 1.)</li>
    </ul>
    <h3>Weakness, Resistance &amp; Conditions</h3>
    <p><b>Weakness</b> doubles Active attack damage (×2). <b>Resistance</b> reduces it by 30. Damage to Benched Pokémon ignores Weakness &amp; Resistance.</p>
    <ul>
      <li><b>Asleep</b> — can't attack or retreat; flip between turns to wake up.</li>
      <li><b>Paralyzed</b> — can't attack or retreat; heals after your next turn.</li>
      <li><b>Confused</b> — flip when attacking: tails deals 30 self-damage.</li>
      <li><b>Poisoned</b> — 10 damage between each turn.</li>
      <li><b>Burned</b> — 20 damage between turns, then flip to cure.</li>
    </ul>
    <p>Retreating, switching, or evolving clears all Special Conditions.</p>
  </div>`;
}

// ───────────────────────────── deck builder ─────────────────────────────
function renderBuilder() {
  const b = S.ui.builder;
  if (!b.editing) {
    const list = S.customDecks.map((d) => {
      const err = validateDeck(d.cards);
      return `<div class="seat"><b style="flex:1">${esc(d.name)}</b><span style="color:${err ? 'var(--danger)' : 'var(--ok)'};font-weight:800;font-size:.8rem">${err ? 'incomplete' : '60 ✓'}</span>
        <button class="btn small" data-act="b-export" data-id="${d.id}" title="Copy deck code">📤</button>
        <button class="btn small" data-act="b-edit" data-id="${d.id}">Edit</button>
        <button class="btn small danger" data-act="b-delete" data-id="${d.id}">✕</button></div>`;
    }).join('');
    return `<div class="screen-scroll"><div class="builder">
      <div class="row" style="margin-bottom:14px"><button class="btn small" data-act="b-back">← Back</button><h2 class="grow" style="font-family:var(--head);margin:0">Deck Builder</h2><button class="btn small blue" data-act="b-import">📥 Import code</button></div>
      <div class="panel"><h2>Your Custom Decks</h2>${list || '<p class="info-line">No custom decks yet. Build one from scratch or customize any starter deck!</p>'}</div>
      <div class="panel"><h2>Start a New Deck</h2><div class="stack">
        <button class="btn primary" data-act="b-new">＋ Empty deck</button>
        ${Object.entries(PRESET_DECKS).map(([k, d]) => `<button class="btn" data-act="b-copy" data-preset="${k}">Copy “${esc(d.name)}”</button>`).join('')}
      </div></div></div></div>`;
  }
  const d = b.editing;
  let total = 0, pokes = 0, trainers = 0, energies = 0;
  for (const [id, n] of Object.entries(d.cards)) {
    total += n;
    const c = CARDS[id];
    if (isCreature(c)) pokes += n;
    else if (isTrainer(c)) trainers += n;
    else if (isEnergy(c)) energies += n;
  }
  const err = validateDeck(d.cards);
  const filters = [['all', 'All'], ...TYPES.map((t) => [t, TYPE_INFO[t].name]), ['trainer', 'Trainers'], ['energy', 'Energy']];
  const qText = (b.search || '').trim().toLowerCase();
  const shown = CARD_LIST.filter((c) => {
    if (qText && !c.name.toLowerCase().includes(qText) && !(c.genus || '').toLowerCase().includes(qText)) return false;
    if (b.filter === 'all') return true;
    if (b.filter === 'trainer') return c.kind === 'trainer';
    if (b.filter === 'energy') return c.kind === 'energy';
    return c.kind === 'creature' && c.type === b.filter;
  });
  return `<div class="screen-scroll"><div class="builder">
    <div class="row wrap" style="margin-bottom:10px">
      <button class="btn small" data-act="b-list">← Decks</button>
      <input class="text-input grow" maxlength="40" value="${esc(d.name)}" data-input="deckname" placeholder="Deck name">
      <input class="text-input" style="max-width:210px" value="${esc(b.search || '')}" data-input="bsearch" placeholder="🔍 Search Pokémon…">
    </div>
    <div class="tabs">${filters.map(([k, l]) => `<button class="tab ${b.filter === k ? 'on' : ''}" data-act="b-filter" data-f="${k}">${TYPES.includes(k) ? typeIcon(k) : ''}${l}</button>`).join('')}</div>
    <div class="builder-cards">${shown.map((c) => {
      const q = d.cards[c.id] || 0;
      return `<div class="bcard ${q ? 'has' : ''}"><button style="width:100%" data-act="view-card" data-id="${c.id}">${cardMini(c.id)}</button>
        <div class="qty"><button data-act="b-dec" data-id="${c.id}">−</button><b>${q}</b><button data-act="b-inc" data-id="${c.id}">＋</button></div></div>`;
    }).join('')}</div>
    <div class="builder-foot">
      <span class="count ${err ? '' : 'ok'}">${total}/${DECK_SIZE}</span>
      <div class="deck-stats"><span>⚡${pokes} Pokémon</span><span>·</span><span>🎒${trainers} Trainers</span><span>·</span><span>💎${energies} Energy</span></div>
      <span class="msg-line">${esc(err || 'Deck is ready to battle!')}</span>
      <button class="btn primary" data-act="b-save">Save</button>
    </div>
  </div></div>`;
}

// ───────────────────────────── input ─────────────────────────────
document.addEventListener('input', (e) => {
  const k = e.target.dataset.input;
  if (!k) return;
  if (k === 'name') { S.name = e.target.value; store.set('ptcg-name', S.name); }
  if (k === 'password') { S.password = e.target.value; store.set('ptcg-pass', S.password); }
  if (k === 'code') { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); S.joinCode = e.target.value; }
  if (k === 'room-pin') S.roomPin = e.target.value;
  if (k === 'join-pin') S.joinPin = e.target.value;
  if (k === 'deckname') S.ui.builder.editing.name = e.target.value;
  if (k === 'bsearch') { S.ui.builder.search = e.target.value; render(); }
});

document.addEventListener('change', (e) => {
  if (e.target.dataset.select === 'ai-deck') {
    S.aiDeck = e.target.value;
    store.set('ptcg-ai-deck', S.aiDeck);
  }
  if (e.target.dataset.select === 'rematch-ai-deck') {
    S.ui.rematchAiDeck = e.target.value;
  }
});

document.addEventListener('submit', (e) => {
  if (e.target.dataset.form !== 'chat') return;
  e.preventDefault();
  const input = e.target.elements.text;
  if (input.value.trim()) send({ t: 'chat', text: input.value });
  input.value = '';
});

document.addEventListener('scroll', (e) => { if (e.target.classList?.contains('hand')) S.handScroll = e.target.scrollLeft; }, true);

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const a = el.dataset.act;
  if (a === 'backdrop') {
    if (e.target !== el) return;
    const o = S.ui.overlay;
    if (o?.type === 'prompt') { S.ui.promptDismissed = { ...S.ui.promptDismissed, [o.id]: true }; }
    closeOverlay();
    return;
  }
  const handler = HANDLERS[a];
  if (handler) handler(el, e);
});

function needName() {
  if (!S.name.trim()) { toast('Enter your Trainer name first.', 'error'); document.getElementById('name')?.focus(); return true; }
  return false;
}

function startTarget(label, owner, refs, onPick) {
  S.ui.target = { label, owner, refs, onPick };
  closeOverlay();
  render();
}

const HANDLERS = {
  close: () => closeOverlay(),
  mode: (el) => { S.mode = el.dataset.mode; store.set('ptcg-mode', S.mode); render(); },
  'pick-diff': (el) => { S.aiDifficulty = el.dataset.diff; store.set('ptcg-ai-diff', S.aiDifficulty); render(); },
  'toggle-mute': () => { S.muted = !S.muted; store.set('ptcg-muted', S.muted); render(); },
  'toggle-tutor': () => {
    S.tutor = !S.tutor;
    store.set('ptcg-tutor', S.tutor);
    tutorCache = { view: null, advice: null };
    toast(S.tutor ? '🎓 Tutor Mode ON — Champion AI coaching enabled!' : 'Tutor Mode OFF');
    render();
  },
  'open-tutor': () => openOverlay({ type: 'tutor' }),
  'tutor-do': () => {
    const advice = currentTutor();
    const a = advice?.best?.action;
    if (!a) return;
    closeOverlay();
    if (a.type === 'setup') {
      S.ui.setup = { active: a.active, bench: [...(a.bench || [])] };
      toast('Suggested setup placed! Review the board and tap Ready.');
      render();
      return;
    }
    act(a);
  },
  'tutor-opt': (el) => {
    const advice = currentTutor();
    const opt = advice?.options?.[+el.dataset.idx];
    if (!opt?.action) return;
    closeOverlay();
    act(opt.action);
  },
  'pick-deck': (el) => {
    S.deckChoice = el.dataset.preset ? { preset: el.dataset.preset } : { custom: el.dataset.custom };
    store.set('ptcg-deck', S.deckChoice);
    render();
  },
  'play-ai': () => {
    if (needName()) return;
    send({
      t: 'createAi',
      name: S.name,
      deck: deckSpec(),
      aiDifficulty: S.aiDifficulty,
      aiDeck: S.aiDeck === 'random' ? { random: true } : { preset: S.aiDeck },
      password: S.password,
    });
  },
  create: () => {
    if (!needName()) send({ t: 'create', name: S.name, deck: deckSpec(), roomPin: S.roomPin, password: S.password });
  },
  join: () => {
    if (needName()) return;
    if (S.joinCode.length !== 4) return toast('Enter the 4-letter room code.', 'error');
    send({ t: 'join', code: S.joinCode, name: S.name, deck: deckSpec(), roomPin: S.joinPin, password: S.password });
  },
  share: async (el) => {
    const link = el.dataset.link;
    if (navigator.share) { try { await navigator.share({ title: 'Pokémon TCG Private Arena', text: `Join my Pokémon TCG battle! Code: ${S.room.code}`, url: link }); return; } catch { /* cancelled */ } }
    HANDLERS.copy(el);
  },
  copy: async (el) => {
    try { await navigator.clipboard.writeText(el.dataset.link); toast('Link copied!'); } catch { prompt('Copy this link:', el.dataset.link); }
  },
  leave: () => { send({ t: 'leave' }); goHome(); },
  'go-home': () => {
    if (S.view && S.view.phase !== 'gameover' && !confirm(S.room?.vsAi ? 'Leave this AI battle?' : 'Leave this game? You can rejoin later with the same link on this device.')) return;
    send({ t: 'leave' });
    goHome();
  },
  rules: () => openOverlay({ type: 'rules' }),
  menu: () => openOverlay({ type: 'menu' }),
  log: () => openOverlay({ type: 'log' }),
  chat: () => { S.ui.chatUnread = 0; openOverlay({ type: 'chat' }); render(); },
  emote: (el) => send({ t: 'chat', text: el.dataset.text }),
  concede: () => { if (confirm('Concede this battle?')) { closeOverlay(); act({ type: 'concede' }); } },
  discard: (el) => openOverlay({ type: 'discard', owner: +el.dataset.owner }),
  'view-card': (el) => openOverlay({ type: 'card', id: el.dataset.id }),
  'open-prompt': () => {
    const p = S.view.prompts.find((x) => x.mine);
    if (p) { S.ui.promptDismissed = {}; openOverlay({ type: 'prompt', id: p.id, sel: [] }); }
  },
  'show-gameover': () => openOverlay({ type: 'gameover' }),
  'end-turn': () => act({ type: 'endTurn' }),
  'cancel-target': () => { S.ui.target = null; render(); },

  hand: (el) => {
    if (S.ui.target) { S.ui.target = null; render(); }
    openOverlay({ type: 'hand', uid: el.dataset.uid });
  },
  slot: (el) => {
    const owner = +el.dataset.owner;
    const ref = el.dataset.ref;
    const t = S.ui.target;
    if (t) {
      if (t.owner === owner && t.refs.includes(ref)) t.onPick(ref);
      return;
    }
    const v = S.view;
    if (v.phase === 'setup' && owner === v.you && !me().setupDone) {
      const uid = ref === 'active' ? S.ui.setup.active : S.ui.setup.bench[+ref.split(':')[1]];
      if (!uid) return;
      const id = me().hand.find((h) => h.uid === uid).id;
      S.ui.overlay = { type: 'setupSlot', uid, id };
      overlayRoot.innerHTML = `<div class="overlay" data-act="backdrop"><div class="sheet"><div class="sheet-grip"></div><div class="sheet-head"><h3>${esc(CARDS[id].name)}</h3><button class="btn small" data-act="close">Close</button></div>
        <div class="detail">${cardFull(id)}<div class="acts"><button class="btn" data-act="setup-remove" data-uid="${uid}">Return to hand</button></div></div></div></div>`;
      return;
    }
    openOverlay({ type: 'slot', owner, ref });
  },

  // setup
  'setup-active': (el) => {
    const uid = el.dataset.uid;
    const s = S.ui.setup;
    s.bench = s.bench.filter((u) => u !== uid);
    s.active = uid;
    closeOverlay();
    render();
  },
  'setup-bench': (el) => {
    const s = S.ui.setup;
    if (s.bench.length < MAX_BENCH) s.bench.push(el.dataset.uid);
    closeOverlay();
    render();
  },
  'setup-remove': (el) => {
    const s = S.ui.setup;
    const uid = el.dataset.uid;
    if (s.active === uid) { s.active = s.bench.shift() || null; } else s.bench = s.bench.filter((u) => u !== uid);
    closeOverlay();
    render();
  },
  'setup-done': () => act({ type: 'setup', active: S.ui.setup.active, bench: S.ui.setup.bench }),

  // main phase
  'play-hand': (el) => {
    const uid = el.dataset.uid;
    const id = me().hand.find((h) => h.uid === uid).id;
    const c = CARDS[id];
    const you = S.view.you;
    if (isBasicCreature(c)) { closeOverlay(); return act({ type: 'playBasic', uid }); }
    if (isCreature(c)) {
      const t = evoTargets(id);
      if (t.length === 1) { closeOverlay(); return act({ type: 'evolve', uid, target: t[0].ref }); }
      return startTarget(`Choose which ${c.evolvesFrom} to evolve`, you, t.map((x) => x.ref), (ref) => act({ type: 'evolve', uid, target: ref }));
    }
    if (isEnergy(c)) {
      const t = slotsOf(me());
      if (t.length === 1) { closeOverlay(); return act({ type: 'attachEnergy', uid, target: 'active' }); }
      return startTarget(`Attach ${c.name} to…`, you, t.map((x) => x.ref), (ref) => act({ type: 'attachEnergy', uid, target: ref }));
    }
    closeOverlay();
    act({ type: 'playTrainer', uid });
  },
  attack: (el) => { closeOverlay(); act({ type: 'attack', index: +el.dataset.index }); },
  ability: (el) => { closeOverlay(); act({ type: 'useAbility', target: el.dataset.ref }); },
  retreat: () => {
    const refs = me().bench.map((_, i) => `bench:${i}`);
    startTarget('Choose a Benched Pokémon to switch in', S.view.you, refs, (ref) => act({ type: 'retreat', to: +ref.split(':')[1] }));
  },

  // prompts
  pick: (el) => {
    const ov = S.ui.overlay;
    const p = S.view.prompts.find((x) => x.id === ov.id);
    const k = el.dataset.key;
    if (ov.sel.includes(k)) ov.sel = ov.sel.filter((x) => x !== k);
    else if (p.max === 1) ov.sel = [k];
    else if (ov.sel.length < p.max) ov.sel.push(k);
    renderOverlay();
  },
  'prompt-ok': () => { const ov = S.ui.overlay; closeOverlay(); act({ type: 'respond', id: ov.id, choices: ov.sel }); },
  'prompt-none': () => { const ov = S.ui.overlay; closeOverlay(); act({ type: 'respond', id: ov.id, choices: [] }); },
  'prompt-peek': () => { const ov = S.ui.overlay; S.ui.promptDismissed = { ...S.ui.promptDismissed, [ov.id]: true }; closeOverlay(); },

  // rematch
  rematch: () => {
    const payload = { t: 'rematch', deck: S.ui.rematchPicking ? deckSpec(S.ui.rematchDeck || S.deckChoice) : undefined };
    if (S.ui.rematchPicking && S.room?.vsAi) {
      const diff = S.ui.rematchAiDiff || S.aiDifficulty;
      const aiD = S.ui.rematchAiDeck || S.aiDeck;
      payload.aiDifficulty = diff;
      payload.aiDeck = aiD === 'random' ? { random: true } : { preset: aiD };
    }
    send(payload);
    renderOverlay();
  },
  'rematch-pick': () => {
    S.ui.rematchPicking = true;
    S.ui.rematchDeck = S.deckChoice;
    S.ui.rematchAiDiff = S.room?.aiDifficulty || S.aiDifficulty;
    S.ui.rematchAiDeck = S.aiDeck;
    renderOverlay();
  },
  'pick-rematch-diff': (el) => { S.ui.rematchAiDiff = el.dataset.diff; renderOverlay(); },
  'pick-rematch-deck': (el) => {
    S.ui.rematchDeck = el.dataset.preset ? { preset: el.dataset.preset } : { custom: el.dataset.custom };
    renderOverlay();
  },

  // builder
  'open-builder': () => { S.ui.builder = { editing: null, filter: 'all', search: '' }; S.screen = 'builder'; render(); },
  'b-back': () => { S.screen = 'home'; render(); },
  'b-list': () => { S.ui.builder.editing = null; render(); },
  'b-new': () => { S.ui.builder.editing = { id: `d${Date.now()}`, name: 'My Pokémon Deck', cards: {} }; render(); },
  'b-copy': (el) => {
    const p = PRESET_DECKS[el.dataset.preset];
    S.ui.builder.editing = { id: `d${Date.now()}`, name: `${p.name} (custom)`, cards: { ...p.cards } };
    render();
  },
  'b-edit': (el) => { S.ui.builder.editing = structuredClone(S.customDecks.find((d) => d.id === el.dataset.id)); render(); },
  'b-export': async (el) => {
    const d = S.customDecks.find((x) => x.id === el.dataset.id);
    if (!d) return;
    const code = btoa(unescape(encodeURIComponent(JSON.stringify({ name: d.name, cards: d.cards }))));
    try { await navigator.clipboard.writeText(code); toast('Deck code copied! Share it with your brother.'); }
    catch { prompt('Copy this deck code:', code); }
  },
  'b-import': () => {
    const raw = prompt('Paste a deck code shared by your brother:');
    if (!raw?.trim()) return;
    try {
      const parsed = JSON.parse(decodeURIComponent(escape(atob(raw.trim()))));
      if (!parsed?.cards || typeof parsed.cards !== 'object') throw new Error('bad');
      const d = { id: `d${Date.now()}`, name: String(parsed.name || 'Imported Deck').slice(0, 40), cards: parsed.cards };
      S.customDecks.push(d);
      store.set('ptcg-decks', S.customDecks);
      toast(`Imported "${d.name}"!`);
      render();
    } catch {
      toast('Invalid deck code.', 'error');
    }
  },
  'b-delete': (el) => {
    if (!confirm('Delete this deck?')) return;
    S.customDecks = S.customDecks.filter((d) => d.id !== el.dataset.id);
    store.set('ptcg-decks', S.customDecks);
    if (S.deckChoice.custom === el.dataset.id) { S.deckChoice = { preset: 'charizard' }; store.set('ptcg-deck', S.deckChoice); }
    render();
  },
  'b-filter': (el) => { S.ui.builder.filter = el.dataset.f; render(); },
  'b-inc': (el) => { const d = S.ui.builder.editing.cards; d[el.dataset.id] = (d[el.dataset.id] || 0) + 1; render(); keepScroll(); },
  'b-dec': (el) => { const d = S.ui.builder.editing.cards; if (d[el.dataset.id]) d[el.dataset.id]--; if (!d[el.dataset.id]) delete d[el.dataset.id]; render(); keepScroll(); },
  'b-save': () => {
    const d = S.ui.builder.editing;
    const i = S.customDecks.findIndex((x) => x.id === d.id);
    if (i >= 0) S.customDecks[i] = d; else S.customDecks.push(d);
    store.set('ptcg-decks', S.customDecks);
    const err = validateDeck(d.cards);
    toast(err ? 'Saved (not playable yet — needs exactly 60 cards).' : 'Deck saved! Pick it on the home screen.');
    S.ui.builder.editing = null;
    render();
  },
};

let builderScroll = 0;
document.addEventListener('scroll', (e) => { if (e.target.classList?.contains('screen-scroll') && S.screen === 'builder') builderScroll = e.target.scrollTop; }, true);
function keepScroll() { const el = app.querySelector('.screen-scroll'); if (el) el.scrollTop = builderScroll; }

function goHome() {
  S.session = null;
  store.del('ptcg-session');
  S.room = null;
  S.view = null;
  S.screen = 'home';
  S.ui.overlay = null;
  S.ui.target = null;
  S.chat = [];
  S.lastLogId = 0;
  history.replaceState(null, '', baseAppUrl());
  render();
}

render();
transport.init(() => S.session);
