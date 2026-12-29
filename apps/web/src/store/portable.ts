// The scenes in the form devices exchange: files named by content hash. What has no hash yet (an own
// file that is not on the server) keeps this browser's id. It takes part in the merge like any other
// file, so it is never lost here; only on the way to the server it is left out.

import type { Scene } from "@moodforge/domain";

export const isHash = (ref: string) => /^[0-9a-f]{64}$/.test(ref);

/** The same text for the same content, whatever order the fields were written in. */
export const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as object).filter(([, y]) => y !== undefined).sort(([a], [b]) => a.localeCompare(b))) : x);

/** Sounds that have keys: positions 1 to 8. */
const KEYS = 8;

/**
 * What goes to the server: `scenes` without the files only this browser has. Lists simply lack them.
 * Where there is room for one file (a key, the fight opener) the server keeps what it has (`there`)
 * until the new file can take its place: leaving it empty would silence it on the other devices.
 */
export function sendable(scenes: Scene[], there: Scene[] | null): Scene[] {
  return scenes.map((sc) => {
    const was = there?.find((x) => x.id === sc.id);
    const onKeys = new Set(sc.pads.map((p) => p.asset_id).filter((x) => x && isHash(x)));
    const pads = sc.pads.filter((p) => !p.asset_id || isHash(p.asset_id) || p.key <= KEYS).map((p) => {
      if (!p.asset_id || isHash(p.asset_id)) return p;
      const old = was?.pads.find((x) => x.key === p.key);
      return old && !(old.asset_id && onKeys.has(old.asset_id)) ? old : { key: p.key, label: "", asset_id: null };
    });
    return {
      ...sc,
      slots: sc.slots.map((s) => {
        const { aside, ...rest } = s;
        // No empty list: a merge writes none, and two devices would correct each other for ever.
        const kept = aside?.filter(isHash) ?? [];
        return {
          ...rest, pins: s.pins.filter(isHash),
          ...(s.opener && !isHash(s.opener) ? { opener: was?.slots.find((x) => x.state === s.state)?.opener ?? null } : {}),
          ...(kept.length ? { aside: kept } : {}),
        };
      }),
      soundscapes: sc.soundscapes.map((b) => ({ ...b, elements: b.elements.map((e) => ({ ...e, assets: e.assets.filter(isHash) })) })),
      pads: pads.length === sc.pads.length ? pads : [...pads].sort((a, b) => a.key - b.key).map((p, i) => ({ ...p, key: i + 1 })),
      ...(sc.plan_seen ? { plan_seen: sc.plan_seen.filter(isHash) } : {}),
    };
  });
}
