// Edits of a scene that more than one screen makes: new and copied scenes, new parts of a
// background, putting a file in and taking it out. They change the scene they are given.

import { newId } from "./ids";
import { GAME_STATES, type AmbienceElement, type Asset, type FxPad, type GameState, type Scene } from "./types";

/** The first eight sounds have the keys 1 to 8; the rest are played by click. */
export const PAD_KEYS = 8;
/** Seconds between two sounds of an occasional part that nobody has set. */
export const SPOT_INTERVAL: [number, number] = [8, 20];

export const emptyPads = (labels: string[] = []): FxPad[] =>
  Array.from({ length: PAD_KEYS }, (_, i) => ({ key: i + 1, label: labels[i] ?? "", asset_id: null }));

/** A part of a background as it starts, wherever it is added from. */
export const newPart = (label: string, type: AmbienceElement["type"], assets: string[] = [], over: Partial<AmbienceElement> = {}): AmbienceElement => ({
  id: newId(), label, type, assets, default_on: true, pan_range: 0.7,
  // An occasional sound comes and goes over what plays all the time, so it is a little louder.
  level: type === "occasional" ? 0.7 : 0.6,
  interval_s: type === "occasional" ? [...SPOT_INTERVAL] : undefined,
  ...over,
});

/** The kind of part a file makes. */
export const partType = (a: Pick<Asset, "kind">): AmbienceElement["type"] => (a.kind === "ambience_spot" ? "occasional" : "continuous");

export const emptyScene = (name: string): Scene => ({
  id: newId(), name, summary: "", default_mood: "Mystery",
  slots: GAME_STATES.map((state) => ({ state, pins: [], mode: "shuffle" as const })),
  soundscapes: [{ id: newId(), name: "Ambience", elements: [] }],
  pads: emptyPads(),
});

/** A copy with new ids, so the two scenes can be changed independently. Files are shared. */
export function copyScene(src: Scene): Scene {
  const c = structuredClone(src);
  c.id = newId();
  c.name = `${src.name} (copy)`;
  c.routes = undefined;
  for (const b of c.soundscapes) { b.id = newId(); for (const e of b.elements) e.id = newId(); }
  return c;
}

/**
 * Puts a sound at a position (from 1, replacing what is there), else on the first free key, else at
 * the end. Returns the new list and the position the sound got.
 */
export function placeSound(pads: FxPad[], sound: { label: string; asset_id: string }, at?: number): { pads: FxPad[]; pos: number } {
  const next = [...pads].sort((x, y) => x.key - y.key);
  while (next.length < PAD_KEYS) next.push({ key: 0, label: "", asset_id: null });
  const i = at ? at - 1 : next.findIndex((p, k) => k < PAD_KEYS && !p.asset_id);
  const pos = i >= 0 && i < next.length ? i : next.length;
  next[pos] = { key: 0, ...sound };
  return { pads: next.map((p, k) => ({ ...p, key: k + 1 })), pos: pos + 1 };
}

/** Where in a scene a file goes: a music state, an ambience background, or the sound list. */
export type ScenePlace = { state: GameState } | { bed: string } | { pads: true };

/** Adds a file to a scene; one that is at that place already is left as it is. */
export function addToScene(sc: Scene, a: Pick<Asset, "id" | "title" | "kind">, to: ScenePlace) {
  if ("state" in to) {
    let slot = sc.slots.find((x) => x.state === to.state);
    if (!slot) { slot = { state: to.state, pins: [], mode: "shuffle" }; sc.slots.push(slot); }
    if (!slot.pins.includes(a.id)) slot.pins.push(a.id);
  } else if ("bed" in to) {
    const bed = sc.soundscapes.find((b) => b.id === to.bed) ?? sc.soundscapes[0];
    if (bed && !bed.elements.some((e) => e.assets.includes(a.id))) bed.elements.push(newPart(a.title, partType(a), [a.id]));
  } else if (!sc.pads.some((p) => p.asset_id === a.id)) sc.pads = placeSound(sc.pads, { label: a.title, asset_id: a.id }).pads;
}

/** Takes a file out of a scene: music slots, ambience parts (a part left without files goes) and sound keys. */
export function takeFromScene(sc: Scene, id: string) {
  for (const sl of sc.slots) { sl.pins = sl.pins.filter((x) => x !== id); if (sl.opener === id) sl.opener = null; if (sl.aside) sl.aside = sl.aside.filter((x) => x !== id); }
  for (const b of sc.soundscapes) {
    // Parts that never had a file (the outline a new scene starts with) stay.
    b.elements = b.elements.filter((e) => !e.assets.includes(id) || (e.assets = e.assets.filter((x) => x !== id)).length);
  }
  sc.pads = sc.pads.map((p) => (p.asset_id === id ? { ...p, asset_id: null, label: "" } : p));
}
