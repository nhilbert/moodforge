// The types a new scene can start from, and the scene each one makes. No interface.

import { emptyPads, emptyScene, newId, newPart, type AmbienceElement, type Scene } from "@moodforge/domain";

const part = (label: string, type: AmbienceElement["type"], interval_s?: [number, number], default_on = true) =>
  newPart(label, type, [], { default_on, ...(interval_s ? { interval_s } : {}) });

/** Small skeletons: named ambience parts and sound slots to fill, no files. Everything can be changed. */
export const TYPES: { name: string; summary: string; mood: string; bed: string; parts: AmbienceElement[]; pads: string[] }[] = [
  { name: "Tavern", summary: "Warm, busy inn", mood: "Light-hearted", bed: "Tavern", pads: ["Door", "Coins", "Mug on table"],
    parts: [part("Crowd murmur", "continuous"), part("Fire crackle", "continuous"), part("Mugs and cutlery", "occasional", [6, 20])] },
  { name: "Cave", summary: "Dark tunnels, water", mood: "Mystery", bed: "Cave", pads: ["Rockfall", "Bat wings"],
    parts: [part("Low wind in tunnels", "continuous"), part("Dripping water", "occasional", [3, 10]), part("Distant rumble", "occasional", [30, 90], false)] },
  { name: "Harbour", summary: "Pier, ships, gulls", mood: "Calm", bed: "Harbour", pads: ["Ship bell", "Splash"],
    parts: [part("Waves on the pier", "continuous"), part("Gulls", "occasional", [10, 40]), part("Ropes and wood creaking", "occasional", [8, 25])] },
  { name: "Camp at night", summary: "Fire under open sky", mood: "Calm", bed: "Camp", pads: ["Twig snaps", "Wolf howl"],
    parts: [part("Campfire", "continuous"), part("Night insects", "continuous"), part("Owl", "occasional", [30, 90])] },
  { name: "Forest", summary: "Deep woods by day", mood: "Mystery", bed: "Forest", pads: ["Branch breaks", "Bird flies off"],
    parts: [part("Wind in the trees", "continuous"), part("Birdsong", "occasional", [5, 20]), part("Woodpecker", "occasional", [30, 90], false)] },
  { name: "Dungeon", summary: "Stone, chains, dread", mood: "Tense", bed: "Dungeon", pads: ["Iron door", "Chains", "Scream"],
    parts: [part("Low hum of stone halls", "continuous"), part("Water dripping", "occasional", [4, 12]), part("Chains rattling", "occasional", [20, 60])] },
];

export function fromType(t: (typeof TYPES)[number]): Scene {
  const s = emptyScene(t.name);
  s.summary = t.summary;
  s.default_mood = t.mood;
  s.soundscapes = [{ id: newId(), name: t.bed, elements: t.parts.map((p) => ({ ...p, id: newId() })) }];
  s.pads = emptyPads(t.pads);
  return s;
}
