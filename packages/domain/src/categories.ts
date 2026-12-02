// Controlled vocabulary for library matching (asset-reuse research, R1, 2026-12-01).
// Sound effects and ambience carry exactly one category, a subset of the Universal Category
// System (UCS; Nielsen, Drury, Paquin; v8.2, 2023) cut down to what tabletop RPGs need.
// A library asset is offered only for a request of the same category; free text ranks
// within it. Music carries moods from a fixed list plus an intensity.

import { splitNegation } from "./text";

export interface SoundCategory {
  id: string;
  label: string;
  /** Closest UCS category-subcategory, for orientation and later import from UCS-named files. */
  ucs: string;
  /** Lower-case words that suggest the category in a description (first guess only). */
  words: string[];
}

const c = (id: string, label: string, ucs: string, words: string): SoundCategory => ({ id, label, ucs, words: words.split(" ") });

export const SOUND_CATEGORIES: readonly SoundCategory[] = [
  // Ambience: the sound of a place (beds)
  c("amb-tavern", "Ambience: tavern, inn", "AMBIENCE-PUBLIC PLACE", "tavern inn pub alehouse taproom"),
  c("amb-town", "Ambience: town, market, street", "AMBIENCE-URBAN", "town city market street village square harbour harbor port"),
  c("amb-forest", "Ambience: forest, woods", "AMBIENCE-FOREST", "forest woods woodland grove jungle"),
  c("amb-field", "Ambience: fields, meadow, plains", "AMBIENCE-RURAL", "field meadow plain plains grassland farm countryside"),
  c("amb-mountain", "Ambience: mountain, high wind", "AMBIENCE-MOUNTAIN", "mountain peak pass cliff highland"),
  c("amb-cave", "Ambience: cave, mine", "AMBIENCE-CAVE", "cave cavern mine tunnel grotto underground"),
  c("amb-dungeon", "Ambience: dungeon, crypt, cellar", "AMBIENCE-INTERIOR", "dungeon crypt tomb cellar catacomb vault prison"),
  c("amb-temple", "Ambience: temple, church, hall", "AMBIENCE-INTERIOR", "temple church chapel cathedral shrine hall throne"),
  c("amb-sea", "Ambience: sea, coast, ship deck", "AMBIENCE-SEASIDE", "sea ocean coast beach shore deck"),
  c("amb-swamp", "Ambience: swamp, marsh", "AMBIENCE-SWAMP", "swamp marsh bog fen"),
  c("amb-night", "Ambience: night outdoors", "AMBIENCE-NIGHT", "night nocturnal"),
  c("amb-battle", "Ambience: distant battle", "AMBIENCE-WAR", "battlefield battle war siege"),
  // Weather and elements
  c("weather-rain", "Rain", "RAIN-GENERAL", "rain drizzle downpour rainfall shower"),
  c("weather-thunder", "Thunder", "WEATHER-THUNDER", "thunder thunderclap lightning"),
  c("weather-wind", "Wind", "WIND-GENERAL", "wind gust breeze howling blizzard gale"),
  c("fire-small", "Fire: campfire, hearth, torch", "FIRE-CRACKLE", "fire crackle crackling campfire hearth fireplace torch embers candle"),
  c("fire-large", "Fire: blaze, burning building", "FIRE-BURNING", "blaze inferno burning wildfire flames"),
  c("explosion", "Explosion", "EXPLOSIONS-REAL", "explosion explode blast detonation"),
  c("water-drip", "Water: drips", "WATER-DRIP", "drip dripping drops droplets"),
  c("water-flow", "Water: stream, river, fountain", "WATER-FLOW", "stream river brook creek fountain waterfall flowing"),
  c("water-waves", "Water: waves, surf", "WATER-WAVE", "waves surf breakers"),
  c("water-splash", "Water: splash", "WATER-SPLASH", "splash splashing plunge"),
  // Doors and mechanisms
  c("door-wood", "Door: wood", "DOORS-WOOD", "door wooden wood"),
  c("door-metal", "Door: metal, gate, portcullis", "DOORS-METAL", "door metal iron gate portcullis grate"),
  c("door-stone", "Door: stone, secret passage", "DOORS-STONE", "door stone slab secret sarcophagus"),
  c("mech-trap", "Mechanism: trap, lever, gears", "MECHANICAL-MISC", "trap lever gears gear mechanism clockwork winch crank pulley"),
  c("lock-key", "Lock, key, chest", "LOCKS-KEY", "lock key keys unlock chest padlock"),
  // Weapons and combat
  c("weapon-unsheath", "Weapon drawn", "WEAPONS-SWORD", "unsheath unsheathed unsheathing draw drawn drawing sheath"),
  c("weapon-sword", "Sword clash, blade hits", "WEAPONS-SWORD", "sword clash blade blades parry swords steel"),
  c("weapon-blunt", "Blunt hit: club, hammer, punch", "WEAPONS-BLUNT", "punch club hammer mace blunt bludgeon"),
  c("weapon-bow", "Bow, arrow, crossbow", "WEAPONS-BOW", "bow arrow arrows crossbow bolt"),
  c("armor", "Armour, chain mail movement", "ARMOR-MISC", "armor armour chainmail mail plate"),
  // Foley and objects
  c("footsteps", "Footsteps", "FOOTSTEPS-MISC", "footsteps steps footstep walking running marching"),
  c("chain", "Chains", "CHAINS-GENERAL", "chain chains shackles rattling"),
  c("coins", "Coins", "COINS-GENERAL", "coin coins gold purse"),
  c("glass", "Glass: clink, break", "GLASS-BREAK", "glass bottle mug mugs tankard clink"),
  c("paper", "Paper, book, scroll", "PAPER-MISC", "paper book scroll page pages parchment"),
  c("wood-creak", "Wood creak: floor, ship, beam", "WOOD-CREAK", "creak creaking beam floorboards timber hull"),
  c("debris", "Collapse, rockfall, crash", "ROCKS-DEBRIS", "collapse rockfall rubble debris crash cave-in falling"),
  c("bell", "Bell", "BELLS-GENERAL", "bell bells chime toll tolling gong"),
  c("horn", "Horn, trumpet signal", "MUSICAL-BRASS", "horn trumpet fanfare signal"),
  c("drum", "Drums (signal, war drums)", "MUSICAL-PERCUSSION", "drum drums drumming"),
  // Magic and the uncanny
  c("magic-spell", "Magic: spell, cast, zap", "MAGIC-SPELL", "spell magic magical cast casting zap arcane teleport fireball"),
  c("magic-drone", "Magic: eerie drone, aura", "MAGIC-ELEMENTAL", "drone aura eerie hum humming otherworldly portal"),
  c("ghost", "Ghost, spirit, whispers", "CREATURES-ETHEREAL", "ghost spirit spectral wraith whisper whispers whispering haunting moan"),
  c("monster", "Monster: roar, growl", "CREATURES-MONSTER", "monster roar roaring growl beast troll dragon ogre creature"),
  // Animals
  c("animal-dog", "Dog, hound, fox", "DOGS-BARK", "dog dogs bark barking hound hounds baying yelp husky huskies fox foxes vixen"),
  c("animal-wolf", "Wolf", "ANIMALS-WOLF", "wolf wolves howl howling"),
  c("animal-horse", "Horse", "HORSE-GENERAL", "horse horses hooves hoof hoofbeat hoofbeats horseback rider riders whinny neigh gallop galloping trot trotting"),
  c("animal-bird", "Birds", "BIRDS-GENERAL", "bird birds birdsong crow crows raven owl songbird gull gulls"),
  c("animal-cat", "Cat", "CATS-GENERAL", "cat cats meow purr hiss"),
  c("animal-rodent", "Rats, bats", "ANIMALS-RODENT", "rat rats mouse mice bat bats squeak"),
  c("animal-insect", "Insects", "INSECTS-GENERAL", "insect insects crickets cicadas flies buzzing bees"),
  c("animal-farm", "Farm animals", "ANIMALS-FARM", "cow cows sheep goat pig chicken chickens rooster"),
  // People
  c("crowd", "Crowd, chatter, murmur", "CROWDS-GENERAL", "crowd chatter murmur people talking voices patrons"),
  c("voice-scream", "Scream, shout, battle cry", "VOICES-SCREAM", "scream screaming shout shouting yell cry"),
  c("voice-laugh", "Laughter", "VOICES-LAUGH", "laugh laughter laughing cackle giggle"),
  c("vehicle-cart", "Cart, wagon, carriage", "VEHICLES-HORSE-DRAWN", "cart wagon carriage wheels coach"),
  c("other", "Other", "MISC-MISC", ""),
];

const BY_ID = new Map(SOUND_CATEGORIES.map((x) => [x.id, x]));
export const isSoundCategory = (id: unknown): id is string => typeof id === "string" && BY_ID.has(id);
export const soundCategory = (id: string | undefined) => (id ? BY_ID.get(id) : undefined);

/**
 * First guess of a category from a description: the category with most word hits; ties go
 * to an ambience category for beds and to a non-ambience category otherwise, and among those to
 * an animal. "other" when nothing fits. The planner or the GM may override it.
 *
 * An animal named before any place or time word is the subject and decides: "crickets chirping
 * at night" is insects, "horses grazing in a meadow" is horse, also for beds. A place named first
 * keeps the place: "forest at night with owls and crickets" stays forest.
 */
/** Words that make a sound a door: without one of them, "wooden", "stone" or "iron" describe something else. */
const DOOR_NOUNS = new Set(["door", "doors", "gate", "gates", "portcullis", "hatch", "trapdoor", "grate", "sarcophagus", "doorway", "shutter", "shutters"]);

/** Whether a description names a door, gate or hatch (and not just a material such as wood or stone). */
export function mentionsDoor(text: string): boolean {
  return splitNegation(text).positive.split(" ").some((w) => DOOR_NOUNS.has(w));
}

export function guessCategory(text: string, kind?: string): string {
  // Negated words ("no birds") say what the sound is not, so they do not count.
  const words = [...new Set(splitNegation(text).positive.split(" ").filter(Boolean))];
  const aDoor = words.some((w) => DOOR_NOUNS.has(w));
  const preferAmb = kind === "ambience_bed";
  let best = "other", bestScore = 0;
  let animal = "", animalScore = 0, animalAt = Infinity, placeAt = Infinity;
  for (const cat of SOUND_CATEGORIES) {
    // "coins on a wooden table", "footsteps on a stone floor": materials only choose among doors.
    if (cat.id.startsWith("door-") && !aDoor) continue;
    let hits = 0, first = Infinity;
    words.forEach((w, i) => {
      if (cat.words.includes(w) || (w.length > 3 && w.endsWith("s") && cat.words.includes(w.slice(0, -1)))) { hits++; if (i < first) first = i; }
    });
    if (!hits) continue;
    const isAmb = cat.id.startsWith("amb-"), isAnimal = cat.id.startsWith("animal-");
    const score = hits + (isAmb === preferAmb ? 0.5 : 0) + (isAnimal ? 0.25 : 0);
    if (score > bestScore) (best = cat.id), (bestScore = score);
    if (isAmb && first < placeAt) placeAt = first;
    // The animal named first leads; among animals named at the same word, the better score.
    if (isAnimal && (first < animalAt || (first === animalAt && score > animalScore))) (animal = cat.id), (animalScore = score), (animalAt = first);
  }
  return animal && placeAt < Infinity && animalAt < placeAt ? animal : best;
}

/** Fixed music mood list (research R1: no published standard fits scene use better). */
export const MUSIC_MOODS = [
  "Light-hearted", "Calm", "Mystery", "Tense", "Danger", "Horror", "Melancholy", "Epic", "Triumphant", "Sacred",
] as const;
export type MusicMood = (typeof MUSIC_MOODS)[number];
export const isMusicMood = (m: unknown): m is MusicMood => MUSIC_MOODS.includes(m as MusicMood);

export const INTENSITIES = ["low", "mid", "high"] as const;
export type Intensity = (typeof INTENSITIES)[number];
export const isIntensity = (v: unknown): v is Intensity => INTENSITIES.includes(v as Intensity);
