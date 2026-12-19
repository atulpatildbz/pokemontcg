// Dual-mode transport for Pokémon TCG Private Arena.
// 1) Server Mode: connects over WebSockets (/ws) when hosted by Node (npm start / Render / Docker).
// 2) Static / GitHub Pages Mode: runs AI battles 100% locally in-browser and 2-player Private Rooms
//    peer-to-peer over WebRTC (PeerJS) with an authoritative host engine (hidden info stripped).
import { PRESET_DECKS, expandDeck, validateDeck } from './shared/cards.js';
import { applyAction, createGame, viewFor } from './shared/engine.js';
import { AI_DIFFICULTIES, aiTrainerName, chooseAiAction } from './shared/ai.js';
import { setArtMode } from './shared/art.js';

const PEER_PREFIX = 'ptcg-priv-';
const PEERJS_CDN = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

let peerJsPromise = null;
function loadPeerJs() {
  if (window.Peer) return Promise.resolve(window.Peer);
  if (!peerJsPromise) {
    peerJsPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = PEERJS_CDN;
      s.async = true;
      s.onload = () => (window.Peer ? resolve(window.Peer) : reject(new Error('PeerJS failed to load')));
      s.onerror = () => reject(new Error('Could not load PeerJS for P2P multiplayer'));
      document.head.appendChild(s);
    });
  }
  return peerJsPromise;
}

const cleanName = (n) => String(n || '').trim().slice(0, 20) || 'Trainer';
const cleanPin = (p) => String(p || '').trim().slice(0, 16);

function randomCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c = '';
  for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)];
  return c;
}

function randomToken() {
  return (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

function resolveDeck(spec) {
  if (spec?.preset && PRESET_DECKS[spec.preset]) {
    const d = PRESET_DECKS[spec.preset];
    return { name: d.name, cards: d.cards, preset: spec.preset };
  }
  if (spec?.cards) {
    const err = validateDeck(spec.cards);
    if (err) return { error: err };
    return { name: String(spec.name || 'Custom Deck').slice(0, 40), cards: spec.cards };
  }
  return { error: 'Pick a deck first.' };
}

function pickAiPreset(spec) {
  const keys = Object.keys(PRESET_DECKS);
  if (spec?.preset && PRESET_DECKS[spec.preset]) return spec.preset;
  return keys[Math.floor(Math.random() * keys.length)];
}

export function createTransport({ onMessage, onStatus, onConfig }) {
  let mode = null; // 'ws' | 'static'
  let ws = null;
  let wsReconnecting = false;

  // ── Static / Local / P2P state ──
  let localRoom = null; // { code, pin, seats: [seat0, seat1], game, rematch, isHost, peer, conn }
  let aiTimer = null;
  let guestPeer = null;
  let guestConn = null;

  function emit(msg) {
    setTimeout(() => onMessage(msg), 0);
  }

  function clearAi() {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
  }

  function cleanupP2P() {
    clearAi();
    if (localRoom?.conn) { try { localRoom.conn.close(); } catch { /* ignore */ } }
    if (localRoom?.peer) { try { localRoom.peer.destroy(); } catch { /* ignore */ } }
    if (guestConn) { try { guestConn.close(); } catch { /* ignore */ } }
    if (guestPeer) { try { guestPeer.destroy(); } catch { /* ignore */ } }
    localRoom = null;
    guestConn = null;
    guestPeer = null;
  }

  function roomInfo(r) {
    return {
      code: r.code,
      started: !!r.game,
      rematch: r.rematch,
      hasPin: !!r.pin,
      vsAi: r.seats.some((s) => s?.isAi),
      aiDifficulty: r.seats.find((s) => s?.isAi)?.difficulty || null,
      p2p: !r.seats.some((s) => s?.isAi),
      players: r.seats.map((s, i) => (s
        ? {
          name: s.name,
          deckName: s.deck.name,
          connected: i === 0 || !!s.isAi || !!r.conn?.open,
          isAi: !!s.isAi,
        }
        : null)),
    };
  }

  function broadcastLocalRoom() {
    if (!localRoom) return;
    const info = roomInfo(localRoom);
    emit({ t: 'room', room: info, view: localRoom.game ? viewFor(localRoom.game, 0) : null });
    if (localRoom.conn?.open && localRoom.seats[1]) {
      localRoom.conn.send({ t: 'room', room: info, view: localRoom.game ? viewFor(localRoom.game, 1) : null });
    }
  }

  function broadcastLocalChat(seat, text) {
    if (!localRoom || !localRoom.seats[seat]) return;
    const out = { t: 'chat', seat, from: localRoom.seats[seat].name, text, at: Date.now() };
    emit(out);
    if (localRoom.conn?.open) localRoom.conn.send(out);
  }

  function startLocalGame(r) {
    clearAi();
    r.game = createGame({
      seed: (Math.random() * 2 ** 31) | 0,
      players: r.seats.map((s) => ({ name: s.name, deck: expandDeck(s.deck.cards) })),
    });
    r.rematch = [false, false];
  }

  function aiNeedsMove(game, aiSeat) {
    if (!game || game.phase === 'gameover') return false;
    if (game.prompts.length) return game.prompts.some((pr) => pr.player === aiSeat);
    if (game.phase === 'setup') return !game.players[aiSeat].setupDone;
    if (game.phase === 'playing') return game.current === aiSeat && !game.stage;
    return false;
  }

  function scheduleLocalAi() {
    if (!localRoom?.game) return;
    const aiSeat = localRoom.seats.findIndex((s) => s?.isAi);
    if (aiSeat < 0 || !aiNeedsMove(localRoom.game, aiSeat) || aiTimer) return;
    const diff = localRoom.seats[aiSeat].difficulty || 'medium';
    const delay = AI_DIFFICULTIES[diff]?.delayMs || 520;

    aiTimer = setTimeout(() => {
      aiTimer = null;
      if (!localRoom?.game || !aiNeedsMove(localRoom.game, aiSeat)) return;
      const action = chooseAiAction(localRoom.game, aiSeat, diff);
      if (!action) return;
      const prevPhase = localRoom.game.phase;
      const r = applyAction(localRoom.game, aiSeat, action);
      if (!r.ok) return;
      localRoom.game = r.state;
      broadcastLocalRoom();
      if (prevPhase !== 'gameover' && localRoom.game.phase === 'gameover') {
        const gg = localRoom.game.winner === aiSeat
          ? 'Good game! Want a rematch?'
          : 'Well played! You beat me fair and square — rematch?';
        broadcastLocalChat(aiSeat, gg);
        return;
      }
      scheduleLocalAi();
    }, delay);
  }

  // Handle incoming messages from Guest (seat 1) over WebRTC DataChannel
  function handleGuestMessage(conn, msg) {
    const r = localRoom;
    if (!r) return;
    switch (msg.t) {
      case 'join': {
        if (r.pin && cleanPin(msg.roomPin) !== r.pin) {
          conn.send({ t: 'error', msg: 'This private room requires the room PIN.', needPin: true });
          return;
        }
        if (r.seats[1]) {
          conn.send({ t: 'error', msg: 'That game already has two players.' });
          return;
        }
        const deck = resolveDeck(msg.deck);
        if (deck.error) { conn.send({ t: 'error', msg: deck.error }); return; }
        const token = randomToken();
        r.seats[1] = { name: cleanName(msg.name), token, deck };
        r.conn = conn;
        conn.send({ t: 'joined', code: r.code, token, seat: 1 });
        if (!r.game) startLocalGame(r);
        broadcastLocalRoom();
        return;
      }
      case 'rejoin': {
        if (r.seats[1] && r.seats[1].token === msg.token) {
          r.conn = conn;
          conn.send({ t: 'joined', code: r.code, token: msg.token, seat: 1 });
          broadcastLocalRoom();
        } else {
          conn.send({ t: 'rejoinFailed' });
        }
        return;
      }
      case 'action': {
        if (!r.game) { conn.send({ t: 'actionError', msg: 'The game has not started.' }); return; }
        const res = applyAction(r.game, 1, msg.action);
        if (!res.ok) { conn.send({ t: 'actionError', msg: res.error }); return; }
        r.game = res.state;
        broadcastLocalRoom();
        return;
      }
      case 'rematch': {
        if (!r.game || r.game.phase !== 'gameover') return;
        if (msg.deck) {
          const deck = resolveDeck(msg.deck);
          if (deck.error) { conn.send({ t: 'error', msg: deck.error }); return; }
          r.seats[1].deck = deck;
        }
        r.rematch[1] = true;
        if (r.rematch.every(Boolean)) startLocalGame(r);
        broadcastLocalRoom();
        return;
      }
      case 'chat': {
        const text = String(msg.text || '').trim().slice(0, 200);
        if (text) broadcastLocalChat(1, text);
        return;
      }
      case 'leave': {
        if (r.conn === conn) r.conn = null;
        broadcastLocalRoom();
        return;
      }
      default:
    }
  }

  async function hostP2PRoom(msg) {
    const deck = resolveDeck(msg.deck);
    if (deck.error) return emit({ t: 'error', msg: deck.error });
    cleanupP2P();

    let Peer;
    try { Peer = await loadPeerJs(); } catch (e) { return emit({ t: 'error', msg: e.message }); }

    const attemptOpen = (triesLeft) => {
      const code = randomCode();
      const peer = new Peer(`${PEER_PREFIX}${code}`, { config: { iceServers: ICE_SERVERS } });
      let opened = false;

      peer.on('open', () => {
        opened = true;
        const token = randomToken();
        localRoom = {
          code,
          pin: cleanPin(msg.roomPin),
          seats: [{ name: cleanName(msg.name), token, deck }, null],
          game: null,
          rematch: [false, false],
          isHost: true,
          peer,
          conn: null,
        };
        emit({ t: 'joined', code, token, seat: 0 });
        broadcastLocalRoom();
      });

      peer.on('connection', (conn) => {
        conn.on('data', (data) => { if (data && typeof data === 'object') handleGuestMessage(conn, data); });
        conn.on('close', () => {
          if (localRoom?.conn === conn) {
            localRoom.conn = null;
            broadcastLocalRoom();
          }
        });
      });

      peer.on('error', (err) => {
        if (!opened && err?.type === 'unavailable-id' && triesLeft > 0) {
          peer.destroy();
          attemptOpen(triesLeft - 1);
          return;
        }
        emit({ t: 'error', msg: `Connection error: ${err?.message || err?.type || 'check internet connection'}` });
      });
    };

    attemptOpen(4);
  }

  async function joinP2PRoom(msg) {
    const code = String(msg.code || '').toUpperCase().trim();
    if (code.length !== 4) return emit({ t: 'error', msg: 'Enter the 4-letter room code.' });
    if (msg.t === 'join') {
      const deck = resolveDeck(msg.deck);
      if (deck.error) return emit({ t: 'error', msg: deck.error });
    }
    cleanupP2P();

    let Peer;
    try { Peer = await loadPeerJs(); } catch (e) { return emit({ t: 'error', msg: e.message }); }

    const peer = new Peer(undefined, { config: { iceServers: ICE_SERVERS } });
    guestPeer = peer;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanupP2P();
        if (msg.t === 'rejoin') emit({ t: 'rejoinFailed' });
        else emit({ t: 'error', msg: 'Could not reach room — check the 4-letter code and make sure your brother kept the room open.' });
      }
    }, 12000);

    peer.on('open', () => {
      const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
      guestConn = conn;

      conn.on('open', () => {
        settled = true;
        clearTimeout(timer);
        conn.send(msg);
      });

      conn.on('data', (data) => {
        if (data && typeof data === 'object') onMessage(data);
      });

      conn.on('close', () => {
        if (guestConn === conn) {
          guestConn = null;
          emit({ t: 'error', msg: 'Disconnected from host.' });
        }
      });

      conn.on('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (msg.t === 'rejoin') emit({ t: 'rejoinFailed' });
          else emit({ t: 'error', msg: 'Failed to connect to room.' });
        }
      });
    });

    peer.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (msg.t === 'rejoin') emit({ t: 'rejoinFailed' });
        else if (err?.type === 'peer-unavailable') emit({ t: 'error', msg: 'No active room with that code. Ask your brother to create a room first.' });
        else emit({ t: 'error', msg: `Connection error: ${err?.message || err?.type || 'try again'}` });
      }
    });
  }

  function handleStaticSend(msg) {
    // If we are a Guest connected to Host via WebRTC, forward gameplay messages to Host
    if (guestConn?.open && ['action', 'rematch', 'chat', 'leave'].includes(msg.t)) {
      guestConn.send(msg);
      if (msg.t === 'leave') cleanupP2P();
      return;
    }

    switch (msg.t) {
      case 'createAi': {
        const deck = resolveDeck(msg.deck);
        if (deck.error) return emit({ t: 'error', msg: deck.error });
        cleanupP2P();
        const diff = AI_DIFFICULTIES[msg.aiDifficulty] ? msg.aiDifficulty : 'medium';
        const aiPreset = pickAiPreset(msg.aiDeck);
        const aiDeckObj = PRESET_DECKS[aiPreset];
        const code = randomCode();
        const token = randomToken();
        localRoom = {
          code,
          pin: '',
          seats: [
            { name: cleanName(msg.name), token, deck },
            { name: aiTrainerName(diff, aiPreset), token: null, isAi: true, difficulty: diff, presetKey: aiPreset, deck: { name: aiDeckObj.name, cards: aiDeckObj.cards, preset: aiPreset } },
          ],
          game: null,
          rematch: [false, false],
          isHost: true,
        };
        emit({ t: 'joined', code, token, seat: 0 });
        startLocalGame(localRoom);
        broadcastLocalRoom();
        broadcastLocalChat(1, `Let's have a great battle! I'm using ${aiDeckObj.name}.`);
        scheduleLocalAi();
        return;
      }
      case 'create':
        hostP2PRoom(msg);
        return;
      case 'join':
      case 'rejoin':
        joinP2PRoom(msg);
        return;
      case 'action': {
        if (!localRoom?.game) return emit({ t: 'actionError', msg: 'The game has not started.' });
        const r = applyAction(localRoom.game, 0, msg.action);
        if (!r.ok) return emit({ t: 'actionError', msg: r.error });
        localRoom.game = r.state;
        broadcastLocalRoom();
        scheduleLocalAi();
        return;
      }
      case 'rematch': {
        if (!localRoom?.game || localRoom.game.phase !== 'gameover') return;
        if (msg.deck) {
          const deck = resolveDeck(msg.deck);
          if (deck.error) return emit({ t: 'error', msg: deck.error });
          localRoom.seats[0].deck = deck;
        }
        const aiSeat = localRoom.seats.findIndex((s) => s?.isAi);
        if (aiSeat >= 0) {
          if (msg.aiDifficulty && AI_DIFFICULTIES[msg.aiDifficulty]) localRoom.seats[aiSeat].difficulty = msg.aiDifficulty;
          if (msg.aiDeck) {
            const pKey = pickAiPreset(msg.aiDeck);
            const d = PRESET_DECKS[pKey];
            localRoom.seats[aiSeat].presetKey = pKey;
            localRoom.seats[aiSeat].deck = { name: d.name, cards: d.cards, preset: pKey };
            localRoom.seats[aiSeat].name = aiTrainerName(localRoom.seats[aiSeat].difficulty, pKey);
          }
          localRoom.rematch[aiSeat] = true;
        }
        localRoom.rematch[0] = true;
        if (localRoom.rematch.every(Boolean)) {
          startLocalGame(localRoom);
          broadcastLocalRoom();
          scheduleLocalAi();
        } else {
          broadcastLocalRoom();
        }
        return;
      }
      case 'chat': {
        const text = String(msg.text || '').trim().slice(0, 200);
        if (localRoom && text) broadcastLocalChat(0, text);
        return;
      }
      case 'leave':
        cleanupP2P();
        return;
      default:
    }
  }

  // ── WebSocket mode (Node server) ──
  function connectWs(initialRejoin) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      onStatus({ connected: true, mode: 'ws' });
      const sess = initialRejoin?.();
      if (sess) ws.send(JSON.stringify({ t: 'rejoin', code: sess.code, token: sess.token }));
    };
    ws.onclose = () => {
      onStatus({ connected: false, mode: 'ws' });
      if (!wsReconnecting) {
        wsReconnecting = true;
        setTimeout(() => { wsReconnecting = false; connectWs(initialRejoin); }, 1500);
      }
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  }

  async function init(getSavedSession) {
    // Detect whether a live Node backend exists at ./api/config
    let serverCfg = null;
    if (!location.hostname.endsWith('github.io') && location.protocol !== 'file:') {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1800);
        const r = await fetch('./api/config', { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(t);
        if (r.ok) {
          const j = await r.json();
          if (typeof j.passwordRequired === 'boolean') serverCfg = j;
        }
      } catch { /* static host */ }
    }

    if (serverCfg) {
      mode = 'ws';
      setArtMode('proxy');
      onConfig({ ...serverCfg, staticMode: false });
      connectWs(getSavedSession);
    } else {
      mode = 'static';
      setArtMode('cdn');
      onConfig({ passwordRequired: false, lanUrl: null, staticMode: true });
      onStatus({ connected: true, mode: 'static' });
      // Clear stale local-AI sessions on refresh; only attempt rejoin if guest had a P2P seat 1
      const sess = getSavedSession?.();
      if (sess && sess.seat === 1 && sess.p2p) {
        joinP2PRoom({ t: 'rejoin', code: sess.code, token: sess.token });
      } else if (sess) {
        emit({ t: 'rejoinFailed' });
      }
    }
  }

  function send(msg) {
    if (mode === 'ws') {
      if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
      else emit({ t: 'error', msg: 'Not connected — reconnecting…' });
    } else if (mode === 'static') {
      handleStaticSend(msg);
    } else {
      // Still initializing — retry briefly
      setTimeout(() => send(msg), 120);
    }
  }

  return { init, send, getMode: () => mode };
}
