// Artwork renderer for Pokémon TCG Private Arena.
// Uses official Pokémon artwork (cached via /api/art/:dex.png with CDN fallback)
// layered over rich scenic type backdrops, plus custom SVG art for Trainers, Energy, and Card Back.
import { TYPE_INFO } from './cards.js';

function seeded(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), h | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const n = (v) => Math.round(v * 10) / 10;

// ───────────────────────────── type icons ─────────────────────────────
const TYPE_PATHS = {
  fire: '<path d="M12 2.5c.8 3.6 5.8 5.6 5.8 11.3a5.8 5.8 0 0 1-11.6 0c0-2.8 1.6-4.6 2.8-6.4.2 2 1 3 2 3.2-.3-3 .2-5.6 1-8.1z" fill="#fff"/>',
  water: '<path d="M12 3C9.4 7.2 6 10.8 6 14.6a6 6 0 0 0 12 0C18 10.8 14.6 7.2 12 3z" fill="#fff"/>',
  grass: '<path d="M5.5 18.5C5.2 10.6 10.4 5 19 4.8c.2 8.6-5.4 13.8-13.5 13.7z" fill="#fff"/><path d="M6 18L14 10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  lightning: '<path d="M13.5 2.5L5 13.5h5.6L9.5 21.5 19 9.8h-5.8z" fill="#fff"/>',
  psychic: '<path d="M2.5 12S6.3 6 12 6s9.5 6 9.5 6-3.8 6-9.5 6-9.5-6-9.5-6z" fill="#fff"/><circle cx="12" cy="12" r="3" fill="currentColor"/>',
  fighting: '<path d="M12 2.5l2 4.6 4.6-2-1.6 4.8 4.5 2.1-4.5 2.1 1.6 4.8-4.6-2-2 4.6-2-4.6-4.6 2 1.6-4.8L2.5 12l4.5-2.1-1.6-4.8 4.6 2z" fill="#fff"/><circle cx="12" cy="12" r="2.6" fill="currentColor"/>',
  darkness: '<path d="M15.8 5.2A7 7 0 1 0 18.8 16a5.6 5.6 0 0 1-3-10.8z" fill="#fff"/>',
  colorless: '<path d="M12 3l2.6 5.8 6.3.6-4.8 4.2 1.4 6.2L12 16.6l-5.5 3.2 1.4-6.2L3.1 9.4l6.3-.6z" fill="#fff"/>',
};

export function typeIcon(type, cls = 'ticon') {
  const t = TYPE_INFO[type] || TYPE_INFO.colorless;
  return `<svg class="${cls}" viewBox="0 0 24 24" style="color:${t.color}" aria-label="${t.name}"><circle cx="12" cy="12" r="11.5" fill="${t.color}" stroke="${t.dark}" stroke-width="1"/>${TYPE_PATHS[type] || TYPE_PATHS.colorless}</svg>`;
}

// ───────────────────────────── scenic type backdrops ─────────────────────────────
function sceneSvg(type, seedId, holo = false) {
  const pid = `sc-${seedId}`;
  const r = seeded(seedId);
  const grad = (stops) => `<linearGradient id="${pid}-sky" x1="0" y1="0" x2="0" y2="1">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  const dots = (count, fn) => Array.from({ length: count }, (_, i) => fn(r() * 200, r() * 115, r(), i)).join('');
  let defs = '', bg = '', fg = '';
  switch (type) {
    case 'fire':
      defs = grad([[0, '#3a0a10'], [0.5, '#b8320d'], [1, '#fb923c']]);
      bg = `<path d="M0 104 L30 86 L52 92 L78 52 L92 50 L118 92 L150 80 L200 98 V140 H0Z" fill="#2b0f0f" opacity=".7"/>
        <circle cx="100" cy="70" r="55" fill="#ff9e3d" opacity=".18"/>
        ${dots(16, (x, y, s) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(0.8 + s * 2)}" fill="#ffd166" opacity="${n(0.35 + s * 0.55)}"/>`)}`;
      fg = '<path d="M0 116 Q60 106 120 114 T200 112 V140 H0Z" fill="#4a1a12"/>';
      break;
    case 'water':
      defs = grad([[0, '#c2ecff'], [0.48, '#3b95f0'], [1, '#0b388a']]);
      bg = `${dots(14, (x, y, s) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(1.5 + s * 4.5)}" fill="none" stroke="#fff" stroke-width="1" opacity=".55"/>`)}
        <path d="M0 84 Q25 76 50 84 T100 84 T150 84 T200 84 V140 H0Z" fill="#2474db" opacity=".5"/>`;
      fg = '<path d="M0 112 Q25 104 50 112 T100 112 T150 112 T200 112 V140 H0Z" fill="#14458a"/>';
      break;
    case 'grass':
      defs = grad([[0, '#d8f6ff'], [0.55, '#b5e8b8'], [1, '#68b85a']]);
      bg = `<circle cx="166" cy="26" r="16" fill="#fff7b2" opacity=".92"/>
        <path d="M0 98 Q45 72 95 92 T200 86 V140 H0Z" fill="#52a349" opacity=".68"/>
        ${dots(12, (x, y, s) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(1 + s * 2)}" fill="#fffce0" opacity="${n(0.3 + s * 0.5)}"/>`)}`;
      fg = `<path d="M0 114 Q100 104 200 114 V140 H0Z" fill="#358532"/>`;
      break;
    case 'lightning':
      defs = grad([[0, '#18113c'], [0.55, '#46338a'], [1, '#c99f22']]);
      bg = `<path d="M36 22 l-8 20 h7 l-6 18 l16 -24 h-8 l7 -14z M166 20 l-8 20 h7 l-6 18 l16 -24 h-8 l7 -14z" fill="#ffe066" opacity=".7"/>
        <circle cx="100" cy="70" r="52" fill="#ffe066" opacity=".15"/>
        ${dots(14, (x, y, s) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(0.7 + s * 1.4)}" fill="#fff6b8" opacity=".75"/>`)}`;
      fg = '<path d="M0 114 Q100 106 200 114 V140 H0Z" fill="#271e4c"/>';
      break;
    case 'psychic':
      defs = grad([[0, '#240b47'], [0.55, '#7638ba'], [1, '#f09fd8']]);
      bg = `<circle cx="100" cy="68" r="56" fill="none" stroke="#fff" stroke-width="1" opacity=".2"/>
        <circle cx="100" cy="68" r="38" fill="none" stroke="#fff" stroke-width="1" opacity=".24"/>
        ${dots(18, (x, y, s) => `<path d="M${n(x)} ${n(y - 2 - s * 2)} l${n(0.8 + s)} ${n(2 + s * 2)} l${n(-0.8 - s)} ${n(2 + s * 2)} l${n(-0.8 - s)} ${n(-2 - s * 2)}z" fill="#fff" opacity="${n(0.35 + s * 0.6)}"/>`)}`;
      fg = '<path d="M0 116 Q100 104 200 116 V140 H0Z" fill="#36145e"/>';
      break;
    case 'fighting':
      defs = grad([[0, '#ffe3b5'], [0.55, '#e89d54'], [1, '#a85916']]);
      bg = `<path d="M0 92 V62 h28 v8 h20 v22z M142 92 V52 h26 v10 h32 v30z" fill="#824416" opacity=".62"/>
        <circle cx="42" cy="28" r="14" fill="#fff3c4" opacity=".9"/>`;
      fg = '<path d="M0 114 Q100 108 200 114 V140 H0Z" fill="#733c12"/>';
      break;
    case 'darkness':
      defs = grad([[0, '#0a0f1f'], [0.52, '#232e4a'], [1, '#4a3d6e']]);
      bg = `<path d="M158 18 a14 14 0 1 0 12 21 a11 11 0 1 1 -12 -21z" fill="#e8eeff" opacity=".88"/>
        <circle cx="100" cy="72" r="54" fill="#7c6cff" opacity=".14"/>
        ${dots(20, (x, y, s) => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(0.6 + s * 1.4)}" fill="#dce6ff" opacity="${n(0.3 + s * 0.6)}"/>`)}`;
      fg = '<path d="M0 114 Q100 104 200 114 V140 H0Z" fill="#131929"/>';
      break;
    default:
      defs = grad([[0, '#c8e6ff'], [0.6, '#eaf5ff'], [1, '#c4e6b4']]);
      bg = `<path d="M18 32 q9 -11 22 -4 q9 -9 20 0 q12 0 10 8 H16z M126 22 q9 -11 22 -4 q9 -9 20 0 q12 0 10 8 h-54z" fill="#fff" opacity=".88"/>`;
      fg = '<path d="M0 114 Q100 106 200 114 V140 H0Z" fill="#86bf74"/>';
  }
  const holoFx = holo
    ? `<g opacity=".28"><path d="M-20 140 L70 -10 L96 -10 L6 140Z M60 140 L150 -10 L170 -10 L80 140Z" fill="#fff"/></g>`
    : '';
  return `<svg class="scene-bg" viewBox="0 0 200 140" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>${defs}</defs>
    <rect width="200" height="140" fill="url(#${pid}-sky)"/>
    ${bg}${fg}${holoFx}
  </svg>`;
}

// ───────────────────────────── trainer & energy SVG art ─────────────────────────────
function trainerArt(c) {
  const bg = c.sub === 'supporter' ? ['#4a2234', '#9e3e4d'] : ['#1b3556', '#3a6b9f'];
  const pid = `tr-${c.id}`;
  const icons = {
    pokeball: `
      <circle cx="100" cy="70" r="38" fill="#fff" stroke="#1e2433" stroke-width="5"/>
      <path d="M62 70 A38 38 0 0 1 138 70 Z" fill="#e63946" stroke="#1e2433" stroke-width="5"/>
      <line x1="62" y1="70" x2="138" y2="70" stroke="#1e2433" stroke-width="7"/>
      <circle cx="100" cy="70" r="13" fill="#fff" stroke="#1e2433" stroke-width="5"/>
      <circle cx="100" cy="70" r="6" fill="#d9e6ff"/>
      <ellipse cx="84" cy="48" rx="9" ry="5" fill="#fff" opacity=".45" transform="rotate(-25 84 48)"/>`,
    potion: `
      <rect x="82" y="34" width="36" height="14" rx="4" fill="#c7b8ea" stroke="#221933" stroke-width="3.5"/>
      <path d="M88 48 L74 64 L74 106 Q74 114 84 114 L116 114 Q126 114 126 106 L126 64 L112 48 Z" fill="#8b5cf6" stroke="#221933" stroke-width="3.5"/>
      <rect x="82" y="72" width="36" height="24" rx="4" fill="#fff" opacity=".9"/>
      <path d="M100 77 v14 M93 84 h14" stroke="#ef4444" stroke-width="4" stroke-linecap="round"/>
      <path d="M108 34 L126 24 L132 32 L114 42" fill="#f59e0b" stroke="#221933" stroke-width="3"/>`,
    herb: `
      <rect x="76" y="46" width="48" height="66" rx="14" fill="#fde047" stroke="#221933" stroke-width="3.5"/>
      <rect x="88" y="30" width="24" height="18" rx="4" fill="#38bdf8" stroke="#221933" stroke-width="3.5"/>
      <circle cx="100" cy="78" r="14" fill="#fff"/>
      <path d="M100 70 v16 M92 78 h16" stroke="#22c55e" stroke-width="4.5" stroke-linecap="round"/>
      <circle cx="64" cy="42" r="4" fill="#fff" opacity=".8"/><circle cx="138" cy="54" r="3" fill="#fff" opacity=".8"/>`,
    stone: `
      <path d="M58 58 H126 L112 42 M142 84 H74 L88 100" fill="none" stroke="#ffd23f" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="58" cy="58" r="7" fill="#fff"/><circle cx="142" cy="84" r="7" fill="#fff"/>`,
    incense: `
      <path d="M72 96 Q100 120 128 96 L120 68 Q100 58 80 68 Z" fill="#60a5fa" stroke="#1e2433" stroke-width="3.5"/>
      <ellipse cx="100" cy="68" rx="22" ry="8" fill="#dbeafe" stroke="#1e2433" stroke-width="3"/>
      <path d="M94 58 Q88 42 100 30 Q112 42 106 58" fill="none" stroke="#fef08a" stroke-width="4" stroke-linecap="round"/>
      <circle cx="78" cy="42" r="4" fill="#fde047"/><circle cx="126" cy="48" r="3.5" fill="#fde047"/><circle cx="116" cy="26" r="3" fill="#fff"/>`,
    charm: `
      <circle cx="100" cy="70" r="34" fill="none" stroke="#ffd23f" stroke-width="4" stroke-dasharray="6 4"/>
      <circle cx="100" cy="36" r="10" fill="#e8522a" stroke="#fff" stroke-width="2"/>
      <circle cx="130" cy="56" r="10" fill="#2b82e8" stroke="#fff" stroke-width="2"/>
      <circle cx="122" cy="94" r="10" fill="#3ca34b" stroke="#fff" stroke-width="2"/>
      <circle cx="78" cy="94" r="10" fill="#f2bf26" stroke="#fff" stroke-width="2"/>
      <circle cx="70" cy="56" r="10" fill="#9b59e6" stroke="#fff" stroke-width="2"/>
      <circle cx="100" cy="70" r="11" fill="#fff" opacity=".9"/>`,
    stretcher: `
      <path d="M120 34 A36 36 0 1 0 132 100 A28 28 0 1 1 120 34 Z" fill="#c084fc" stroke="#1e1b4b" stroke-width="3"/>
      <circle cx="104" cy="72" r="18" fill="#fff" stroke="#1e1b4b" stroke-width="3.5"/>
      <path d="M86 72 A18 18 0 0 1 122 72 Z" fill="#f43f5e" stroke="#1e1b4b" stroke-width="3.5"/>
      <circle cx="104" cy="72" r="5" fill="#fff" stroke="#1e1b4b" stroke-width="3"/>`,
    retrieval: `
      <path d="M100 112 V42 M82 60 L100 40 L118 60" fill="none" stroke="#ffd23f" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="68" cy="86" r="14" fill="#38bdf8" stroke="#fff" stroke-width="2.5"/>
      <circle cx="132" cy="86" r="14" fill="#fb923c" stroke="#fff" stroke-width="2.5"/>`,
    candy: `
      <polygon points="50,52 72,70 50,88" fill="#60a5fa" stroke="#1e3a8a" stroke-width="3.5"/>
      <polygon points="150,52 128,70 150,88" fill="#60a5fa" stroke="#1e3a8a" stroke-width="3.5"/>
      <circle cx="100" cy="70" r="28" fill="#3b82f6" stroke="#1e3a8a" stroke-width="4"/>
      <path d="M100 50 L105 63 L119 64 L108 73 L111 86 L100 79 L89 86 L92 73 L81 64 L95 63 Z" fill="#fef08a"/>`,
    research: `
      <rect x="64" y="26" width="72" height="90" rx="8" fill="#fff7e6" stroke="#2a2030" stroke-width="3.5"/>
      <rect x="84" y="18" width="32" height="14" rx="4" fill="#94a3b8" stroke="#2a2030" stroke-width="3"/>
      <circle cx="100" cy="56" r="14" fill="#ef4444" stroke="#2a2030" stroke-width="2.5"/>
      <path d="M86 56 H114" stroke="#2a2030" stroke-width="3"/><circle cx="100" cy="56" r="4.5" fill="#fff" stroke="#2a2030" stroke-width="2"/>
      <path d="M78 82 H122 M78 94 H116 M78 104 H104" stroke="#475569" stroke-width="4" stroke-linecap="round"/>`,
    cynthia: `
      <polygon points="100,22 142,48 130,104 70,104 58,48" fill="#1e2433" stroke="#facc15" stroke-width="4"/>
      <circle cx="100" cy="64" r="18" fill="#facc15"/>
      <circle cx="100" cy="64" r="10" fill="#1e2433"/>
      <path d="M62 110 H138" stroke="#facc15" stroke-width="4" stroke-linecap="round"/>`,
    hop: `
      <rect x="52" y="42" width="36" height="52" rx="6" fill="#60a5fa" stroke="#1e293b" stroke-width="3" transform="rotate(-14 70 68)"/>
      <rect x="82" y="36" width="36" height="52" rx="6" fill="#facc15" stroke="#1e293b" stroke-width="3"/>
      <rect x="112" y="42" width="36" height="52" rx="6" fill="#f87171" stroke="#1e293b" stroke-width="3" transform="rotate(14 130 68)"/>
      <text x="100" y="70" text-anchor="middle" font-size="24" font-weight="900" fill="#1e293b">+3</text>`,
    judge: `
      <line x1="100" y1="30" x2="100" y2="108" stroke="#fef08a" stroke-width="5" stroke-linecap="round"/>
      <line x1="60" y1="48" x2="140" y2="48" stroke="#fef08a" stroke-width="5" stroke-linecap="round"/>
      <path d="M60 48 L48 76 H72 Z M140 48 L128 76 H152 Z" fill="#cbd5e1" stroke="#1e293b" stroke-width="2.5"/>
      <rect x="78" y="106" width="44" height="10" rx="4" fill="#fef08a"/>`,
    boss: `
      <circle cx="100" cy="70" r="42" fill="#991b1b" opacity=".5"/>
      <path d="M100 28 L138 96 H62 Z" fill="none" stroke="#f87171" stroke-width="5" stroke-linejoin="round"/>
      <text x="100" y="88" text-anchor="middle" font-size="42" font-weight="900" fill="#fff">!</text>`,
    medic: `
      <circle cx="100" cy="70" r="38" fill="#fff" stroke="#be123c" stroke-width="4"/>
      <rect x="91" y="46" width="18" height="48" rx="4" fill="#f43f5e"/>
      <rect x="76" y="61" width="48" height="18" rx="4" fill="#f43f5e"/>`,
  };
  return `<svg class="scene-bg" viewBox="0 0 200 140" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs><linearGradient id="${pid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></linearGradient></defs>
    <rect width="200" height="140" fill="url(#${pid})"/>
    <circle cx="100" cy="70" r="56" fill="#fff" opacity=".1"/>
    <circle cx="100" cy="70" r="40" fill="none" stroke="#fff" stroke-width="1.5" opacity=".2"/>
    ${icons[c.art] || icons.pokeball}
  </svg>`;
}

function energyArt(c) {
  const t = TYPE_INFO[c.type] || TYPE_INFO.colorless;
  const pid = `en-${c.id}`;
  const rays = Array.from({ length: 12 }, (_, i) => `<line x1="100" y1="70" x2="${n(100 + Math.cos(i * Math.PI / 6) * 115)}" y2="${n(70 + Math.sin(i * Math.PI / 6) * 115)}" stroke="#fff" stroke-width="9" opacity=".14"/>`).join('');
  if (c.id === 'energy-dce') {
    return `<svg class="scene-bg" viewBox="0 0 200 140" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs><radialGradient id="${pid}" cx="50%" cy="50%" r="65%"><stop offset="0" stop-color="#ffffff"/><stop offset="55" stop-color="#c9d2e0"/><stop offset="100" stop-color="#475569"/></radialGradient></defs>
      <rect width="200" height="140" fill="url(#${pid})"/>${rays}
      <g transform="translate(38 30) scale(3.3)" style="color:#64748b"><circle cx="12" cy="12" r="11" fill="#e2e8f0" stroke="#334155" stroke-width="1.2"/>${TYPE_PATHS.colorless}</g>
      <g transform="translate(86 30) scale(3.3)" style="color:#64748b"><circle cx="12" cy="12" r="11" fill="#f8fafc" stroke="#334155" stroke-width="1.2"/>${TYPE_PATHS.colorless}</g>
    </svg>`;
  }
  return `<svg class="scene-bg" viewBox="0 0 200 140" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs><radialGradient id="${pid}" cx="50%" cy="50%" r="65%"><stop offset="0" stop-color="${t.light}"/><stop offset="65" stop-color="${t.color}"/><stop offset="100" stop-color="${t.dark}"/></radialGradient></defs>
    <rect width="200" height="140" fill="url(#${pid})"/>${rays}
    <g transform="translate(52 22) scale(4)" style="color:${t.color}"><circle cx="12" cy="12" r="11" fill="${t.color}" stroke="#fff" stroke-width="1.2"/>${TYPE_PATHS[c.type]}</g>
  </svg>`;
}

let artMode = (typeof location !== 'undefined' && (location.hostname.endsWith('github.io') || location.protocol === 'file:')) ? 'cdn' : 'proxy';

export function setArtMode(mode) {
  artMode = mode === 'cdn' ? 'cdn' : 'proxy';
}

export function artUrl(dex) {
  if (artMode === 'cdn') {
    return `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${dex}.png`;
  }
  return `./api/art/${dex}.png`;
}

export function cardArt(c) {
  if (!c) return '';
  if (c.kind === 'trainer') return trainerArt(c);
  if (c.kind === 'energy') return energyArt(c);
  const cdn = `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/${c.dex}.png`;
  const src = artUrl(c.dex);
  return `<div class="poke-art-wrap">${sceneSvg(c.type, c.id, c.holo)}<img class="poke-img" src="${src}" alt="${c.name}" loading="lazy" decoding="async" onerror="if(!this.dataset.fb && this.src!=='${cdn}'){this.dataset.fb='1';this.src='${cdn}';}else{this.style.display='none';}"></div>`;
}

export const CARD_BACK = `<svg viewBox="0 0 126 176" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="cb-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1d4ed8"/><stop offset="50" stop-color="#1e3a8a"/><stop offset="100" stop-color="#0f172a"/></linearGradient>
    <radialGradient id="cb-glow" cx="50%" cy="50%" r="48%"><stop offset="0" stop-color="#60a5fa" stop-opacity=".65"/><stop offset="100" stop-color="#1e3a8a" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="126" height="176" rx="10" fill="url(#cb-bg)"/>
  <rect x="6" y="6" width="114" height="164" rx="7" fill="none" stroke="#facc15" stroke-width="2.5"/>
  <rect x="12" y="12" width="102" height="152" rx="4" fill="none" stroke="#93c5fd" stroke-width="1" opacity=".5"/>
  <circle cx="63" cy="88" r="52" fill="url(#cb-glow)"/>
  <circle cx="63" cy="88" r="34" fill="#fff" stroke="#0f172a" stroke-width="4"/>
  <path d="M29 88 A34 34 0 0 1 97 88 Z" fill="#ef4444" stroke="#0f172a" stroke-width="4"/>
  <line x1="29" y1="88" x2="97" y2="88" stroke="#0f172a" stroke-width="6"/>
  <circle cx="63" cy="88" r="11" fill="#fff" stroke="#0f172a" stroke-width="4"/>
  <circle cx="63" cy="88" r="5" fill="#93c5fd"/>
  <path d="M24 26 l3 6 6 3-6 3-3 6-3-6-6-3 6-3z M102 150 l3 6 6 3-6 3-3 6-3-6-6-3 6-3z" fill="#facc15" opacity=".85"/>
</svg>`;
