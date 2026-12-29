// Step 2, left: the places of the plan with how much of each is in this browser, the places taken
// out, and the parts of the text that became no place.

import { DEFAULT_MOODS, type AdventurePlan, type PlanPlace, type PlanSection } from "@moodforge/domain";

/** Chosen instead of a place: the music for the whole adventure. */
export const DEFAULTS = "defaults";

export function Places({ plan, places, placeId, sectionId, progress, onPlace, onSection, onBack }: {
  plan: AdventurePlan; places: PlanPlace[]; placeId: string; sectionId?: string;
  progress: (p: PlanPlace | null) => [number, number]; onPlace: (id: string) => void; onSection: (s: PlanSection) => void;
  /** Puts a place back that the GM took out by removing its scene. */
  onBack: (p: PlanPlace) => void;
}) {
  const out = plan.places.filter((p) => p.removed_by_gm);
  const other = plan.sections.filter((s) => s.kind !== "place");
  return (
    <div class="col places">
      {places.map((p) => {
        const [h, n] = progress(p);
        return (
          <button key={p.id} class={`place ${p.id === placeId ? "on" : ""}`} style={{ "--mood": DEFAULT_MOODS[p.mood] }} onClick={() => onPlace(p.id)}>
            <b>{p.name}</b>
            <span>{p.planned_minutes ? `${p.planned_minutes} min` : p.optional ? "optional" : "no time given"} · {p.mood}{p.fight.planned ? " · fight" : ""}</span>
            <div class="pbar"><i style={{ width: `${n ? (100 * h) / n : 0}%` }} /></div>
            <span>{h}/{n} in this browser</span>
          </button>
        );
      })}
      <button class={`place dflt ${placeId === DEFAULTS ? "on" : ""}`} onClick={() => onPlace(DEFAULTS)}>
        <b>Whole adventure</b><span>fallback fight and success music</span>
      </button>
      {out.length > 0 && (
        <div class="skipd">
          <b>Taken out: scene removed</b>
          {out.map((p) => <div key={p.id}>{p.name} <button class="lnk" aria-label={`Put ${p.name} back into the plan`} onClick={() => onBack(p)}>Put back</button></div>)}
        </div>
      )}
      {other.length > 0 && (
        <div class="skipd">
          <b>Not turned into places</b>
          {other.map((s, i) => <>{i > 0 && " · "}<button key={s.id} class={`lnk ${s.id === sectionId ? "on" : ""}`} onClick={() => onSection(s)}>{s.title}</button></>)}
        </div>
      )}
    </div>
  );
}
