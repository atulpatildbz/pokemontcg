// Official Pokémon TCG-inspired card database powered by PokéAPI data & official artwork.
// All 63 Pokémon use real national Pokédex numbers, official species categories, flavor entries, and official artwork.

export const TYPES = ['fire', 'water', 'grass', 'lightning', 'psychic', 'fighting', 'darkness', 'colorless'];

export const TYPE_INFO = {
  fire:      { name: 'Fire',      color: '#e8522a', dark: '#8d220e', light: '#ffc3a0' },
  water:     { name: 'Water',     color: '#2b82e8', dark: '#14498d', light: '#a8d5ff' },
  grass:     { name: 'Grass',     color: '#3ca34b', dark: '#1b5c25', light: '#b8e8b2' },
  lightning: { name: 'Lightning', color: '#f2bf26', dark: '#8a6600', light: '#fff0a6' },
  psychic:   { name: 'Psychic',   color: '#9b59e6', dark: '#52248a', light: '#ddc4ff' },
  fighting:  { name: 'Fighting',  color: '#c96f28', dark: '#6e370c', light: '#f4caa4' },
  darkness:  { name: 'Darkness',  color: '#46526b', dark: '#1d2433', light: '#a8b5cc' },
  colorless: { name: 'Colorless', color: '#9ba2ab', dark: '#4d535c', light: '#eef0f4' },
};

export const STAGE_NAMES = ['Basic', 'Stage 1', 'Stage 2'];

const COST = { F: 'fire', W: 'water', G: 'grass', L: 'lightning', P: 'psychic', T: 'fighting', D: 'darkness', C: 'colorless' };

function atk(name, cost, damage, text = '', fx = [], mod = '') {
  return { name, cost: [...cost].map((c) => COST[c]), damage, text, fx, mod };
}

function pokemon(o) {
  return { kind: 'creature', stage: 0, resistance: null, retreat: 1, attacks: [], ability: null, passive: null, holo: false, ...o };
}

function trainer(o) {
  return { kind: 'trainer', ...o };
}

const list = [];
const add = (c) => list.push(c);

// ───────────────────────────── FIRE ─────────────────────────────
add(pokemon({
  id: "charmander", dex: 4, name: "Charmander", genus: "Lizard Pokémon", type: "fire", hp: 70, weakness: "water", retreat: 1,
  attacks: [
    atk("Scratch", "C", 10),
    atk("Ember", "FC", 30, "Flip a coin. If heads, the Defending Pokémon is now Burned.", [{"k":"status","cond":"burned","flip":true}]),
  ],
  flavor: "The flame on its tail shows the strength of its life-force. If Charmander is weak, the flame also burns weakly.",
}));
add(pokemon({
  id: "charmeleon", dex: 5, name: "Charmeleon", genus: "Flame Pokémon", type: "fire", stage: 1, evolvesFrom: "Charmander", hp: 100, weakness: "water", retreat: 2,
  attacks: [
    atk("Slash", "FC", 40),
    atk("Flamethrower", "FFC", 80, "Discard 1 Fire Energy from this Pokémon.", [{"k":"discardSelfEnergy","count":1,"type":"fire"}]),
  ],
  flavor: "When it swings its burning tail, the temperature around it rises higher and higher, tormenting its opponents.",
}));
add(pokemon({
  id: "charizard", dex: 6, name: "Charizard", genus: "Flame Pokémon", type: "fire", stage: 2, evolvesFrom: "Charmeleon", hp: 180, weakness: "water", resistance: "fighting", retreat: 3, holo: true,
  ability: {"name":"Infernal Reign","key":"fireBlaze","text":"Once during your turn, you may attach a Fire Energy card from your hand to this Pokémon."},
  attacks: [
    atk("Fire Spin", "FFFC", 170, "Discard 2 Fire Energy from this Pokémon.", [{"k":"discardSelfEnergy","count":2,"type":"fire"}]),
  ],
  flavor: "If Charizard becomes truly angered, the flame at the tip of its tail burns in a light blue shade.",
}));
add(pokemon({
  id: "vulpix", dex: 37, name: "Vulpix", genus: "Fox Pokémon", type: "fire", hp: 60, weakness: "water", retreat: 1,
  attacks: [
    atk("Confuse Ray", "F", 10, "Flip a coin. If heads, the Defending Pokémon is now Confused.", [{"k":"status","cond":"confused","flip":true}]),
    atk("Quick Flame", "FC", 30),
  ],
  flavor: "If it is attacked by an enemy that is stronger than itself, it feigns injury to fool the enemy and escapes.",
}));
add(pokemon({
  id: "ninetales", dex: 38, name: "Ninetales", genus: "Fox Pokémon", type: "fire", stage: 1, evolvesFrom: "Vulpix", hp: 110, weakness: "water", retreat: 1,
  attacks: [
    atk("Will-O-Wisp", "F", 30, "The Defending Pokémon is now Burned.", [{"k":"status","cond":"burned"}]),
    atk("Nine-Tailed Blaze", "FCC", 80, "If the Defending Pokémon is Burned, this attack does 30 more damage.", [{"k":"bonusIfStatus","cond":"burned","amount":30}], "+"),
  ],
  flavor: "Some legends claim that each of its nine tails has its own unique type of special mystical power.",
}));
add(pokemon({
  id: "growlithe", dex: 58, name: "Growlithe", genus: "Puppy Pokémon", type: "fire", hp: 70, weakness: "water", retreat: 2,
  attacks: [
    atk("Bite", "C", 20),
    atk("Flame Charge", "FC", 30),
  ],
  flavor: "It has a brave and trustworthy nature. It fearlessly stands up to bigger and stronger foes.",
}));
add(pokemon({
  id: "arcanine", dex: 59, name: "Arcanine", genus: "Legendary Pokémon", type: "fire", stage: 1, evolvesFrom: "Growlithe", hp: 130, weakness: "water", retreat: 2,
  attacks: [
    atk("Heat Tackle", "FC", 50, "This Pokémon does 10 damage to itself.", [{"k":"selfDamage","amount":10}]),
    atk("Flare Blitz", "FFCC", 120, "This Pokémon does 20 damage to itself.", [{"k":"selfDamage","amount":20}]),
  ],
  flavor: "An ancient picture scroll shows that people were captivated by its movement as it ran through prairies.",
}));
add(pokemon({
  id: "moltres", dex: 146, name: "Moltres", genus: "Flame Pokémon", type: "fire", hp: 120, weakness: "water", resistance: "fighting", retreat: 2, holo: true,
  attacks: [
    atk("Wing Attack", "FC", 40),
    atk("Sky Inferno", "FFFC", 90, "This attack also does 20 damage to each of your opponent's Benched Pokémon.", [{"k":"benchAll","amount":20}]),
  ],
  flavor: "It’s one of the legendary bird Pokémon. When Moltres flaps its flaming wings, they glimmer with a dazzling red glow.",
}));
add(pokemon({
  id: "flareon", dex: 136, name: "Flareon", genus: "Flame Pokémon", type: "fire", stage: 1, evolvesFrom: "Eevee", hp: 110, weakness: "water", retreat: 2,
  attacks: [
    atk("Sand Attack", "F", 20, "Flip a coin. If heads, the Defending Pokémon is now Burned.", [{"k":"status","cond":"burned","flip":true}]),
    atk("Scorching Fang", "FFC", 80, "Flip a coin. If heads, this attack does 30 more damage.", [{"k":"flipBonus","amount":30}], "+"),
  ],
  flavor: "Inhaled air is carried to its flame sac, heated, and exhaled as fire that reaches over 3,000 degrees Fahrenheit.",
}));
// ───────────────────────────── WATER ─────────────────────────────
add(pokemon({
  id: "squirtle", dex: 7, name: "Squirtle", genus: "Tiny Turtle Pokémon", type: "water", hp: 70, weakness: "lightning", retreat: 1,
  attacks: [
    atk("Bubble", "W", 10, "Flip a coin. If heads, the Defending Pokémon is now Paralyzed.", [{"k":"status","cond":"paralyzed","flip":true}]),
    atk("Water Gun", "WC", 20),
  ],
  flavor: "After birth, its back swells and hardens into a shell. It sprays a potent foam from its mouth.",
}));
add(pokemon({
  id: "wartortle", dex: 8, name: "Wartortle", genus: "Turtle Pokémon", type: "water", stage: 1, evolvesFrom: "Squirtle", hp: 100, weakness: "lightning", retreat: 2,
  attacks: [
    atk("Withdraw", "W", 0, "Flip a coin. If heads, prevent all damage done to this Pokémon during your opponent's next turn.", [{"k":"shield","flip":true}]),
    atk("Aqua Tail", "WWC", 50, "Flip 2 coins. This attack does 20 more damage for each heads.", [{"k":"flipBonusMulti","coins":2,"per":20}], "+"),
  ],
  flavor: "Wartortle’s long, furry tail is a symbol of longevity, so this Pokémon is quite popular among older people.",
}));
add(pokemon({
  id: "blastoise", dex: 9, name: "Blastoise", genus: "Shellfish Pokémon", type: "water", stage: 2, evolvesFrom: "Wartortle", hp: 170, weakness: "lightning", retreat: 3, holo: true,
  ability: {"name":"Rain Dance","key":"rainDance","text":"Once during your turn, you may attach a Water Energy card from your hand to 1 of your Water Pokémon."},
  attacks: [
    atk("Hydro Pump", "WWC", 60, "This attack does 20 more damage for each Energy attached to this Pokémon.", [{"k":"bonusPerSelfEnergy","per":20}], "+"),
  ],
  flavor: "It deliberately increases its body weight so it can withstand the recoil of the water jets it fires.",
}));
add(pokemon({
  id: "magikarp", dex: 129, name: "Magikarp", genus: "Fish Pokémon", type: "water", hp: 30, weakness: "lightning", retreat: 1,
  attacks: [
    atk("Splash", "C", 10),
    atk("Flail Around", "W", 10, "Draw a card.", [{"k":"drawCards","count":1}]),
  ],
  flavor: "An underpowered, pathetic Pokémon. It may jump high on rare occasions but never more than seven feet.",
}));
add(pokemon({
  id: "gyarados", dex: 130, name: "Gyarados", genus: "Atrocious Pokémon", type: "water", stage: 1, evolvesFrom: "Magikarp", hp: 150, weakness: "lightning", retreat: 3, holo: true,
  attacks: [
    atk("Thrash", "WWC", 80, "Flip a coin. If heads, this attack does 40 more damage. If tails, this Pokémon does 20 damage to itself.", [{"k":"thrash","bonus":40,"recoil":20}], "+"),
    atk("Hyper Whirlpool", "WWWC", 130, "Discard 1 Energy from this Pokémon.", [{"k":"discardSelfEnergy","count":1}]),
  ],
  flavor: "Once it appears, it goes on a rampage. It remains enraged until it demolishes everything around it.",
}));
add(pokemon({
  id: "lapras", dex: 131, name: "Lapras", genus: "Transport Pokémon", type: "water", hp: 120, weakness: "lightning", retreat: 2,
  attacks: [
    atk("Sing", "W", 10, "The Defending Pokémon is now Asleep.", [{"k":"status","cond":"asleep"}]),
    atk("Ice Beam", "WWC", 60, "Flip a coin. If heads, the Defending Pokémon is now Paralyzed.", [{"k":"status","cond":"paralyzed","flip":true}]),
  ],
  flavor: "It ferries people across the sea on its back. It may sing an enchanting cry if it is in a good mood.",
}));
add(pokemon({
  id: "articuno", dex: 144, name: "Articuno", genus: "Freeze Pokémon", type: "water", hp: 120, weakness: "lightning", resistance: "fighting", retreat: 2, holo: true,
  attacks: [
    atk("Frost Wing", "WC", 30, "Flip a coin. If heads, the Defending Pokémon is now Paralyzed.", [{"k":"status","cond":"paralyzed","flip":true}]),
    atk("Blizzard", "WWWC", 80, "This attack also does 20 damage to each of your opponent's Benched Pokémon.", [{"k":"benchAll","amount":20}]),
  ],
  flavor: "It’s said that this Pokémon’s beautiful blue wings are made of ice. Articuno flies over snowy mountains, its long tail fluttering along behind it.",
}));
add(pokemon({
  id: "vaporeon", dex: 134, name: "Vaporeon", genus: "Bubble Jet Pokémon", type: "water", stage: 1, evolvesFrom: "Eevee", hp: 120, weakness: "lightning", retreat: 2,
  attacks: [
    atk("Refreshing Rain", "W", 20, "Heal 20 damage from each of your Pokémon.", [{"k":"healAll","amount":20}]),
    atk("Hydro Splash", "WWC", 80),
  ],
  flavor: "It lives close to water. Its long tail is ridged with a fin, which is often mistaken for a mermaid’s.",
}));
// ───────────────────────────── GRASS ─────────────────────────────
add(pokemon({
  id: "bulbasaur", dex: 1, name: "Bulbasaur", genus: "Seed Pokémon", type: "grass", hp: 70, weakness: "fire", retreat: 1,
  attacks: [
    atk("Vine Whip", "G", 10),
    atk("Leech Seed", "GC", 20, "Heal 20 damage from this Pokémon.", [{"k":"healSelf","amount":20}]),
  ],
  flavor: "For some time after its birth, it uses the nutrients that are packed into the seed on its back in order to grow.",
}));
add(pokemon({
  id: "ivysaur", dex: 2, name: "Ivysaur", genus: "Seed Pokémon", type: "grass", stage: 1, evolvesFrom: "Bulbasaur", hp: 100, weakness: "fire", retreat: 2,
  attacks: [
    atk("Razor Leaf", "GC", 40),
    atk("Poison Powder", "GGC", 50, "The Defending Pokémon is now Poisoned.", [{"k":"status","cond":"poisoned"}]),
  ],
  flavor: "The more sunlight Ivysaur bathes in, the more strength wells up within it, allowing the bud on its back to grow larger.",
}));
add(pokemon({
  id: "venusaur", dex: 3, name: "Venusaur", genus: "Seed Pokémon", type: "grass", stage: 2, evolvesFrom: "Ivysaur", hp: 180, weakness: "fire", retreat: 3, holo: true,
  ability: {"name":"Tranquil Flower","key":"tranquilFlower","text":"Once during your turn, you may heal 30 damage from 1 of your Pokémon."},
  attacks: [
    atk("Solar Beam", "GGCC", 130, "Heal 20 damage from this Pokémon.", [{"k":"healSelf","amount":20}]),
  ],
  flavor: "While it basks in the sun, it can convert the light into energy. As a result, it is more powerful in the summertime.",
}));
add(pokemon({
  id: "oddish", dex: 43, name: "Oddish", genus: "Weed Pokémon", type: "grass", hp: 60, weakness: "fire", retreat: 1,
  attacks: [
    atk("Stun Spore", "G", 10, "Flip a coin. If heads, the Defending Pokémon is now Paralyzed.", [{"k":"status","cond":"paralyzed","flip":true}]),
    atk("Acid", "GC", 20),
  ],
  flavor: "Its scientific name is Oddium wanderus. It is said to cover distances as far as 1,000 feet when night falls, walking on its two roots.",
}));
add(pokemon({
  id: "gloom", dex: 44, name: "Gloom", genus: "Weed Pokémon", type: "grass", stage: 1, evolvesFrom: "Oddish", hp: 90, weakness: "fire", retreat: 2,
  attacks: [
    atk("Sleep Powder", "G", 20, "The Defending Pokémon is now Asleep.", [{"k":"status","cond":"asleep"}]),
    atk("Foul Odor", "GC", 40, "The Defending Pokémon is now Confused.", [{"k":"status","cond":"confused"}]),
  ],
  flavor: "The fluid that oozes from its mouth isn’t drool. It is a nectar that is used to attract prey.",
}));
add(pokemon({
  id: "vileplume", dex: 45, name: "Vileplume", genus: "Flower Pokémon", type: "grass", stage: 2, evolvesFrom: "Gloom", hp: 140, weakness: "fire", retreat: 2, holo: true,
  attacks: [
    atk("Allergy Pollen", "GC", 50, "The Defending Pokémon is now Poisoned and Asleep.", [{"k":"status","cond":"poisoned"},{"k":"status","cond":"asleep"}]),
    atk("Petal Blizzard", "GGC", 70, "If the Defending Pokémon is Poisoned, this attack does 50 more damage.", [{"k":"bonusIfStatus","cond":"poisoned","amount":50}], "+"),
  ],
  flavor: "The bud bursts into bloom with a bang. It then starts scattering allergenic, poisonous pollen.",
}));
add(pokemon({
  id: "scyther", dex: 123, name: "Scyther", genus: "Mantis Pokémon", type: "grass", hp: 90, weakness: "fire", resistance: "fighting", retreat: 0,
  attacks: [
    atk("Quick Slash", "C", 20),
    atk("X-Scissor", "GC", 40, "Flip a coin. If heads, this attack does 30 more damage.", [{"k":"flipBonus","amount":30}], "+"),
  ],
  flavor: "It slashes through grass with its sharp scythes, moving too fast for the human eye to track.",
}));
add(pokemon({
  id: "leafeon", dex: 470, name: "Leafeon", genus: "Verdant Pokémon", type: "grass", stage: 1, evolvesFrom: "Eevee", hp: 110, weakness: "fire", retreat: 1,
  attacks: [
    atk("Leaf Blade", "GC", 40, "Flip a coin. If heads, this attack does 30 more damage.", [{"k":"flipBonus","amount":30}], "+"),
    atk("Solar Cyclone", "GGC", 90, "Heal 20 damage from this Pokémon.", [{"k":"healSelf","amount":20}]),
  ],
  flavor: "When you see Leafeon asleep in a patch of sunshine, you’ll know it is using photosynthesis to produce clean air.",
}));
// ───────────────────────────── LIGHTNING ─────────────────────────────
add(pokemon({
  id: "pikachu", dex: 25, name: "Pikachu", genus: "Mouse Pokémon", type: "lightning", hp: 60, weakness: "fighting", retreat: 1,
  attacks: [
    atk("Quick Attack", "C", 10, "Flip a coin. If heads, this attack does 20 more damage.", [{"k":"flipBonus","amount":20}], "+"),
    atk("Thunder Jolt", "LC", 40, "This Pokémon does 10 damage to itself.", [{"k":"selfDamage","amount":10}]),
  ],
  flavor: "When it is angered, it immediately discharges the energy stored in the pouches in its cheeks.",
}));
add(pokemon({
  id: "raichu", dex: 26, name: "Raichu", genus: "Mouse Pokémon", type: "lightning", stage: 1, evolvesFrom: "Pikachu", hp: 120, weakness: "fighting", retreat: 1, holo: true,
  attacks: [
    atk("Circle Circuit", "LC", 20, "This attack does 20 more damage for each of your Benched Pokémon.", [{"k":"bonusPerOwnBench","per":20}], "+"),
    atk("Thunderbolt", "LLC", 120, "Discard 2 Lightning Energy from this Pokémon.", [{"k":"discardSelfEnergy","count":2,"type":"lightning"}]),
  ],
  flavor: "Its tail discharges electricity into the ground, protecting it from getting shocked.",
}));
add(pokemon({
  id: "magnemite", dex: 81, name: "Magnemite", genus: "Magnet Pokémon", type: "lightning", hp: 60, weakness: "fighting", retreat: 1,
  attacks: [
    atk("Thunder Wave", "L", 10, "Flip a coin. If heads, the Defending Pokémon is now Paralyzed.", [{"k":"status","cond":"paralyzed","flip":true}]),
    atk("Spark", "LC", 20, "This attack also does 10 damage to 1 of your opponent's Benched Pokémon.", [{"k":"snipe","amount":10}]),
  ],
  flavor: "The electromagnetic waves emitted by the units at the sides of its head expel antigravity, which allows it to float.",
}));
add(pokemon({
  id: "magneton", dex: 82, name: "Magneton", genus: "Magnet Pokémon", type: "lightning", stage: 1, evolvesFrom: "Magnemite", hp: 90, weakness: "fighting", retreat: 2,
  attacks: [
    atk("Tri Attack", "CC", 20, "Flip 3 coins. This attack does 20 damage for each heads.", [{"k":"multiFlip","coins":3,"per":20}], "×"),
    atk("Discharge", "LLC", 70),
  ],
  flavor: "Three Magnemite are linked by a strong magnetic force. Earaches will occur if you get too close.",
}));
add(pokemon({
  id: "magnezone", dex: 462, name: "Magnezone", genus: "Magnet Area Pokémon", type: "lightning", stage: 2, evolvesFrom: "Magneton", hp: 160, weakness: "fighting", retreat: 2, holo: true,
  ability: {"name":"Magnetic Circuit","key":"magneticCircuit","text":"Once during your turn, you may attach a Lightning Energy card from your discard pile to this Pokémon. If you do, put 10 damage on this Pokémon."},
  attacks: [
    atk("Zap Cannon", "LLCC", 140, "This Pokémon can't attack during your next turn.", [{"k":"noAttackNext"}]),
  ],
  flavor: "As it zooms through the sky, this Pokémon seems to be receiving signals of unknown origin while transmitting signals of unknown purpose.",
}));
add(pokemon({
  id: "zapdos", dex: 145, name: "Zapdos", genus: "Electric Pokémon", type: "lightning", hp: 120, weakness: "lightning", resistance: "fighting", retreat: 1, holo: true,
  attacks: [
    atk("Lightning Snipe", "LC", 30, "This attack also does 20 damage to 1 of your opponent's Benched Pokémon.", [{"k":"snipe","amount":20}]),
    atk("Chain Lightning", "LLCC", 90, "This attack also does 20 damage to each of your opponent's Benched Pokémon.", [{"k":"benchAll","amount":20}]),
  ],
  flavor: "This Pokémon has complete control over electricity. There are tales of Zapdos nesting in the dark depths of pitch-black thunderclouds.",
}));
add(pokemon({
  id: "jolteon", dex: 135, name: "Jolteon", genus: "Lightning Pokémon", type: "lightning", stage: 1, evolvesFrom: "Eevee", hp: 100, weakness: "fighting", retreat: 0,
  attacks: [
    atk("Pin Missile", "LC", 20, "Flip 4 coins. This attack does 20 damage for each heads.", [{"k":"multiFlip","coins":4,"per":20}], "×"),
    atk("Electro Bullet", "LLC", 70, "This attack also does 20 damage to 1 of your opponent's Benched Pokémon.", [{"k":"snipe","amount":20}]),
  ],
  flavor: "It concentrates the weak electric charges emitted by its cells and launches wicked lightning bolts.",
}));
// ───────────────────────────── PSYCHIC ─────────────────────────────
add(pokemon({
  id: "abra", dex: 63, name: "Abra", genus: "Psi Pokémon", type: "psychic", hp: 50, weakness: "darkness", resistance: "fighting", retreat: 1,
  attacks: [
    atk("Psyshot", "P", 20),
  ],
  flavor: "This Pokémon uses its psychic powers while it sleeps. The contents of Abra’s dreams affect the powers that the Pokémon wields.",
}));
add(pokemon({
  id: "kadabra", dex: 64, name: "Kadabra", genus: "Psi Pokémon", type: "psychic", stage: 1, evolvesFrom: "Abra", hp: 90, weakness: "darkness", resistance: "fighting", retreat: 1,
  attacks: [
    atk("Confuse Ray", "P", 20, "The Defending Pokémon is now Confused.", [{"k":"status","cond":"confused"}]),
    atk("Psybeam", "PC", 50),
  ],
  flavor: "Using its psychic power, Kadabra levitates as it sleeps. It uses its springy tail as a pillow.",
}));
add(pokemon({
  id: "alakazam", dex: 65, name: "Alakazam", genus: "Psi Pokémon", type: "psychic", stage: 2, evolvesFrom: "Kadabra", hp: 150, weakness: "darkness", resistance: "fighting", retreat: 1, holo: true,
  ability: {"name":"Mind Read","key":"psychicDraw","text":"Once during your turn, you may draw a card."},
  attacks: [
    atk("Mind Ruler", "PPC", 90, "This attack does 20 more damage for each Energy attached to the Defending Pokémon.", [{"k":"bonusPerDefenderEnergy","per":20}], "+"),
  ],
  flavor: "It has an incredibly high level of intelligence. Some say that Alakazam remembers everything that ever happens to it, from birth till death.",
}));
add(pokemon({
  id: "gastly", dex: 92, name: "Gastly", genus: "Gas Pokémon", type: "psychic", hp: 50, weakness: "darkness", resistance: "fighting", retreat: 1,
  attacks: [
    atk("Hypnosis", "P", 10, "The Defending Pokémon is now Asleep.", [{"k":"status","cond":"asleep"}]),
    atk("Lick", "PC", 20, "Flip a coin. If heads, the Defending Pokémon is now Paralyzed.", [{"k":"status","cond":"paralyzed","flip":true}]),
  ],
  flavor: "It wraps its opponent in its gas-like body, slowly weakening its prey by poisoning it through the skin.",
}));
add(pokemon({
  id: "haunter", dex: 93, name: "Haunter", genus: "Gas Pokémon", type: "psychic", stage: 1, evolvesFrom: "Gastly", hp: 90, weakness: "darkness", resistance: "fighting", retreat: 1,
  attacks: [
    atk("Nightmare", "PC", 30, "The Defending Pokémon is now Asleep.", [{"k":"status","cond":"asleep"}]),
    atk("Shadow Ball", "PPC", 60),
  ],
  flavor: "It likes to lurk in the dark and tap shoulders with a gaseous hand. Its touch causes endless shuddering.",
}));
add(pokemon({
  id: "gengar", dex: 94, name: "Gengar", genus: "Shadow Pokémon", type: "psychic", stage: 2, evolvesFrom: "Haunter", hp: 150, weakness: "darkness", resistance: "fighting", retreat: 1, holo: true,
  ability: {"name":"Cursed Shadow","key":"shadowCurse","text":"Once during your turn, you may put 10 damage on 1 of your opponent's Pokémon."},
  attacks: [
    atk("Poltergeist", "PPC", 80, "The Defending Pokémon is now Confused.", [{"k":"status","cond":"confused"}]),
  ],
  flavor: "To steal the life of its target, it slips into the prey’s shadow and silently waits for an opportunity.",
}));
add(pokemon({
  id: "mewtwo", dex: 150, name: "Mewtwo", genus: "Genetic Pokémon", type: "psychic", hp: 130, weakness: "darkness", resistance: "fighting", retreat: 2, holo: true,
  attacks: [
    atk("Psychic", "PC", 30, "This attack does 20 more damage for each Energy attached to the Defending Pokémon.", [{"k":"bonusPerDefenderEnergy","per":20}], "+"),
    atk("Psystrike", "PPCC", 130, "Discard 1 Psychic Energy from this Pokémon.", [{"k":"discardSelfEnergy","count":1,"type":"psychic"}]),
  ],
  flavor: "Its DNA is almost the same as Mew’s. However, its size and disposition are vastly different.",
}));
add(pokemon({
  id: "mew", dex: 151, name: "Mew", genus: "New Species Pokémon", type: "psychic", hp: 70, weakness: "darkness", resistance: "fighting", retreat: 0, holo: true,
  attacks: [
    atk("Mystic Draw", "C", 0, "Draw 2 cards.", [{"k":"drawCards","count":2}]),
    atk("Psywave", "PC", 20, "This attack does 10 more damage for each Energy attached to the Defending Pokémon.", [{"k":"bonusPerDefenderEnergy","per":10}], "+"),
  ],
  flavor: "When viewed through a microscope, this Pokémon’s short, fine, delicate hair can be seen.",
}));
add(pokemon({
  id: "espeon", dex: 196, name: "Espeon", genus: "Sun Pokémon", type: "psychic", stage: 1, evolvesFrom: "Eevee", hp: 110, weakness: "darkness", resistance: "fighting", retreat: 1,
  attacks: [
    atk("Psybeam", "PC", 30, "The Defending Pokémon is now Confused.", [{"k":"status","cond":"confused"}]),
    atk("Psychic Assault", "PPC", 70, "This attack also does 20 damage to 1 of your opponent's Benched Pokémon.", [{"k":"snipe","amount":20}]),
  ],
  flavor: "The tip of its forked tail quivers when it is predicting its opponent’s next move.",
}));
// ───────────────────────────── FIGHTING ─────────────────────────────
add(pokemon({
  id: "machop", dex: 66, name: "Machop", genus: "Superpower Pokémon", type: "fighting", hp: 70, weakness: "psychic", retreat: 1,
  attacks: [
    atk("Low Kick", "T", 20),
    atk("Karate Chop", "TC", 30),
  ],
  flavor: "Its whole body is composed of muscles. Even though it’s the size of a human child, it can hurl 100 grown-ups.",
}));
add(pokemon({
  id: "machoke", dex: 67, name: "Machoke", genus: "Superpower Pokémon", type: "fighting", stage: 1, evolvesFrom: "Machop", hp: 100, weakness: "psychic", retreat: 2,
  attacks: [
    atk("Strength", "TC", 40),
    atk("Submission", "TTC", 80, "This Pokémon does 20 damage to itself.", [{"k":"selfDamage","amount":20}]),
  ],
  flavor: "Its muscular body is so powerful, it must wear a power-save belt to be able to regulate its motions.",
}));
add(pokemon({
  id: "machamp", dex: 68, name: "Machamp", genus: "Superpower Pokémon", type: "fighting", stage: 2, evolvesFrom: "Machoke", hp: 170, weakness: "psychic", retreat: 3, holo: true,
  passive: {"name":"Guts","k":"reduce","amount":20,"text":"This Pokémon takes 20 less damage from attacks (after Weakness and Resistance)."},
  attacks: [
    atk("Seismic Toss", "TTCC", 130),
  ],
  flavor: "It quickly swings its four arms to rock its opponents with ceaseless punches and chops from all angles.",
}));
add(pokemon({
  id: "riolu", dex: 447, name: "Riolu", genus: "Emanation Pokémon", type: "fighting", hp: 70, weakness: "psychic", retreat: 1,
  attacks: [
    atk("Punch", "T", 20),
    atk("Quick Strike", "TC", 20, "Flip a coin. If heads, this attack does 20 more damage.", [{"k":"flipBonus","amount":20}], "+"),
  ],
  flavor: "They communicate with one another using their auras. They are able to run all through the night.",
}));
add(pokemon({
  id: "lucario", dex: 448, name: "Lucario", genus: "Aura Pokémon", type: "fighting", stage: 1, evolvesFrom: "Riolu", hp: 120, weakness: "psychic", retreat: 1, holo: true,
  attacks: [
    atk("Aura Sphere", "TC", 50, "This attack also does 20 damage to 1 of your opponent's Benched Pokémon.", [{"k":"snipe","amount":20}]),
    atk("Close Combat", "TTC", 110, "This Pokémon does 20 damage to itself.", [{"k":"selfDamage","amount":20}]),
  ],
  flavor: "It’s said that no foe can remain invisible to Lucario, since it can detect auras—even those of foes it could not otherwise see.",
}));
add(pokemon({
  id: "hitmonchan", dex: 107, name: "Hitmonchan", genus: "Punching Pokémon", type: "fighting", hp: 100, weakness: "psychic", retreat: 1,
  attacks: [
    atk("Jab", "T", 30),
    atk("Special Punch", "TTC", 70),
  ],
  flavor: "It corners its foes with combo punches from both sides, then finishes them off with a single straight punch launched at over 300 mph.",
}));
add(pokemon({
  id: "onix", dex: 95, name: "Onix", genus: "Rock Snake Pokémon", type: "fighting", hp: 110, weakness: "grass", retreat: 3,
  attacks: [
    atk("Harden", "T", 0, "Flip a coin. If heads, prevent all damage done to this Pokémon during your opponent's next turn.", [{"k":"shield","flip":true}]),
    atk("Rock Throw", "TTC", 60),
  ],
  flavor: "As it digs through the ground, it absorbs many hard objects. This is what makes its body so solid.",
}));
// ───────────────────────────── DARKNESS ─────────────────────────────
add(pokemon({
  id: "houndour", dex: 228, name: "Houndour", genus: "Dark Pokémon", type: "darkness", hp: 60, weakness: "grass", resistance: "psychic", retreat: 1,
  attacks: [
    atk("Bite", "D", 20),
    atk("Smog", "DC", 20, "Flip a coin. If heads, the Defending Pokémon is now Burned.", [{"k":"status","cond":"burned","flip":true}]),
  ],
  flavor: "It is smart enough to hunt in packs. It uses a variety of cries for communicating with others.",
}));
add(pokemon({
  id: "houndoom", dex: 229, name: "Houndoom", genus: "Dark Pokémon", type: "darkness", stage: 1, evolvesFrom: "Houndour", hp: 120, weakness: "grass", resistance: "psychic", retreat: 1,
  attacks: [
    atk("Dark Fang", "DC", 40, "The Defending Pokémon is now Burned.", [{"k":"status","cond":"burned"}]),
    atk("Crunch", "DDC", 80, "Flip a coin. If heads, discard an Energy from your opponent's Active Pokémon.", [{"k":"discardOppEnergy","count":1,"flip":true}]),
  ],
  flavor: "If you are burned by the flames it shoots from its mouth, the pain will never go away.",
}));
add(pokemon({
  id: "larvitar", dex: 246, name: "Larvitar", genus: "Rock Skin Pokémon", type: "darkness", hp: 70, weakness: "grass", resistance: "psychic", retreat: 1,
  attacks: [
    atk("Gnaw", "C", 10),
    atk("Bite", "DC", 30),
  ],
  flavor: "Born deep underground, this Pokémon becomes a pupa after eating enough dirt to make a mountain.",
}));
add(pokemon({
  id: "pupitar", dex: 247, name: "Pupitar", genus: "Hard Shell Pokémon", type: "darkness", stage: 1, evolvesFrom: "Larvitar", hp: 100, weakness: "grass", resistance: "psychic", retreat: 2,
  attacks: [
    atk("Hard Shell", "DC", 30, "Flip a coin. If heads, prevent all damage done to this Pokémon during your opponent's next turn.", [{"k":"shield","flip":true}]),
    atk("Dark Tackle", "DDC", 60),
  ],
  flavor: "This pupa flies around wildly by venting with great force the gas pressurized inside its body.",
}));
add(pokemon({
  id: "tyranitar", dex: 248, name: "Tyranitar", genus: "Armor Pokémon", type: "darkness", stage: 2, evolvesFrom: "Pupitar", hp: 190, weakness: "grass", resistance: "psychic", retreat: 3, holo: true,
  passive: {"name":"Sand Armor","k":"reduce","amount":20,"text":"This Pokémon takes 20 less damage from attacks (after Weakness and Resistance)."},
  attacks: [
    atk("Mountain Swing", "DDCC", 140, "This attack also does 20 damage to each of your opponent's Benched Pokémon.", [{"k":"benchAll","amount":20}]),
  ],
  flavor: "Extremely strong, it can change the landscape. It is so insolent that it doesn’t care about others.",
}));
add(pokemon({
  id: "umbreon", dex: 197, name: "Umbreon", genus: "Moonlight Pokémon", type: "darkness", stage: 1, evolvesFrom: "Eevee", hp: 110, weakness: "grass", resistance: "psychic", retreat: 1, holo: true,
  attacks: [
    atk("Moonlight Mirage", "D", 30, "The Defending Pokémon is now Confused.", [{"k":"status","cond":"confused"}]),
    atk("Shadow Bite", "DDC", 80, "Flip a coin. If heads, discard an Energy from your opponent's Active Pokémon.", [{"k":"discardOppEnergy","count":1,"flip":true}]),
  ],
  flavor: "When exposed to the moon’s aura, the rings on its body glow faintly and it gains a mysterious power.",
}));
add(pokemon({
  id: "absol", dex: 359, name: "Absol", genus: "Disaster Pokémon", type: "darkness", hp: 100, weakness: "grass", resistance: "psychic", retreat: 1,
  attacks: [
    atk("Dark Ambush", "D", 20, "This attack also does 10 damage to 1 of your opponent's Benched Pokémon.", [{"k":"snipe","amount":10}]),
    atk("Night Slash", "DDC", 70),
  ],
  flavor: "Swift as the wind, Absol races through fields and mountains. Its curved, bow-like horn is acutely sensitive to the warning signs of natural disasters.",
}));
// ───────────────────────────── COLORLESS ─────────────────────────────
add(pokemon({
  id: "eevee", dex: 133, name: "Eevee", genus: "Evolution Pokémon", type: "colorless", hp: 60, weakness: "fighting", retreat: 1,
  attacks: [
    atk("Quick Draw", "C", 10, "Draw a card.", [{"k":"drawCards","count":1}]),
    atk("Tackle", "CC", 20),
  ],
  flavor: "Its ability to evolve into many forms allows it to adapt smoothly and perfectly to any environment.",
}));
add(pokemon({
  id: "pidgey", dex: 16, name: "Pidgey", genus: "Tiny Bird Pokémon", type: "colorless", hp: 60, weakness: "lightning", resistance: "fighting", retreat: 1,
  attacks: [
    atk("Gust", "C", 10),
    atk("Quick Feather", "CC", 20, "Draw a card.", [{"k":"drawCards","count":1}]),
  ],
  flavor: "Very docile. If attacked, it will often kick up sand to protect itself rather than fight back.",
}));
add(pokemon({
  id: "pidgeotto", dex: 17, name: "Pidgeotto", genus: "Bird Pokémon", type: "colorless", stage: 1, evolvesFrom: "Pidgey", hp: 90, weakness: "lightning", resistance: "fighting", retreat: 1,
  attacks: [
    atk("Wing Attack", "CC", 40),
    atk("Whirlwind", "CCC", 60),
  ],
  flavor: "This Pokémon is full of vitality. It constantly flies around its large territory in search of prey.",
}));
add(pokemon({
  id: "pidgeot", dex: 18, name: "Pidgeot", genus: "Bird Pokémon", type: "colorless", stage: 2, evolvesFrom: "Pidgeotto", hp: 150, weakness: "lightning", resistance: "fighting", retreat: 0, holo: true,
  ability: {"name":"Air Mail","key":"airMail","text":"Once during your turn, you may draw a card."},
  attacks: [
    atk("Hurricane Wing", "CCC", 100),
  ],
  flavor: "This Pokémon flies at Mach 2 speed, seeking prey. Its large talons are feared as wicked weapons.",
}));
add(pokemon({
  id: "dratini", dex: 147, name: "Dratini", genus: "Dragon Pokémon", type: "colorless", hp: 70, weakness: "lightning", retreat: 1,
  attacks: [
    atk("Wrap", "C", 10, "Flip a coin. If heads, the Defending Pokémon is now Paralyzed.", [{"k":"status","cond":"paralyzed","flip":true}]),
    atk("Dragon Tail", "CC", 30),
  ],
  flavor: "It sheds many layers of skin as it grows larger. During this process, it is protected by a rapid waterfall.",
}));
add(pokemon({
  id: "dragonair", dex: 148, name: "Dragonair", genus: "Dragon Pokémon", type: "colorless", stage: 1, evolvesFrom: "Dratini", hp: 100, weakness: "lightning", retreat: 2,
  attacks: [
    atk("Slam", "CC", 30, "Flip 2 coins. This attack does 30 damage for each heads.", [{"k":"multiFlip","coins":2,"per":30}], "×"),
    atk("Dragon Pulse", "CCC", 70),
  ],
  flavor: "They say that if it emits an aura from its whole body, the weather will begin to change instantly.",
}));
add(pokemon({
  id: "dragonite", dex: 149, name: "Dragonite", genus: "Dragon Pokémon", type: "colorless", stage: 2, evolvesFrom: "Dragonair", hp: 180, weakness: "lightning", resistance: "fighting", retreat: 2, holo: true,
  attacks: [
    atk("Hurricane", "CCC", 90, "Heal 20 damage from this Pokémon.", [{"k":"healSelf","amount":20}]),
    atk("Hyper Beam", "CCCC", 150, "Flip a coin. If heads, discard an Energy from your opponent's Active Pokémon.", [{"k":"discardOppEnergy","count":1,"flip":true}]),
  ],
  flavor: "It is said that somewhere in the ocean lies an island where these gather. Only they live there.",
}));
add(pokemon({
  id: "snorlax", dex: 143, name: "Snorlax", genus: "Sleeping Pokémon", type: "colorless", hp: 140, weakness: "fighting", retreat: 3,
  passive: {"name":"Thick Fat","k":"reduce","amount":20,"text":"This Pokémon takes 20 less damage from attacks (after Weakness and Resistance)."},
  attacks: [
    atk("Rest", "CC", 0, "Heal 60 damage from this Pokémon. This Pokémon is now Asleep.", [{"k":"healSelf","amount":60},{"k":"sleepSelf"}]),
    atk("Body Slam", "CCC", 80, "Flip a coin. If heads, the Defending Pokémon is now Paralyzed.", [{"k":"status","cond":"paralyzed","flip":true}]),
  ],
  flavor: "This gluttonous Pokémon eats constantly, apart from when it’s asleep. It devours nearly 900 pounds of food per day.",
}));

// ───────────────────────────── TRAINERS ─────────────────────────────
add(trainer({"id":"potion","name":"Potion","sub":"item","effect":"heal","amount":30,"art":"potion","text":"Heal 30 damage from 1 of your Pokémon."}));
add(trainer({"id":"full-heal","name":"Full Heal","sub":"item","effect":"cure","art":"herb","text":"Your Active Pokémon recovers from all Special Conditions. Heal 20 damage from it."}));
add(trainer({"id":"switch","name":"Switch","sub":"item","effect":"switch","art":"stone","text":"Switch your Active Pokémon with 1 of your Benched Pokémon."}));
add(trainer({"id":"poke-ball","name":"Poké Ball","sub":"item","effect":"searchBasic","art":"pokeball","text":"Search your deck for a Basic Pokémon, reveal it, and put it into your hand. Then, shuffle your deck."}));
add(trainer({"id":"evolution-incense","name":"Evolution Incense","sub":"item","effect":"searchEvo","art":"incense","text":"Search your deck for an Evolution Pokémon, reveal it, and put it into your hand. Then, shuffle your deck."}));
add(trainer({"id":"energy-search","name":"Energy Search","sub":"item","effect":"searchEnergy","art":"charm","text":"Search your deck for a Basic Energy card, reveal it, and put it into your hand. Then, shuffle your deck."}));
add(trainer({"id":"night-stretcher","name":"Night Stretcher","sub":"item","effect":"recoverCreature","art":"stretcher","text":"Put a Pokémon card from your discard pile into your hand."}));
add(trainer({"id":"energy-retrieval","name":"Energy Retrieval","sub":"item","effect":"recoverEnergy","art":"retrieval","text":"Put up to 2 Basic Energy cards from your discard pile into your hand."}));
add(trainer({"id":"rare-candy","name":"Rare Candy","sub":"item","effect":"rareCandy","art":"candy","text":"Choose 1 of your Basic Pokémon in play (not played this turn, and not on your first turn) and evolve it directly into a Stage 2 Pokémon from your hand."}));
add(trainer({"id":"professors-research","name":"Professor's Research","sub":"supporter","effect":"scholar","art":"research","text":"Discard your hand and draw 7 cards."}));
add(trainer({"id":"cynthia","name":"Cynthia","sub":"supporter","effect":"cynthia","art":"cynthia","text":"Shuffle your hand into your deck. Then, draw 6 cards."}));
add(trainer({"id":"hop","name":"Hop","sub":"supporter","effect":"draw3","art":"hop","text":"Draw 3 cards."}));
add(trainer({"id":"judge","name":"Judge","sub":"supporter","effect":"freshStart","art":"judge","text":"Each player shuffles their hand into their deck and draws 4 cards."}));
add(trainer({"id":"boss-orders","name":"Boss's Orders","sub":"supporter","effect":"gust","art":"boss","text":"Switch 1 of your opponent's Benched Pokémon with their Active Pokémon."}));
add(trainer({"id":"pokemon-center-lady","name":"Pokémon Center Lady","sub":"supporter","effect":"medic","amount":60,"art":"medic","text":"Heal 60 damage from 1 of your Pokémon. If it is your Active Pokémon, it also recovers from all Special Conditions."}));

// ───────────────────────────── ENERGY ─────────────────────────────
for (const t of TYPES.filter((t) => t !== 'colorless')) {
  add({ kind: 'energy', id: `energy-${t}`, name: `${TYPE_INFO[t].name} Energy`, type: t, basic: true, provides: [t] });
}
add({
  kind: 'energy', id: 'energy-dce', name: 'Double Colorless Energy', type: 'colorless', basic: false,
  provides: ['colorless', 'colorless'], text: 'Provides two Colorless Energy at once.',
});

export const CARDS = Object.fromEntries(list.map((c) => [c.id, c]));
export const CARD_LIST = list;

export const isCreature = (c) => c?.kind === 'creature';
export const isBasicCreature = (c) => c?.kind === 'creature' && c.stage === 0;
export const isEvolution = (c) => c?.kind === 'creature' && c.stage > 0;
export const isEnergy = (c) => c?.kind === 'energy';
export const isTrainer = (c) => c?.kind === 'trainer';

/** Given a Stage 2 Pokémon card, returns the Basic Pokémon name it evolves from via Rare Candy. */
export function stage2BasicName(c) {
  if (!c || c.kind !== 'creature' || c.stage !== 2 || !c.evolvesFrom) return null;
  const mid = list.find((x) => x.kind === 'creature' && x.name === c.evolvesFrom);
  return mid?.evolvesFrom || null;
}

// ───────────────────────────── PRESET DECKS ─────────────────────────────
const CORE_TRAINERS = {
  'professors-research': 2, 'cynthia': 2, 'hop': 2, 'poke-ball': 3,
  'evolution-incense': 2, 'energy-search': 2, 'potion': 2, 'switch': 1,
  'boss-orders': 1, 'night-stretcher': 1,
};

export const PRESET_DECKS = {
  charizard: {
    name: 'Charizard Blaze', types: ['fire', 'fighting'], mascot: 'charizard', leader: 'Gym Leader Blaine',
    blurb: "Scorch the board with Charizard's Infernal Reign, Ninetales burns, and Lucario snipes.",
    cards: {
      charmander: 4, charmeleon: 3, charizard: 2, vulpix: 3, ninetales: 2,
      growlithe: 2, arcanine: 2, moltres: 1, riolu: 2, lucario: 1,
      ...CORE_TRAINERS, 'rare-candy': 2,
      'energy-fire': 13, 'energy-fighting': 3, 'energy-dce': 2,
    },
  },
  blastoise: {
    name: 'Blastoise Torrent', types: ['water'], mascot: 'blastoise', leader: 'Gym Leader Misty',
    blurb: "Flood the arena with Blastoise's Rain Dance, Gyarados power, and Articuno freezes.",
    cards: {
      squirtle: 4, wartortle: 3, blastoise: 2, magikarp: 2, gyarados: 2,
      lapras: 2, articuno: 1, eevee: 3, vaporeon: 2,
      ...CORE_TRAINERS, 'rare-candy': 1, 'energy-retrieval': 1,
      'energy-water': 17, 'energy-dce': 2,
    },
  },
  venusaur: {
    name: 'Venusaur Grove', types: ['grass', 'colorless'], mascot: 'venusaur', leader: 'Gym Leader Erika',
    blurb: 'Heal through every hit with Venusaur while Vileplume locks foes with Poison and Sleep.',
    cards: {
      bulbasaur: 4, ivysaur: 3, venusaur: 2, oddish: 3, gloom: 2, vileplume: 2,
      scyther: 2, eevee: 2, leafeon: 1, snorlax: 1,
      ...CORE_TRAINERS, 'rare-candy': 1, 'pokemon-center-lady': 1,
      'energy-grass': 16, 'energy-dce': 2,
    },
  },
  pikachu: {
    name: 'Pikachu Surge', types: ['lightning', 'colorless'], mascot: 'pikachu', leader: 'Lt. Surge',
    blurb: 'Fast Lightning strikes with Raichu, Zapdos bench snipes, and Pidgeot draw power.',
    cards: {
      pikachu: 4, raichu: 3, magnemite: 3, magneton: 2, magnezone: 2,
      zapdos: 2, pidgey: 3, pidgeotto: 2, pidgeot: 1,
      ...CORE_TRAINERS, 'rare-candy': 1, 'full-heal': 1,
      'energy-lightning': 16, 'energy-dce': 2,
    },
  },
  mewtwo: {
    name: 'Mewtwo & Gengar', types: ['psychic', 'darkness'], mascot: 'mewtwo', leader: 'Gym Leader Sabrina',
    blurb: 'Psychic domination: Alakazam card draw, Gengar chip damage, and Mewtwo heavy hits.',
    cards: {
      abra: 3, kadabra: 2, alakazam: 2, gastly: 3, haunter: 2, gengar: 2,
      mewtwo: 2, mew: 2, eevee: 2, espeon: 1, umbreon: 1,
      ...CORE_TRAINERS, 'rare-candy': 1, 'judge': 1,
      'energy-psychic': 13, 'energy-darkness': 3, 'energy-dce': 2,
    },
  },
  tyranitar: {
    name: 'Tyranitar Crush', types: ['darkness', 'fighting'], mascot: 'tyranitar', leader: 'Champion Cynthia',
    blurb: 'Armored titans Tyranitar and Machamp smash through defenses while Houndoom burns.',
    cards: {
      larvitar: 4, pupitar: 3, tyranitar: 2, houndour: 2, houndoom: 2, absol: 2,
      machop: 3, machoke: 2, machamp: 2,
      ...CORE_TRAINERS, 'rare-candy': 2,
      'energy-darkness': 10, 'energy-fighting': 6, 'energy-dce': 2,
    },
  },
  dragonite: {
    name: 'Dragonite & Eevee', types: ['colorless', 'fighting'], mascot: 'dragonite', leader: 'Champion Lance',
    blurb: 'Unleash Dragonite and adaptive Eeveelutions powered by Double Colorless Energy.',
    cards: {
      dratini: 4, dragonair: 3, dragonite: 2,
      eevee: 4, flareon: 1, vaporeon: 1, jolteon: 1, umbreon: 1,
      snorlax: 2, hitmonchan: 2, onix: 1,
      ...CORE_TRAINERS, 'rare-candy': 2,
      'energy-dce': 4, 'energy-fighting': 4, 'energy-fire': 3, 'energy-water': 3, 'energy-lightning': 2, 'energy-darkness': 2,
    },
  },
};

export const DECK_SIZE = 60;
export const MAX_COPIES = 4;

export function expandDeck(counts) {
  const out = [];
  for (const [id, n] of Object.entries(counts)) for (let i = 0; i < n; i++) out.push(id);
  return out;
}

/** Returns null if valid, otherwise an error string. */
export function validateDeck(counts) {
  if (!counts || typeof counts !== 'object') return 'Deck is missing.';
  let total = 0;
  let basics = 0;
  const byName = {};
  for (const [id, n] of Object.entries(counts)) {
    const c = CARDS[id];
    if (!c) return `Unknown card: ${id}`;
    if (!Number.isInteger(n) || n < 0) return `Bad count for ${c.name}`;
    total += n;
    if (isBasicCreature(c)) basics += n;
    if (!(isEnergy(c) && c.basic)) {
      byName[c.name] = (byName[c.name] || 0) + n;
      if (byName[c.name] > MAX_COPIES) return `You can only have ${MAX_COPIES} copies of ${c.name}.`;
    }
  }
  if (total !== DECK_SIZE) return `A deck must have exactly ${DECK_SIZE} cards (this one has ${total}).`;
  if (basics < 1) return 'A deck needs at least 1 Basic Pokémon.';
  return null;
}
