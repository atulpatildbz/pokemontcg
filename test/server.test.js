import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { CARDS } from '../shared/cards.js';

const PORT = 3900 + Math.floor(Math.random() * 90);

function client() {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); }
  });
  return {
    ws,
    open: () => new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    wait: (pred, ms = 5000) => new Promise((res, rej) => {
      const hit = inbox.find(pred);
      if (hit) { inbox.splice(inbox.indexOf(hit), 1); return res(hit); }
      const w = { pred, res };
      waiters.push(w);
      setTimeout(() => rej(new Error('timeout waiting for message')), ms);
    }),
    drain: () => inbox.splice(0),
  };
}

test('private rooms with PIN, multiplayer turns, reconnect, AI battle, and artwork cache', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ptcg-'));
  const artDir = path.join(dir, 'art-cache');
  const srv = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE: path.join(dir, 'rooms.json'), ART_CACHE_DIR: artDir, AI_FAST: '1' },
    stdio: 'pipe',
  });
  try {
    await new Promise((r) => srv.stdout.on('data', (d) => d.toString().includes('running') && r()));

    // Static & API endpoints
    const res = await fetch(`http://localhost:${PORT}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /Pokémon TCG/);
    assert.equal((await fetch(`http://localhost:${PORT}/shared/engine.js`)).status, 200);
    assert.equal((await fetch(`http://localhost:${PORT}/shared/ai.js`)).status, 200);
    assert.equal((await fetch(`http://localhost:${PORT}/room/ABCD`)).status, 200);

    const cfg = await (await fetch(`http://localhost:${PORT}/api/config`)).json();
    assert.equal(cfg.passwordRequired, false);

    // Official artwork cache proxy (Pikachu #25)
    const artRes = await fetch(`http://localhost:${PORT}/api/art/25.png`);
    assert.equal(artRes.status, 200);
    assert.equal(artRes.headers.get('content-type'), 'image/png');
    const buf = Buffer.from(await artRes.arrayBuffer());
    assert.ok(buf.length > 5000, 'Pikachu artwork should be a valid PNG');
    assert.ok(existsSync(path.join(artDir, '25.png')), 'Artwork should be cached locally on disk');

    // ── 1. Two-player private room with secret Room PIN ──
    const a = client();
    const b = client();
    await Promise.all([a.open(), b.open()]);
    a.send({ t: 'create', name: 'Atul', deck: { preset: 'charizard' }, roomPin: '1234' });
    const ja = await a.wait((m) => m.t === 'joined');

    // Joining without PIN is blocked
    b.send({ t: 'join', code: ja.code.toLowerCase(), name: 'Brother', deck: { preset: 'pikachu' } });
    const pinErr = await b.wait((m) => m.t === 'error');
    assert.equal(pinErr.needPin, true);

    // Joining with correct PIN succeeds
    b.send({ t: 'join', code: ja.code.toLowerCase(), name: 'Brother', deck: { preset: 'pikachu' }, roomPin: '1234' });
    const jb = await b.wait((m) => m.t === 'joined');
    assert.equal(jb.seat, 1);

    const view = async (c, pred = () => true) => (await c.wait((m) => m.t === 'room' && m.view && pred(m.view))).view;
    let va = await view(a);
    let vb = await view(b);
    assert.equal(va.phase, 'setup');
    assert.equal(va.players[1].hand, null, 'opponent hand hidden');
    assert.ok(va.players[0].hand.length >= 7);

    const setup = (v) => {
      const basics = v.players[v.you].hand.filter((h) => CARDS[h.id].kind === 'creature' && CARDS[h.id].stage === 0);
      return { type: 'setup', active: basics[0].uid, bench: basics.slice(1, 3).map((h) => h.uid) };
    };
    a.send({ t: 'action', action: setup(va) });
    b.send({ t: 'action', action: setup(vb) });
    va = await view(a, (v) => v.phase === 'playing');
    vb = await view(b, (v) => v.phase === 'playing');
    assert.equal(va.turn, 1);

    // Out-of-turn action rejected
    const notMe = va.current === 0 ? b : a;
    notMe.send({ t: 'action', action: { type: 'endTurn' } });
    const err = await notMe.wait((m) => m.t === 'actionError');
    assert.match(err.msg, /not your turn/);

    // Advance 4 turns
    for (let i = 0; i < 4; i++) {
      const cur = va.current === 0 ? a : b;
      a.drain(); b.drain();
      cur.send({ t: 'action', action: { type: 'endTurn' } });
      va = await view(a);
    }
    assert.equal(va.turn, 5);

    // Reconnect player B with token
    b.ws.close();
    const b2 = client();
    await b2.open();
    b2.send({ t: 'rejoin', code: jb.code, token: jb.token });
    const rj = await b2.wait((m) => m.t === 'joined');
    assert.equal(rj.seat, 1);
    const vb2 = await view(b2);
    assert.equal(vb2.turn, 5);

    // Chat
    a.send({ t: 'chat', text: 'gg bro!' });
    const chat = await b2.wait((m) => m.t === 'chat');
    assert.equal(chat.text, 'gg bro!');

    // Concede → Rematch with deck switch
    a.send({ t: 'action', action: { type: 'concede' } });
    await view(a, (v) => v.phase === 'gameover');
    a.send({ t: 'rematch' });
    b2.send({ t: 'rematch', deck: { preset: 'venusaur' } });
    const nv = await view(b2, (v) => v.phase === 'setup');
    assert.ok(nv.players[1].hand.every((h) => CARDS[h.id]));

    // ── 2. Solo vs AI full server flow ──
    const solo = client();
    await solo.open();
    solo.send({ t: 'createAi', name: 'Atul', deck: { preset: 'mewtwo' }, aiDifficulty: 'hard', aiDeck: { preset: 'tyranitar' } });
    const js = await solo.wait((m) => m.t === 'joined');
    assert.equal(js.seat, 0);

    // Wait for AI to complete setup automatically
    let vs = await view(solo, (v) => v.phase === 'setup' && v.players[1].setupDone);
    assert.equal(vs.players[1].setupDone, true);

    // Human finishes setup → game starts, if AI goes first it plays until human's turn!
    solo.send({ t: 'action', action: setup(vs) });
    vs = await view(solo, (v) => v.phase === 'playing' && v.current === 0 && !v.prompts.length);
    assert.equal(vs.current, 0);

    // Human ends turn → AI takes a full turn and passes back to human (or triggers prompt/gameover)
    solo.drain();
    solo.send({ t: 'action', action: { type: 'endTurn' } });
    vs = await view(solo, (v) => v.phase === 'gameover' || (v.current === 0 && v.turn > 1) || v.prompts.some((p) => p.mine));
    assert.ok(vs.turn >= 2 || vs.phase === 'gameover');

    // Concede vs AI → Instant Rematch (AI auto-accepts!)
    if (vs.phase !== 'gameover') {
      solo.send({ t: 'action', action: { type: 'concede' } });
      await view(solo, (v) => v.phase === 'gameover');
    }
    solo.drain();
    solo.send({ t: 'rematch', deck: { preset: 'dragonite' } });
    const vsRematch = await view(solo, (v) => v.phase === 'setup');
    assert.equal(vsRematch.phase, 'setup');

    for (const x of [a, b2, solo]) x.ws.close();
  } finally {
    srv.kill();
  }
});
