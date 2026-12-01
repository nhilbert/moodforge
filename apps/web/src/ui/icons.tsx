// Pad icons (Lucide, ISC licence). A pad shows its chosen icon, else one guessed from its
// label, else a generic sound icon.
import {
  Activity, Anchor, AudioLines, Axe, Beer, Bell, Biohazard, Bird, Bomb, Bone, BookOpen, Bug, Castle, Cat, Clock,
  CloudLightning, CloudRain, Coins, Crown, Dog, DoorClosed, DoorOpen, Droplets, Drum, Eye, Feather, Flame, FlaskConical,
  Footprints, Ghost, GlassWater, Hammer, HeartPulse, Hourglass, Key, Laugh, Link, Lock, Megaphone, Moon, Mountain, Music,
  Rabbit, Rat, Scroll, Shield, Ship, Siren, Skull, Snowflake, Sparkles, Sun, Sword, Swords, Target, TreePine, Trophy,
  Users, WandSparkles, Waves, Wind, Wine, Zap,
} from "lucide-preact";
import type { ComponentType } from "preact";

type Icon = ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean }>;

export const ICONS: Record<string, Icon> = {
  bell: Bell, thunder: CloudLightning, rain: CloudRain, "door-closed": DoorClosed, door: DoorOpen, hit: Hammer,
  wind: Wind, magic: Sparkles, wand: WandSparkles, zap: Zap, coins: Coins, water: Droplets, waves: Waves,
  sword: Sword, swords: Swords, axe: Axe, shield: Shield, target: Target, skull: Skull, ghost: Ghost, bone: Bone,
  steps: Footprints, dog: Dog, cat: Cat, bird: Bird, rat: Rat, rabbit: Rabbit, bug: Bug, fire: Flame, bomb: Bomb,
  glass: GlassWater, wine: Wine, beer: Beer, heart: HeartPulse, book: BookOpen, scroll: Scroll, chain: Link,
  key: Key, lock: Lock, eye: Eye, crowd: Users, laugh: Laugh, shout: Megaphone, alarm: Siren, music: Music, drum: Drum,
  clock: Clock, hourglass: Hourglass, moon: Moon, sun: Sun, snow: Snowflake, forest: TreePine, mountain: Mountain,
  castle: Castle, ship: Ship, anchor: Anchor, potion: FlaskConical, poison: Biohazard, feather: Feather, crown: Crown,
  trophy: Trophy, pulse: Activity, sound: AudioLines,
};

// First matching keyword wins; English and German, since adventure texts may be German.
const GUESS: [RegExp, string][] = [
  [/bell|glocke|gong/i, "bell"], [/thunder|donner|lightning|blitz/i, "thunder"], [/rain|regen/i, "rain"],
  [/slam|knall|zuschlag/i, "door-closed"], [/door|tür|gate|tor\b|creak|knarr/i, "door"],
  [/wind|whoosh|gust|sturm|storm|böe/i, "wind"], [/magic|zauber|spell|shimmer|zap/i, "magic"],
  [/coin|münz|gold|money/i, "coins"], [/splash|drip|tropf|water|wasser|platsch/i, "water"],
  [/clash|swords|kampf|battle|fight/i, "swords"], [/sword|schwert|blade|klinge/i, "sword"], [/axe|axt/i, "axe"],
  [/arrow|pfeil|bow|bogen/i, "target"], [/scream|schrei|shout|ruf|roar|brüll/i, "shout"],
  [/ghost|geist|spirit|whisper|flüster/i, "ghost"], [/skull|death|tod|bone|knochen/i, "skull"],
  [/step|schritt|foot|walk/i, "steps"], [/dog|hund|wolf|howl|bark|bellen/i, "dog"], [/cat|katze/i, "cat"],
  [/bird|vogel|crow|krähe|owl|eule|gull|möwe/i, "bird"], [/\brats?\b|ratte|mouse|maus/i, "rat"],
  [/fire|feuer|flame|torch|fackel/i, "fire"], [/explo|bomb|blast/i, "bomb"], [/glass|glas|bottle|flasche/i, "glass"],
  [/mug|krug|beer|bier|\bale\b|tavern|taverne/i, "beer"], [/heart|herz/i, "heart"], [/book|buch|page/i, "book"],
  [/chain|kette/i, "chain"], [/key|schlüssel/i, "key"], [/lock|schloss/i, "lock"], [/laugh|lach/i, "laugh"],
  [/crowd|menge|people|leute/i, "crowd"], [/horn|alarm|siren/i, "alarm"], [/drum|trommel/i, "drum"],
  [/hit|schlag|punch|thud|hammer|impact/i, "hit"], [/potion|trank/i, "potion"], [/clock|\buhr/i, "clock"],
];

export function padIcon(label: string, icon?: string | null): Icon {
  if (icon && ICONS[icon]) return ICONS[icon];
  for (const [re, k] of GUESS) if (re.test(label)) return ICONS[k];
  return ICONS.sound;
}
