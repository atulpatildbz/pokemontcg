// Pokémon TCG Private Arena — live multiplayer & AI server.
// Serves the web client, caches official Pokémon artwork locally, and runs authoritative games over WebSockets.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { PRESET_DECKS, expandDeck, validateDeck } from '../shared/cards.js';
import { applyAction, createGame, viewFor } from '../shared/engine.js';
import { AI_DIFFICULTIES, aiTrainerName, chooseAiAction } from '../shared/ai.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = +process.env.PORT || 3000;
const PASSWORD = process.env.GAME_PASSWORD || '';
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'data', 'rooms.json');
const ART_CACHE_DIR = process.env.ART_CACHE_DIR || path.join(path.dirname(DATA_FILE), 'art-cache');
const AI_FAST = process.env.AI_FAST === '1';
const ROOM_TTL_MS = 1000 * 60 * 60 * 24 * 3;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon',
};

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return null;
}

// ───────────────────────────── artwork proxy & local disk cache ─────────────────────────────
const inflightArt = new Map();

async function fetchArt(dex) {
  const file = path.join(ART_CACHE_DIR, `${dex}.png`);
  try {
    return await fs.promises.readFile(file);
  } catch { /* cache miss */ }

  if (!inflightArt.has(dex)) {
    const p = (async () => {
      const url = `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${dex}.png`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = Buffer.from(await resp.arrayBuffer());
      await fs.promises.mkdir(ART_CACHE_DIR, { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await fs.promises.writeFile(tmp, buf);
      await fs.promises.rename(tmp, file);
      return buf;
    })().finally(() => inflightArt.delete(dex));
    inflightArt.set(dex, p);
  }
  return inflightArt.get(dex);
}

// ───────────────────────────── static files & API ─────────────────────────────
function serveStatic(req, res) {
  const url = new URL(req.url, 'http://x');
  let rel = decodeURIComponent(url.pathname);

  if (rel === '/api/config') {
    const lanIp = getLanIp();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({
      passwordRequired: !!PASSWORD,
      lanUrl: lanIp ? `http://${lanIp}:${PORT}` : null,
    }));
  }

  const artMatch = /^\/api\/art\/(\d+)\.png$/.exec(rel);
  if (artMatch) {
    const dex = +artMatch[1];
    if (dex < 1 || dex > 1025) { res.writeHead(404); return res.end('Not found'); }
    fetchArt(dex).then((buf) => {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable' });
      res.end(buf);
    }).catch(() => {
      res.writeHead(502);
      res.end('Artwork unavailable');
    });
    return;
  }

  if (rel === '/healthz') { res.writeHead(200); return res.end('ok'); }

  let base = path.join(ROOT, 'public');
  if (rel.startsWith('/shared/')) { base = path.join(ROOT, 'shared'); rel = rel.slice('/shared'.length); }
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(base, rel));
  if (!file.startsWith(base + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) {
      if (!path.extname(rel)) return fs.readFile(path.join(ROOT, 'public', 'index.html'), (e2, html) => {
        if (e2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
        res.end(html);
      });
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
}

// ───────────────────────────── rooms ─────────────────────────────
/** @type {Map<string, any>} */
const rooms = new Map();
const sockets = new Map(); // ws -> { code, seat }
const aiTimers = new Map(); // code -> timeout handle

function loadRooms() {
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const r of data) rooms.set(r.code, r);
    console.log(`Restored ${rooms.size} room(s).`);
  } catch { /* first run */ }
}

let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify([...rooms.values()]));
      fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
    } catch (e) { console.error('save failed', e.message); }
  }, 1000);
}

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += A[crypto.randomInt(A.length)];
    if (!rooms.has(c)) return c;
  }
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
  return keys[crypto.randomInt(keys.length)];
}

const cleanName = (n) => String(n || '').trim().slice(0, 20) || 'Trainer';
const cleanPin = (p) => String(p || '').trim().slice(0, 16);

function connectedSeat(code, seat, room) {
  if (room?.seats[seat]?.isAi) return true;
  for (const info of sockets.values()) if (info.code === code && info.seat === seat) return true;
  return false;
}

function roomInfo(room) {
  return {
    code: room.code,
    started: !!room.game,
    rematch: room.rematch,
    hasPin: !!room.pin,
    vsAi: room.seats.some((s) => s?.isAi),
    aiDifficulty: room.seats.find((s) => s?.isAi)?.difficulty || null,
    players: room.seats.map((s, i) => (s
      ? { name: s.name, deckName: s.deck.name, connected: connectedSeat(room.code, i, room), isAi: !!s.isAi }
      : null)),
  };
}

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function broadcast(room) {
  const info = roomInfo(room);
  for (const [ws, s] of sockets) {
    if (s.code !== room.code) continue;
    send(ws, { t: 'room', room: info, view: room.game ? viewFor(room.game, s.seat) : null });
  }
}

function broadcastChat(room, seat, text) {
  const out = { t: 'chat', seat, from: room.seats[seat].name, text, at: Date.now() };
  for (const [w, s] of sockets) if (s.code === room.code) send(w, out);
}

function clearAiTimer(code) {
  const t = aiTimers.get(code);
  if (t) { clearTimeout(t); aiTimers.delete(code); }
}

function aiNeedsMove(game, aiSeat) {
  if (!game || game.phase === 'gameover') return false;
  if (game.prompts.length) return game.prompts.some((pr) => pr.player === aiSeat);
  if (game.phase === 'setup') return !game.players[aiSeat].setupDone;
  if (game.phase === 'playing') return game.current === aiSeat && !game.stage;
  return false;
}

function scheduleAi(room) {
  const aiSeat = room.seats.findIndex((s) => s?.isAi);
  if (aiSeat < 0 || !room.game) return;
  if (!aiNeedsMove(room.game, aiSeat)) return;
  if (aiTimers.has(room.code)) return;

  const diff = room.seats[aiSeat].difficulty || 'medium';
  const delay = AI_FAST ? 15 : (AI_DIFFICULTIES[diff]?.delayMs || 600);

  const timer = setTimeout(() => {
    aiTimers.delete(room.code);
    if (!rooms.has(room.code) || !room.game) return;
    if (!aiNeedsMove(room.game, aiSeat)) return;

    const action = chooseAiAction(room.game, aiSeat, diff);
    if (!action) return;
    const prevPhase = room.game.phase;
    const r = applyAction(room.game, aiSeat, action);
    if (!r.ok) {
      console.error('AI action failed:', r.error, action);
      return;
    }
    room.game = r.state;
    touch(room);
    broadcast(room);

    if (prevPhase !== 'gameover' && room.game.phase === 'gameover') {
      const gg = room.game.winner === aiSeat
        ? 'Good game! Want a rematch?'
        : 'Well played! You beat me fair and square — rematch?';
      broadcastChat(room, aiSeat, gg);
      return;
    }
    scheduleAi(room);
  }, delay);
  aiTimers.set(room.code, timer);
}

function startGame(room) {
  clearAiTimer(room.code);
  room.game = createGame({
    seed: crypto.randomInt(2 ** 31),
    players: room.seats.map((s) => ({ name: s.name, deck: expandDeck(s.deck.cards) })),
  });
  room.rematch = [false, false];
}

function touch(room) {
  room.updated = Date.now();
  saveSoon();
}

// ───────────────────────────── message handling ─────────────────────────────
function handle(ws, msg) {
  const me = sockets.get(ws);
  switch (msg.t) {
    case 'create': {
      if (PASSWORD && msg.password !== PASSWORD) return send(ws, { t: 'error', msg: 'Wrong game password.' });
      const deck = resolveDeck(msg.deck);
      if (deck.error) return send(ws, { t: 'error', msg: deck.error });
      const code = newCode();
      const token = crypto.randomUUID();
      const pin = cleanPin(msg.roomPin);
      const room = { code, pin, seats: [{ name: cleanName(msg.name), token, deck }, null], game: null, rematch: [false, false], updated: Date.now() };
      rooms.set(code, room);
      sockets.set(ws, { code, seat: 0 });
      send(ws, { t: 'joined', code, token, seat: 0 });
      touch(room);
      return broadcast(room);
    }
    case 'createAi': {
      if (PASSWORD && msg.password !== PASSWORD) return send(ws, { t: 'error', msg: 'Wrong game password.' });
      const deck = resolveDeck(msg.deck);
      if (deck.error) return send(ws, { t: 'error', msg: deck.error });
      const diff = AI_DIFFICULTIES[msg.aiDifficulty] ? msg.aiDifficulty : 'medium';
      const aiPreset = pickAiPreset(msg.aiDeck);
      const aiDeckObj = PRESET_DECKS[aiPreset];
      const code = newCode();
      const token = crypto.randomUUID();
      const room = {
        code, pin: '',
        seats: [
          { name: cleanName(msg.name), token, deck },
          { name: aiTrainerName(diff, aiPreset), token: null, isAi: true, difficulty: diff, presetKey: aiPreset, deck: { name: aiDeckObj.name, cards: aiDeckObj.cards, preset: aiPreset } },
        ],
        game: null, rematch: [false, false], updated: Date.now(),
      };
      rooms.set(code, room);
      sockets.set(ws, { code, seat: 0 });
      send(ws, { t: 'joined', code, token, seat: 0 });
      startGame(room);
      touch(room);
      broadcast(room);
      broadcastChat(room, 1, `Let's have a great battle! I'm using ${aiDeckObj.name}.`);
      scheduleAi(room);
      return;
    }
    case 'join': {
      if (PASSWORD && msg.password !== PASSWORD) return send(ws, { t: 'error', msg: 'Wrong game password.' });
      const room = rooms.get(String(msg.code || '').toUpperCase().trim());
      if (!room) return send(ws, { t: 'error', msg: 'No game with that code. Check the code and try again.' });
      if (room.pin && cleanPin(msg.roomPin) !== room.pin) {
        return send(ws, { t: 'error', msg: 'This private room requires the room PIN.', needPin: true });
      }
      const seat = room.seats.findIndex((s) => !s);
      if (seat < 0) return send(ws, { t: 'error', msg: 'That game already has two players.' });
      const deck = resolveDeck(msg.deck);
      if (deck.error) return send(ws, { t: 'error', msg: deck.error });
      const token = crypto.randomUUID();
      room.seats[seat] = { name: cleanName(msg.name), token, deck };
      sockets.set(ws, { code: room.code, seat });
      send(ws, { t: 'joined', code: room.code, token, seat });
      if (room.seats.every(Boolean) && !room.game) startGame(room);
      touch(room);
      return broadcast(room);
    }
    case 'rejoin': {
      const room = rooms.get(String(msg.code || '').toUpperCase());
      const seat = room ? room.seats.findIndex((s) => s && !s.isAi && s.token === msg.token) : -1;
      if (seat < 0) return send(ws, { t: 'rejoinFailed' });
      sockets.set(ws, { code: room.code, seat });
      send(ws, { t: 'joined', code: room.code, token: msg.token, seat });
      broadcast(room);
      scheduleAi(room);
      return;
    }
    case 'action': {
      const room = me && rooms.get(me.code);
      if (!room?.game) return send(ws, { t: 'actionError', msg: 'The game has not started.' });
      const r = applyAction(room.game, me.seat, msg.action);
      if (!r.ok) return send(ws, { t: 'actionError', msg: r.error });
      room.game = r.state;
      touch(room);
      broadcast(room);
      scheduleAi(room);
      return;
    }
    case 'rematch': {
      const room = me && rooms.get(me.code);
      if (!room?.game || room.game.phase !== 'gameover') return;
      if (msg.deck) {
        const deck = resolveDeck(msg.deck);
        if (deck.error) return send(ws, { t: 'error', msg: deck.error });
        room.seats[me.seat].deck = deck;
      }
      const aiSeat = room.seats.findIndex((s) => s?.isAi);
      if (aiSeat >= 0) {
        if (msg.aiDifficulty && AI_DIFFICULTIES[msg.aiDifficulty]) {
          room.seats[aiSeat].difficulty = msg.aiDifficulty;
        }
        if (msg.aiDeck) {
          const pKey = pickAiPreset(msg.aiDeck);
          const d = PRESET_DECKS[pKey];
          room.seats[aiSeat].presetKey = pKey;
          room.seats[aiSeat].deck = { name: d.name, cards: d.cards, preset: pKey };
          room.seats[aiSeat].name = aiTrainerName(room.seats[aiSeat].difficulty, pKey);
        }
        room.rematch[aiSeat] = true;
      }
      room.rematch[me.seat] = true;
      if (room.rematch.every(Boolean)) {
        startGame(room);
        touch(room);
        broadcast(room);
        scheduleAi(room);
        return;
      }
      touch(room);
      return broadcast(room);
    }
    case 'chat': {
      const room = me && rooms.get(me.code);
      const text = String(msg.text || '').trim().slice(0, 200);
      if (!room || !text) return;
      broadcastChat(room, me.seat, text);
      return;
    }
    case 'leave': {
      const room = me && rooms.get(me.code);
      sockets.delete(ws);
      if (room && room.seats.some((s) => s?.isAi)) {
        clearAiTimer(room.code);
        rooms.delete(room.code);
        saveSoon();
      } else if (room && !room.game) {
        room.seats[me.seat] = null;
        if (!room.seats.some(Boolean)) rooms.delete(room.code);
        else broadcast(room);
        saveSoon();
      } else if (room) broadcast(room);
      return;
    }
    case 'ping':
      return send(ws, { t: 'pong' });
    default:
      return send(ws, { t: 'error', msg: 'Unknown message.' });
  }
}

// ───────────────────────────── boot ─────────────────────────────
loadRooms();
const server = http.createServer(serveStatic);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    try { handle(ws, msg); } catch (e) {
      console.error(e);
      send(ws, { t: 'error', msg: 'Server error — please try again.' });
    }
  });
  ws.on('close', () => {
    const me = sockets.get(ws);
    sockets.delete(ws);
    const room = me && rooms.get(me.code);
    if (room) broadcast(room);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.updated > ROOM_TTL_MS) {
      clearAiTimer(code);
      rooms.delete(code);
    }
  }
}, 30000);

server.listen(PORT, () => {
  const lanIp = getLanIp();
  console.log(`Pokémon TCG Private Arena running at http://localhost:${PORT}`);
  if (lanIp) console.log(`LAN / Same Wi-Fi link: http://${lanIp}:${PORT}`);
  if (PASSWORD) console.log('Server game password is enabled.');
});
