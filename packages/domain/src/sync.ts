// Scenes in step across devices. Every device edits its own copy; the server keeps one document.
// Merging is three-way against the copy both sides last agreed on (the base): what only one side
// changed is taken from that side; where both changed the same thing, added items are kept from
// both and this device's value wins for single values. With no base (two devices meet for the
// first time) nothing is deleted: both sides' additions stay.
//
// The functions work on any consistent asset ids: content hashes between devices, local ids when
// the plan's files are put into a browser's scenes.

import { GAME_STATES, type AmbienceElement, type FxPad, type MusicSlot, type Scene, type Soundscape } from "./types";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** The same text for the same content, whatever order the fields were written in (merges write fields in their own order). */
const canon = (v: unknown): string => JSON.stringify(v ?? null, (_k, x: unknown) =>
  x && typeof x === "object" && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : x);
const eq = (a: unknown, b: unknown) => canon(a) === canon(b);
/** A single value: this side's if it changed it, else the other's. */
const pick = <T>(base: T | undefined, mine: T, theirs: T): T => (eq(mine, base) ? theirs : mine);

/** A list of ids, three-way: the other side's list without what this side removed, plus what this side added. */
export function mergeIds(base: string[] | undefined, mine: string[], theirs: string[]): string[] {
  const b = base ?? [];
  if (eq(mine, b)) return [...theirs];
  if (eq(theirs, b)) return [...mine];
  const B = new Set(b), M = new Set(mine), T = new Set(theirs);
  const out = theirs.filter((x) => !(B.has(x) && !M.has(x)));
  for (const x of mine) if (!B.has(x) && !T.has(x)) out.push(x);
  return out;
}

/**
 * Things with ids, three-way. Something one side deleted is gone only if the other side left it
 * as it was (`same`); something new or changed stays. The order follows the side that changed it.
 */
function mergeKeyed<T extends { id: string }>(base: T[] | undefined, mine: T[], theirs: T[], merge: (b: T | undefined, m: T, t: T) => T, same: (a: T, b: T) => boolean = eq): T[] {
  const B = new Map((base ?? []).map((x) => [x.id, x])), M = new Map(mine.map((x) => [x.id, x])), T = new Set(theirs.map((x) => x.id));
  const out: T[] = [];
  for (const t of theirs) {
    const m = M.get(t.id), b = B.get(t.id);
    if (m) out.push(merge(b, m, t));
    else if (!(b && same(t, b))) out.push(t);
  }
  for (const m of mine) {
    if (T.has(m.id)) continue;
    const b = B.get(m.id);
    if (!(b && same(m, b))) out.push(m);
  }
  const ids = (l: T[]) => l.map((x) => x.id);
  const order = eq(ids(theirs), ids(base ?? [])) ? ids(mine) : ids(theirs);
  const at = (id: string) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  return out.map((x, k) => ({ x, k })).sort((a, b) => at(a.x.id) - at(b.x.id) || a.k - b.k).map((e) => e.x);
}

function mergeElement(b: AmbienceElement | undefined, m: AmbienceElement, t: AmbienceElement): AmbienceElement {
  const out: Record<string, unknown> = { id: m.id };
  const mr = m as unknown as Record<string, unknown>, tr = t as unknown as Record<string, unknown>, br = b as unknown as Record<string, unknown> | undefined;
  for (const k of new Set([...Object.keys(t), ...Object.keys(m)])) {
    if (k === "id" || k === "assets") continue;
    const v = pick(br?.[k], mr[k], tr[k]);
    if (v !== undefined) out[k] = v;
  }
  out.assets = mergeIds(b?.assets, m.assets, t.assets);
  return out as unknown as AmbienceElement;
}

const mergeScape = (b: Soundscape | undefined, m: Soundscape, t: Soundscape): Soundscape =>
  ({ id: m.id, name: pick(b?.name, m.name, t.name), elements: mergeKeyed(b?.elements, m.elements, t.elements, mergeElement) });

function mergeSlot(b: MusicSlot | undefined, m: MusicSlot, t: MusicSlot): MusicSlot {
  const aside = mergeIds(b?.aside ?? [], m.aside ?? [], t.aside ?? []);
  return {
    state: m.state, pins: mergeIds(b?.pins, m.pins, t.pins), mode: pick(b?.mode, m.mode, t.mode), opener: pick(b?.opener ?? null, m.opener ?? null, t.opener ?? null),
    ...(aside.length ? { aside } : {}),
  };
}

/** Sounds that have keys: positions 1 to 8. */
const KEYS = 8;
const padSig = (p?: FxPad) => (p?.asset_id ? `${p.asset_id}|${p.label}|${p.icon ?? ""}` : "");
const sorted = (pads: FxPad[] | undefined) => [...(pads ?? [])].sort((a, b) => a.key - b.key);
/** The list as it reads: one entry per position, without the empty places at the end. */
const padSigs = (pads: FxPad[] | undefined) => { const s = sorted(pads).map(padSig); while (s.length && !s[s.length - 1]) s.pop(); return s; };

/**
 * The sound list, three-way. Keys are places: a key only one side changed takes that side's sound;
 * if both put different sounds on one key, this side's stays on the key and the other's moves to
 * the end of the list, so no sound is lost. The sounds after the keys merge as a list. A sound both
 * sides have takes its name and icon from the side that changed them, wherever it ended up.
 */
export function mergePads(base: FxPad[] | undefined, mine: FxPad[], theirs: FxPad[]): FxPad[] {
  if (eq(padSigs(mine), padSigs(base))) return sorted(theirs);
  if (eq(padSigs(theirs), padSigs(base))) return sorted(mine);
  const B = sorted(base), M = sorted(mine), T = sorted(theirs);
  const out: FxPad[] = [], moved: FxPad[] = [];
  for (let k = 0; k < KEYS; k++) {
    const b = B[k], m = M[k], t = T[k];
    let take: FxPad | undefined;
    if (padSig(m) === padSig(b)) take = t;
    else if (padSig(t) === padSig(b)) take = m;
    else {
      take = m?.asset_id ? m : t;
      if (m?.asset_id && t?.asset_id && t.asset_id !== m.asset_id) moved.push(t);
    }
    out.push(take?.asset_id ? take : { key: k + 1, label: "", asset_id: null });
  }
  const tail = (l: FxPad[]) => l.slice(KEYS).filter((p) => p.asset_id);
  const byAsset = new Map([...tail(T), ...moved, ...tail(M)].map((p) => [p.asset_id!, p]));
  const entries = (l: FxPad[]) => { const e = new Map<string, FxPad>(); for (const p of l) if (p.asset_id && !e.has(p.asset_id)) e.set(p.asset_id, p); return e; };
  const inB = entries(B), inM = entries(M), inT = entries(T);
  /** Before, this side's entry won as a whole: a sound renamed on the other device kept its old name. */
  const named = (p: FxPad): FxPad => {
    const b = inB.get(p.asset_id!), m = inM.get(p.asset_id!), t = inT.get(p.asset_id!);
    if (!m || !t) return p;
    const { icon: _icon, ...rest } = p;
    const icon = pick(b?.icon, m.icon, t.icon);
    return { ...rest, label: pick(b?.label, m.label, t.label), ...(icon ? { icon } : {}) };
  };
  const ids = (l: FxPad[]) => tail(l).map((p) => p.asset_id!);
  for (const id of [...mergeIds(ids(B), ids(M), ids(T)), ...moved.map((p) => p.asset_id!)]) { const p = byAsset.get(id); if (p) out.push(p); }
  // One place per sound: the first stays, a later copy among the keys leaves an empty key.
  const seen = new Set<string>();
  const unique = out.map((p) => { if (!p.asset_id) return p; if (seen.has(p.asset_id)) return { key: p.key, label: "", asset_id: null }; seen.add(p.asset_id); return p; });
  const kept = unique.filter((p, i) => i < KEYS || p.asset_id);
  return kept.map((p, i) => ({ ...(p.asset_id ? named(p) : p), key: i + 1 }));
}

function mergeScene(b: Scene | undefined, m: Scene, t: Scene): Scene {
  const slot = (s: Scene | undefined, st: MusicSlot["state"]) => s?.slots.find((x) => x.state === st);
  const slots: MusicSlot[] = [];
  for (const st of GAME_STATES) {
    const ms = slot(m, st), ts = slot(t, st);
    if (ms && ts) slots.push(mergeSlot(slot(b, st), ms, ts));
    else if (ms ?? ts) slots.push((ms ?? ts)!);
  }
  const routes = m.routes || t.routes ? mergeIds(b?.routes, m.routes ?? [], t.routes ?? []) : undefined;
  const seen = m.plan_seen || t.plan_seen ? [...new Set([...(t.plan_seen ?? []), ...(m.plan_seen ?? [])])] : undefined;
  return {
    id: m.id,
    name: pick(b?.name, m.name, t.name), summary: pick(b?.summary, m.summary, t.summary), default_mood: pick(b?.default_mood, m.default_mood, t.default_mood),
    slots, soundscapes: mergeKeyed(b?.soundscapes, m.soundscapes, t.soundscapes, mergeScape), pads: mergePads(b?.pads, m.pads, t.pads),
    ...(routes ? { routes } : {}), ...(seen ? { plan_seen: seen } : {}),
  };
}

/** This device's scenes and the other side's, merged against what both last agreed on (null: never). */
export function mergeScenes(base: Scene[] | null, mine: Scene[], theirs: Scene[]): Scene[] {
  // `plan_seen` is bookkeeping, not an edit: a scene deleted here must not come back because the
  // other device opened its live screen from the plan meanwhile and only that list grew.
  const made = (s: Scene) => ({ ...s, plan_seen: undefined });
  return mergeKeyed(base ?? undefined, mine, theirs, mergeScene, (a, b) => eq(made(a), made(b)));
}

/** Every file a scene refers to. */
export function sceneAssets(sc: Scene): string[] {
  return [...new Set([
    ...sc.slots.flatMap((s) => [...s.pins, ...(s.opener ? [s.opener] : [])]),
    ...sc.soundscapes.flatMap((b) => b.elements.flatMap((e) => e.assets)),
    ...sc.pads.flatMap((p) => (p.asset_id ? [p.asset_id] : [])),
  ])];
}

/** The same scenes with every file reference passed through `ref`; references it drops (null) are taken out. */
export function mapSceneAssets(scenes: Scene[], ref: (id: string) => string | null): Scene[] {
  const list = (ids: string[]) => ids.map(ref).filter((x): x is string => !!x);
  return scenes.map((sc) => ({
    ...sc,
    slots: sc.slots.map((s) => ({ ...s, pins: list(s.pins), opener: s.opener ? ref(s.opener) : s.opener ?? null, ...(s.aside?.length ? { aside: list(s.aside) } : {}) })),
    soundscapes: sc.soundscapes.map((b) => ({
      ...b,
      // A part that had files and lost them all has nothing to play: it goes.
      elements: b.elements.map((e) => ({ ...e, assets: list(e.assets) })).filter((e, i) => e.assets.length || !b.elements[i].assets.length),
    })),
    pads: sc.pads.map((p) => { const a = p.asset_id ? ref(p.asset_id) : null; return a ? { ...p, asset_id: a } : { key: p.key, label: p.asset_id ? "" : p.label, asset_id: null }; }),
    ...(sc.plan_seen ? { plan_seen: list(sc.plan_seen) } : {}),
  }));
}

/**
 * Puts what is new in the adventure plan into the scenes a browser already has, without touching
 * what the GM made of them. `built` are the scenes as the plan gives them now. A place without a
 * scene gets one (places the GM took out are not in `built`: PlanPlace.removed_by_gm). In a scene that exists, only files not seen before are added: to their playlist,
 * to their part (or as a new part), or as a new sound; everything else stays as it is.
 */
export function mergeBuiltScenes(existing: Scene[], built: Scene[]): Scene[] {
  const out: Scene[] = clone(existing);
  for (const b of built) {
    const refs = sceneAssets(b);
    const e = out.find((x) => x.id === b.id);
    if (!e) { out.push({ ...clone(b), plan_seen: refs }); continue; }
    const seen = new Set([...(e.plan_seen ?? []), ...sceneAssets(e)]);
    const fresh = (id: string) => !seen.has(id);
    for (const bs of b.slots) {
      let es = e.slots.find((s) => s.state === bs.state);
      if (!es) { es = { state: bs.state, pins: [], mode: bs.mode, opener: null }; e.slots.push(es); }
      es.pins.push(...bs.pins.filter(fresh));
      if (bs.opener && fresh(bs.opener) && !es.opener) es.opener = bs.opener;
    }
    for (const bb of b.soundscapes) {
      const parts = bb.elements.map((el) => ({ ...el, assets: el.assets.filter(fresh) })).filter((el) => el.assets.length);
      if (!parts.length) continue;
      let eb = e.soundscapes.find((s) => s.id === bb.id);
      if (!eb) { eb = { id: bb.id, name: bb.name, elements: [] }; e.soundscapes.push(eb); }
      for (const el of parts) {
        const have = eb.elements.find((x) => x.id === el.id);
        if (have) have.assets.push(...el.assets); else eb.elements.push(el);
      }
    }
    const pads = sorted(e.pads);
    for (const p of b.pads) {
      if (!p.asset_id || !fresh(p.asset_id)) continue;
      const free = pads.findIndex((x, i) => i < KEYS && !x.asset_id);
      if (free >= 0) pads[free] = { ...p }; else pads.push({ ...p });
    }
    e.pads = pads.map((p, i) => ({ ...p, key: i + 1 }));
    e.plan_seen = [...new Set([...(e.plan_seen ?? []), ...refs])];
  }
  return out;
}
