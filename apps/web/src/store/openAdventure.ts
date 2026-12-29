// "Open in Play": takes a planned adventure over into this browser's scenes. The scenes are brought
// in step with the other devices first, then what is new in the plan is added to them; what the
// game master made of them stays. The screen (ui/prep/) passes in how to ask before other scenes
// are replaced, how to sync, and where to show the progress.

import { buildScenes, mergeBuiltScenes, playlistIds, type Asset, type PlanPlace } from "@moodforge/domain";
import type { Library } from "./library";
import { planMusic } from "./planMusic";
import { nameTracksAfterPlan } from "./planNames";
import { adventures as api, type AdventureView } from "./server";
import { setupStore } from "./setupStore";

export interface Opening {
  /** The adventure as shown; without a plan there is nothing to open. */
  adv: AdventureView;
  /** The adventure whose scenes this browser holds now. */
  current: string | undefined;
  /** Called before the scenes of another adventure are replaced; false keeps them. */
  leave: () => Promise<boolean>;
  /** Brings this browser's scenes in step with the server; resolves also when that is away. */
  syncNow: () => Promise<void>;
  busy: (text: string) => void;
  /** A newer state of the adventure, for the screen. */
  update: (a: AdventureView) => void;
}

/**
 * Puts the adventure's scenes on the live screen. Resolves to the ids of the scenes there
 * afterwards (a place without one is no place to start at), or to null when the GM keeps the
 * scenes of the other adventure. Rejects when the scenes could not be stored.
 */
export async function openAdventure(lib: Library, { adv, current: openNow, leave, syncNow, busy, update }: Opening): Promise<Set<string> | null> {
  const other = openNow !== adv.id;
  let opened = new Set<string>();
  // The scenes there now are sent to the server first, so they come back when they are opened
  // again; the GM is asked only when that cannot be done.
  if (other && !(await leave())) return null;
  // 1. This browser's scenes of this adventure, in step with the other devices. A browser that
  //    has none yet gets them here, with everything that was changed by hand elsewhere.
  busy("Getting the scenes in step with your other devices…");
  if (other) await setupStore.replace({ id: "current", name: adv.name, scenes: [], adventure_id: adv.id });
  await syncNow();
  const here = (await setupStore.get()) ?? { id: "current" as const, name: adv.name, scenes: [], adventure_id: adv.id };

  // The sync may have told the server of scenes that were removed: their places are out of the
  // plan, so it is asked for again. Without an answer nothing new is added, else a scene removed
  // a moment ago would come back.
  let cur = adv, current = true;
  try { cur = await api.get(adv.id); update(cur); } catch { current = false; }

  // 2. Music this browser added by hand that the plan does not know yet is handed to the plan.
  try {
    const plan = cur.plan ?? adv.plan!;
    const shaOf = new Map(Object.values(cur.extras).flatMap((x) => x.assets).map((a) => [a.id, a.sha256]));
    let changed = false;
    for (const sc of here.scenes) {
      const pl = plan.places.find((p) => p.id === sc.id && !p.removed);
      if (!pl) continue;
      for (const slot of sc.slots) {
        const inPlan = new Set(playlistIds(plan, pl, slot.state).map((id) => shaOf.get(id)));
        const held = [...slot.pins, ...(slot.opener ? [slot.opener] : [])].map((id) => lib.get(id)).filter((a): a is Asset => !!a && a.source !== "test_tone");
        const unknown = held.filter((a) => !a.sha256 || !inPlan.has(a.sha256));
        // An order set here before the plan kept orders is handed over once.
        const order = !pl.music?.[slot.state] && slot.mode === "sequence" ? held : undefined;
        if (!unknown.length && !order) continue;
        busy(`Saving music added by hand to the plan · ${sc.name}`);
        if (await planMusic(lib, adv.id, sc.id, slot.state, { adopt: unknown, ...(order ? { order, mode: "sequence" as const } : {}) })) changed = true;
      }
    }
    if (changed) { cur = await api.get(adv.id); update(cur); }
  } catch { /* the scenes keep the music either way; the plan hears of it next time */ }

  // 3. What is new in the plan goes into the scenes. What the game master made of them stays:
  //    only files not put in before are added (new places, new takes, new parts and sounds).
  const fresh = cur.plan ?? adv.plan!;
  const bySha = new Map(lib.all().filter((a) => a.sha256).map((a) => [a.sha256!, a]));
  const local = (serverId: string) => {
    const a = Object.values(cur.extras).flatMap((x) => x.assets).find((x) => x.id === serverId);
    return a?.sha256 ? bySha.get(a.sha256) : undefined;
  };
  // Files still named after their prompt take the name of their plan line (store/planNames.ts).
  try { await nameTracksAfterPlan(lib, fresh, cur.extras, local); } catch { /* the old names stay */ }
  const built = buildScenes(fresh, local);
  await setupStore.update((s) => {
    const ours = s.adventure_id === adv.id;
    const mine = ours ? s.scenes : [];
    const scenes = mergeBuiltScenes(mine, current || !mine.length ? built : built.filter((b) => mine.some((x) => x.id === b.id)));
    opened = new Set(scenes.map((x) => x.id));
    // The name stays what the sync above left here (the server's, or one typed here that is still to be sent).
    if (ours) { s.scenes = scenes; return; }
    for (const k of ["by_hand", "name_unsent", "emptied_by_gm"] as const) delete s[k];
    Object.assign(s, { name: cur.name, scenes, adventure_id: adv.id });
  });
  return opened;
}

/** Where to start: at the place on screen if it is ready, else at the first ready place, else nowhere in particular. */
export function startPlace(places: PlanPlace[], onScreen: PlanPlace | null, opened: Set<string>, isReady: (p: PlanPlace) => boolean): PlanPlace | undefined {
  const there = places.filter((p) => opened.has(p.id));
  return onScreen && there.includes(onScreen) && isReady(onScreen) ? onScreen : there.find(isReady);
}
