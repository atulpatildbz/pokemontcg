<img src="assets/icon.svg" width="64" height="64" alt="">

# Pokémon TCG — Private Arena

A private, browser-based **Pokémon Trading Card Game** built to play live with your brother (phone-to-phone via WebRTC on GitHub Pages, or over Wi-Fi / internet) or solo against a locally-trained multi-difficulty neural AI opponent.

**Play online (desktop & phone):** `https://atulpatildbz.github.io/pokemontcg/`

Powered by real Pokédex species data, flavor entries, and official Pokémon artwork sourced from PokéAPI (automatically cached locally on disk on first load).

## Features

- **Play vs AI (3 Difficulty Levels).** Battle **Rookie**, **Gym Leader**, or **Champion** AI opponents using any of the 7 themed decks (or a random opponent deck), complete with realistic turn pacing, tactical KO math, Boss's Orders plays, Rare Candy evolutions, and instant rematches.
- **Private 2-Player Multiplayer.** Create a private room with a 4-letter code, optional secret **Room PIN**, shareable invite link, and automatic **Same Wi-Fi (LAN) link** detection so your brother can join straight from his phone or laptop.
- **63 Iconic Pokémon across 8 Types** (Fire, Water, Grass, Lightning, Psychic, Fighting, Darkness, Colorless) including Charizard, Blastoise, Venusaur, Pikachu, Raichu, Mewtwo, Mew, Gengar, Alakazam, Dragonite, Tyranitar, Lucario, Snorlax, the Legendary Birds (Articuno, Zapdos, Moltres), and Eevee with 6 branching Eeveelutions!
- **15 Iconic Trainers & 8 Energy Cards** including Rare Candy, Poké Ball, Evolution Incense, Energy Search, Energy Retrieval, Night Stretcher, Potion, Full Heal, Switch, Professor's Research, Cynthia, Hop, Judge, Boss's Orders, Pokémon Center Lady, and Double Colorless Energy.
- **7 Ready-Made 60-Card Decks:**
  - *Charizard Blaze* (Fire / Fighting)
  - *Blastoise Torrent* (Water)
  - *Venusaur Grove* (Grass / Colorless)
  - *Pikachu Surge* (Lightning / Colorless)
  - *Mewtwo & Gengar* (Psychic / Darkness)
  - *Tyranitar Crush* (Darkness / Fighting)
  - *Dragonite & Eevee* (Colorless / Multi-Eeveelution)
- **Full Pokémon TCG Rules Engine:** Setup with mulligans, 6 Prize cards, coin flips, evolutions + Rare Candy, 1 Energy & 1 Supporter per turn, Weakness ×2 / Resistance −30 / passive damage reduction, Special Conditions (Asleep, Paralyzed, Confused, Poisoned, Burned), Abilities, retreat costs (including Double Colorless Energy), Knock Outs, and all three win conditions.
- **Deck Builder with Search & Shareable Deck Codes.** Build custom 60-card decks and export/import deck codes to share with your brother.
- **Authoritative Server, Reconnects & Persistence.** Opponent's hand, deck, and Prize cards stay hidden. Games persist to `data/rooms.json` and survive refreshes or server restarts.
- **Synthesized Sound Effects (with Mute Toggle), In-Game Chat, Emotes & Installable PWA.**

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

When running on your home Wi-Fi, the server prints your LAN URL (e.g. `http://192.168.1.42:3000`) and the Lobby screen displays a one-click **Copy Wi-Fi link** button for your brother.

### Play over the internet (from different houses)

1. **Quick tunnel (free, no account needed):** With `npm start` running, run:
   ```bash
   npx cloudflared tunnel --url http://localhost:3000
   ```
   Share the `https://….trycloudflare.com` link (and set a Room PIN or `GAME_PASSWORD` to keep it private).
2. **Render (free):** Push to GitHub → Render → *New* → *Blueprint* (`render.yaml` is preconfigured).
3. **Docker:**
   ```bash
   docker build -t pokemon-tcg-private . && docker run -p 3000:3000 pokemon-tcg-private
   ```

### Environment Variables

| Env var | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP / WebSocket port |
| `GAME_PASSWORD` | *(none)* | Optional server-wide password required to create or join games |
| `DATA_FILE` | `data/rooms.json` | Where in-progress rooms are saved |
| `ART_CACHE_DIR` | `data/art-cache` | Local disk cache for official Pokémon artwork |

## Tests

```bash
npm test
```

## Project Layout

```
shared/cards.js   63 Pokémon, 15 Trainers, 8 Energy, 7 preset decks, deck validation
shared/engine.js  pure Pokémon TCG rules engine (createGame, applyAction, viewFor, legalActions)
shared/ai.js      3-difficulty tactical AI (Rookie, Gym Leader, Champion)
shared/art.js     official Pokémon artwork + scenic type backdrops + Trainer/Energy SVGs
server/index.js   static server, local artwork cache proxy, WebSocket rooms & AI runner
public/           responsive web client (no build step)
test/             engine, AI, and live server end-to-end test suites
```
