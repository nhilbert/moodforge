// Step 2, middle: what is planned for the chosen place (or as fallback for the whole adventure),
// line by line. An open line can be edited, listened to, generated or removed.

import { useEffect, useState } from "preact/hooks";
import {
  activeItems, DEFAULT_MOODS, MUSIC_MOODS, soundCategory, SOUND_CATEGORIES,
  type AdventurePlan, type GameState, type PlanItem, type PlanPlace,
} from "@moodforge/domain";
import type { LineState, Tally } from "../../store/prepare";
import type { AdventureView } from "../../store/server";
import { count } from "../format";
import { LAYER_COLOR, STATE_LABEL } from "../labels";
import { DEFAULTS } from "./Places";

const STATES = Object.entries(STATE_LABEL) as [GameState, string][];
const PILL: Record<LineState, string> = { lib: "From library", gen: "To generate", dem: "On demand", run: "Generating…", rdy: "Ready", fail: "Failed" };

interface PlanColProps {
  plan: AdventurePlan; adv: AdventureView; place: PlanPlace | null; places: PlanPlace[]; sel: string | null; busy: boolean;
  pill: (i: PlanItem) => LineState; isLocal: (i: PlanItem) => boolean;
  scope: Tally | null;
  onSel: (id: string) => void; onPlace: (id: string) => void; onPrepare: () => void; onMood: (m: string) => void;
  onCycle: (i: PlanItem) => void; onPrompt: (i: PlanItem, v: string) => void; onFilter: (i: PlanItem, v: string) => void; onRemove: (i: PlanItem) => void;
  /** The GM listened: the files fit the line's new description. */
  onChecked: (i: PlanItem) => void;
  onGenerate: (i: PlanItem) => void; onTake: (i: PlanItem) => void; onListen: (i: PlanItem) => void;
}

export function PlanColumn(props: PlanColProps) {
  const { plan, place, places, scope } = props;
  const defaults = plan.defaults.filter((d) => !d.removed);
  if (!place)
    return (
      <div class="col plan">
        <div class="phead"><span class="hd5">Whole adventure</span><h2>Fallback music</h2>
          <div class="meta"><span class="mchip why">plays wherever a place has no fight or success music of its own</span></div></div>
        <div class="sect" style={{ "--lc": LAYER_COLOR.music }}>
          <h3>Music</h3>
          {STATES.filter(([s]) => s !== "normal").map(([s, label]) => (
            <div key={s}><div class="grp">{label}</div>{defaults.filter((d) => d.state === s).map((i) => <Row key={i.id} i={i} {...props} />)}</div>
          ))}
        </div>
      </div>
    );

  const items = activeItems(place);
  const music = items.filter((i) => i.layer === "music");
  const fx = items.filter((i) => i.layer === "fx");
  const idx = places.indexOf(place);
  const pages = place.page_from ? `guide p. ${place.page_from}${place.page_to > place.page_from ? `–${place.page_to}` : ""}` : "no page";
  const fallback = (s: GameState) => defaults.find((d) => d.state === s);

  return (
    <div class="col plan">
      <div class="phead">
        <span class="hd5">Place {idx + 1} of {places.length} · {pages}</span>
        <h2>{place.name}</h2>
        <div class="meta">
          <select class="mchip mood" aria-label="Mood" value={place.mood} onChange={(e) => props.onMood((e.target as HTMLSelectElement).value)}>
            {Object.keys(DEFAULT_MOODS).map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          {place.planned_minutes ? <span class="mchip">{place.planned_minutes} min</span> : <span class="mchip why">{place.optional ? "optional, " : ""}no time given</span>}
          <span class={`mchip ${place.fight.planned ? "" : "why"}`}>{place.fight.planned ? "Fight planned" : "No fight planned"}{place.fight.reason ? `: ${place.fight.reason}` : ""}</span>
        </div>
        {place.routes.some((r) => places.some((p) => p.id === r.to)) && (
          <div class="meta routes"><span class="hd5">Ways</span>
            {place.routes.map((r) => { const to = places.find((p) => p.id === r.to); return to ? <button key={r.to} class="mchip lnkchip" onClick={() => props.onPlace(r.to)}>{r.label || to.name} → {to.name}</button> : null; })}
          </div>
        )}
        {place.summary && <p class="psum">{place.summary}</p>}
        {scope && scope.total > 0 && (
          <div class="meta">
            {scope.local === scope.total
              ? <span class="mchip okchip">This place is ready in this browser</span>
              : <button class="mchip act" disabled={props.busy} onClick={props.onPrepare}>
                  {scope.missing ? `Prepare only this place · ${scope.missing} to generate · ~${count(scope.credits)} credits` : scope.running ? "Prepare only this place · generating…" : `Store this place in this browser · ${scope.toStore}`}
                </button>}
          </div>
        )}
      </div>

      <div class="sect" style={{ "--lc": LAYER_COLOR.music }}>
        <h3>Music</h3>
        {STATES.map(([s, label]) => {
          const own = music.filter((i) => i.state === s);
          if (own.length)
            return (
              <div key={s}>
                <div class="grp">{label}{s === "normal" && place.planned_minutes ? <small>{place.planned_minutes} min planned · the list continues with new takes when it runs out</small> : null}</div>
                {own.map((i) => <Row key={i.id} i={i} {...props} />)}
              </div>
            );
          const f = fallback(s);
          return (
            <div key={s}>
              <div class="grp">{label}</div>
              <div class="none">
                Not planned for this place{s === "fight" && place.fight.reason ? ` (${place.fight.reason})` : ""}.
                {s === "normal" ? " Nothing plays until you add music." : f ? <> If you press {label} here, the adventure's fallback plays: <button class="lnk" onClick={() => props.onPlace(DEFAULTS)}>“{f.label}”</button>.</> : ` ${label} keeps the normal music.`}
              </div>
            </div>
          );
        })}
      </div>

      <div class="sect" style={{ "--lc": LAYER_COLOR.ambience }}>
        <h3>Ambience</h3>
        {place.soundscapes.map((sc, j) => {
          const parts = items.filter((i) => i.layer === "ambience" && i.soundscape_id === sc.id);
          if (!parts.length) return null;
          return (
            <div key={sc.id}>
              <div class="grp">{sc.name} <small>{j === 0 ? "background when the scene opens" : "another background, one click away in play"}</small></div>
              {parts.map((i) => <Row key={i.id} i={i} {...props} />)}
            </div>
          );
        })}
        {!items.some((i) => i.layer === "ambience") && <div class="none">No ambience planned.</div>}
      </div>

      <div class="sect" style={{ "--lc": LAYER_COLOR.fx, paddingBottom: "16px" }}>
        <h3>Sounds</h3>
        {fx.map((i) => <Row key={i.id} i={i} {...props} />)}
        {!fx.length && <div class="none">No sounds planned.</div>}
        {fx.filter((i) => i.status !== "on_demand").length > 8 && <div class="note2">The first eight ready sounds get keys 1 to 8; the rest are played by click.</div>}
      </div>
    </div>
  );
}

function Row({ i, sel, pill, isLocal, adv, onSel, onCycle, onPrompt, onFilter, onRemove, onChecked, onGenerate, onTake, onListen, busy }: PlanColProps & { i: PlanItem }) {
  const on = sel === i.id;
  const p = pill(i);
  const x = adv.extras[i.id];
  const [draft, setDraft] = useState(i.prompt);
  useEffect(() => setDraft(i.prompt), [i.prompt]);
  const tags = [
    i.layer === "music" && (i.takes ?? 1) > 1 ? `×${i.takes}` : "",
    i.layer === "music" ? i.mood ?? "" : soundCategory(i.category)?.label.replace(/^Ambience: /, "") ?? "",
    i.layer === "music" && i.vocals && i.vocals !== "none" ? (i.vocals === "wordless" ? "wordless choir" : "lyrics") : "",
    i.element ? (i.element.type === "continuous" ? "continuous" : `now and then${i.element.interval_s ? `, ${i.element.interval_s[0]}–${i.element.interval_s[1]} s` : ""}`) : "",
    i.element && !i.element.default_on ? "starts off" : "",
    i.guess ? "guess, not in text" : "",
    i.source?.quote && !i.source.verified ? "quote not found" : "",
    i.file_check && x?.assets.length ? "described differently now: listen" : "",
    x?.progress && p === "run" ? `${x.progress.done}/${x.progress.total}` : "",
  ].filter(Boolean);
  const title = p === "gen" ? "Click: keep as a suggestion only" : p === "dem" ? "Click: generate before play" : "";
  if (i.manual) {
    // Music added by hand: nothing to describe or generate, only what it holds and a way out of the plan.
    const n = x?.assets.length ?? 0;
    return (
      <div class={`it ${on ? "sel" : ""}`} style={{ "--lc": LAYER_COLOR[i.layer] }} data-row={i.id} onClick={(e) => { if (!(e.target as HTMLElement).closest("button")) onSel(i.id); }}>
        <button class="n" aria-expanded={on} onClick={() => onSel(i.id)}>{i.label} <em>{n} track{n === 1 ? "" : "s"}</em></button>
        <span class={`st ${p}`}>{p === "rdy" && !isLocal(i) ? "In the library" : PILL[p]}</span>
        <span class="p">{x?.assets.map((a) => a.title).join(" · ")}</span>
        {on && (
          <div class="ed">
            <div class="row">{x?.assets.map((a) => a.title).join(" · ")}</div>
            <div class="row">
              {n > 0 && <button onClick={() => onListen(i)}>▶ Listen</button>}
              <button onClick={() => onRemove(i)}>Take out of the plan</button>
              <span>Added on the Scenes page, from the Library or in play. Change the tracks and their order on the Scenes page; the files stay in the library.</span>
            </div>
          </div>
        )}
      </div>
    );
  }
  return (
    <div class={`it ${on ? "sel" : ""}`} style={{ "--lc": LAYER_COLOR[i.layer] }} data-row={i.id} onClick={(e) => { if (!(e.target as HTMLElement).closest("textarea,button,select")) onSel(i.id); }}>
      <button class="n" aria-expanded={on} onClick={() => onSel(i.id)}>{i.label} {tags.map((t) => <em key={t}>{t}</em>)}</button>
      <button class={`st ${p}`} title={title} onClick={() => onCycle(i)}>{p === "rdy" && !isLocal(i) ? "Generated" : PILL[p]}</button>
      <span class="p">{i.prompt}</span>
      {on && (
        <div class="ed">
          <textarea aria-label="Description for generation" value={draft} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
            onBlur={() => { if (draft.trim() && draft.trim() !== i.prompt) onPrompt(i, draft); }} />
          {i.element?.condition && <div class="row">When: {i.element.condition}</div>}
          <div class="row">
            <label title="The library only offers sounds of this kind; changing it drops what was reused">
              {i.layer === "music" ? "Mood " : "Kind of sound "}
              <select value={(i.layer === "music" ? i.mood : i.category) ?? ""} onChange={(e) => onFilter(i, (e.target as HTMLSelectElement).value)}>
                {!(i.layer === "music" ? i.mood : i.category) && <option value="">(guessed from the description)</option>}
                {i.layer === "music"
                  ? MUSIC_MOODS.map((m) => <option key={m} value={m}>{m}</option>)
                  : SOUND_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </label>
          </div>
          <div class="row">
            {x?.assets.length ? (
              <>
                <button onClick={() => onListen(i)}>▶ Listen</button>
                <button disabled={busy || p === "run"} onClick={() => onTake(i)}>Other take</button>
                {i.file_check && <button title="The last plan describes this line differently from what its files were made for" onClick={() => onChecked(i)}>The files fit</button>}
                {!!x.opener_credits && p !== "run" && <button disabled={busy} title="The crescendo the fight starts with is missing: its take failed" onClick={() => onGenerate(i)}>Make the missing opener · ~{count(x.opener_credits)} credits</button>}
              </>
            ) : p !== "run" ? <button disabled={busy} onClick={() => onGenerate(i)}>Generate this now{x?.credits ? ` · ~${count(x.credits)} credits` : ""}</button> : null}
            <button onClick={() => onRemove(i)}>Remove</button>
            <span>
              {i.source?.quote
                ? i.source.verified ? `Source passage on p. ${i.source.page} is marked on the right.` : `The planner quoted “${i.source.quote}”, but this is not in the text word for word.`
                : "No passage in the text. Added as a guess."}
            </span>
          </div>
          {x?.progress?.error && p === "fail" && <div class="row err">{x.progress.error}</div>}
        </div>
      )}
    </div>
  );
}
