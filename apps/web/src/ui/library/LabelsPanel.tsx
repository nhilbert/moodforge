// The panel of a row that says what a file is: its kind, and with it the category, looping, mood or
// voices. A change is saved at once.

import { DEFAULT_MOODS, MUSIC_MOODS, SOUND_CATEGORIES, type AssetKind } from "@moodforge/domain";
import type { Labels } from "../../store/libraryActions";
import { groupOf, type Entry } from "../../store/libraryView";
import { VOCALS } from "../labels";
import { GROUP_LABEL, KIND_LABEL } from "./words";

/** What a file can be filed as, in the words of the upload choice. */
const KIND_CHOICES: [AssetKind, string][] = [
  ["music", "Music"], ["stinger", "Stinger (short music cue)"], ["ambience_bed", "Ambience background (loops)"],
  ["ambience_spot", "Ambience spot (single sounds now and then)"], ["fx", "Sound (for a key)"],
];
/** The sound categories in groups, so the long list can be scanned (by id prefix). */
const CATEGORY_GROUPS: [string, (id: string) => boolean][] = [
  ["Places (ambience)", (id) => id.startsWith("amb-")],
  ["Weather, fire, water", (id) => /^(weather|fire|water|explosion)/.test(id)],
  ["Animals", (id) => id.startsWith("animal-")],
  ["Doors, mechanisms, objects", (id) => /^(door|mech|lock|chain|coins|glass|paper|wood|debris|bell|horn|drum|vehicle|footsteps)/.test(id)],
  ["Combat", (id) => /^(weapon|armor)/.test(id)],
  ["Magic and creatures", (id) => /^(magic|ghost|monster)/.test(id)],
  ["People", (id) => /^(crowd|voice)/.test(id)],
];
const CATEGORY_LIST = (() => {
  const left = new Set(SOUND_CATEGORIES.map((c) => c.id));
  const out = CATEGORY_GROUPS.map(([name, f]) => {
    const cats = SOUND_CATEGORIES.filter((c) => left.has(c.id) && f(c.id));
    cats.forEach((c) => left.delete(c.id));
    return [name, cats] as const;
  });
  return [...out, ["Other", SOUND_CATEGORIES.filter((c) => left.has(c.id))] as const].filter(([, l]) => l.length);
})();

export function LabelsPanel({ e, moved, onLabel, onKind, onGoThere }: {
  e: Entry;
  /** Filed under another kind just now, so the filters would no longer show it. */
  moved: boolean;
  onLabel: (patch: Labels) => void; onKind: (kind: AssetKind) => void; onGoThere: () => void;
}) {
  const a = e.a;
  return (
    <div class="lib-edit">
      <label class="lib-kind"><span class="hd5">What is it?</span>
        <select value={a.kind} onChange={(x) => onKind((x.target as HTMLSelectElement).value as AssetKind)}>
          {KIND_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </label>
      {groupOf(a.kind) !== "music" && (
        <label class="lib-kind"><span class="hd5">Category</span>
          <select value={a.category ?? ""} onChange={(x) => { const c = (x.target as HTMLSelectElement).value; if (c) onLabel({ category: c }); }}>
            {!a.category && <option value="">none yet</option>}
            {CATEGORY_LIST.map(([name, cats]) => (
              <optgroup key={name} label={name}>{cats.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>
            ))}
          </select>
        </label>
      )}
      {a.kind === "ambience_bed" && (
        <label class="chk"><input type="checkbox" checked={!!a.loop} onChange={(x) => onLabel({ loop: (x.target as HTMLInputElement).checked })} />
          {" "}Loops seamlessly <span class="muted small">(only looping files are offered as a background)</span></label>
      )}
      {moved && <p class="hint" role="status">Now filed as {KIND_LABEL[a.kind]}: from now on it shows under {GROUP_LABEL[groupOf(a.kind)]}. <button class="lnk" onClick={onGoThere}>Go there</button></p>}
      {groupOf(a.kind) === "music" && (<>
      <span class="hd5">Mood</span>
      <div class="moods">
        {MUSIC_MOODS.map((m) => {
          const on = a.moods?.includes(m) ?? false;
          return <button key={m} class={on ? "on" : ""} style={{ "--mc": DEFAULT_MOODS[m] }} aria-pressed={on}
            onClick={() => onLabel({ moods: on ? (a.moods ?? []).filter((x) => x !== m) : [...(a.moods ?? []), m] })}>{m}</button>;
        })}
      </div>
      <span class="hd5">Voices in this track</span>
      <div class="mode seg3">
        {VOCALS.map(([v, l]) => <button key={v} class={(a.vocals ?? "none") === v ? "on" : ""} aria-pressed={(a.vocals ?? "none") === v} onClick={() => onLabel({ vocals: v })}>{l}</button>)}
      </div>
      </>)}
      <p class="muted small">Labels tell the library what is in the file and where it is offered. They don't change the sound.</p>
    </div>
  );
}
