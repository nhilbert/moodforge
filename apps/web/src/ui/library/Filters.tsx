// The filters beside the library's list: search, kind, mood, state, where a file is and whether
// scenes use it. On a narrow screen they fold away behind a button. What they do is in
// store/libraryView.ts.

import { useState } from "preact/hooks";
import { GAME_STATES, MUSIC_MOODS } from "@moodforge/domain";
import { activeFilters, GROUPS, isMusicGroup, NO_FILTERS, type Entry, type Filters, type Group } from "../../store/libraryView";
import { GROUP_LABEL } from "./words";

export function FilterPanel({ filters, entries, srv, onChange }: {
  filters: Filters;
  /** The whole library, for the number beside each kind. */
  entries: Entry[];
  /** Whether the server library can be reached: only it knows deleted files. */
  srv: boolean;
  onChange: (patch: Partial<Filters>) => void;
}) {
  const { q, group, mood, state, where, use } = filters;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const active = activeFilters(filters);
  return (
    <aside class={`lib-side ${filtersOpen ? "open" : ""}`} aria-label="Filters">
      <button class="ftoggle btn" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
        Filters{active ? ` · ${active} on` : ""} {filtersOpen ? "▴" : "▾"}
      </button>
      <div class="fbody">
        <input type="search" placeholder="Search names, prompts, tags" aria-label="Search the library" value={q} onInput={(e) => onChange({ q: (e.target as HTMLInputElement).value })} />
        <div class="fgroup" role="group" aria-label="Kind">
          <span class="hd5">Kind</span>
          {(["music", "ambience", "fx", "all"] as Group[]).map((g) => (
            <button key={g} class={`kind ${group === g ? "on" : ""}`} aria-pressed={group === g} onClick={() => onChange({ group: g })}>
              <span>{GROUP_LABEL[g]}</span><small>{g === "all" ? entries.length : entries.filter((e) => GROUPS[g].includes(e.a.kind)).length}</small>
            </button>
          ))}
        </div>
        {isMusicGroup(group) && (
          <>
            <label><span class="hd5">Mood</span>
              <select value={mood} onChange={(e) => onChange({ mood: (e.target as HTMLSelectElement).value })}>
                <option value="">any</option>
                <option value="none">no mood yet</option>
                {MUSIC_MOODS.map((m) => <option key={m}>{m}</option>)}
              </select>
            </label>
            <label><span class="hd5">Made for</span>
              <select value={state} onChange={(e) => onChange({ state: (e.target as HTMLSelectElement).value })}>
                <option value="">any state</option>
                {GAME_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
          </>
        )}
        <label><span class="hd5">Where</span>
          <select value={where} onChange={(e) => onChange({ where: (e.target as HTMLSelectElement).value as typeof where })}>
            <option value="">anywhere</option>
            <option value="browser">in this browser</option>
            <option value="server">only in the server library</option>
            {srv && <option value="deleted">deleted (can be restored)</option>}
          </select>
        </label>
        <label><span class="hd5">In scenes</span>
          <select value={use} onChange={(e) => onChange({ use: (e.target as HTMLSelectElement).value as typeof use })}>
            <option value="">used or not</option>
            <option value="used">used in a scene</option>
            <option value="unused">in no scene</option>
          </select>
        </label>
        {active > 0 && <button class="lnk start" onClick={() => onChange(NO_FILTERS)}>Clear filters</button>}
      </div>
    </aside>
  );
}
