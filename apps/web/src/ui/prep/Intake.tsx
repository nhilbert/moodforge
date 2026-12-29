// Step 1: give the adventure (a file or pasted text) and its setting, let it be planned, and see
// what the planner found.

import { useEffect, useState } from "preact/hooks";
import { DEFAULT_SETTING, type AdventureSetting } from "@moodforge/domain";
import { settings as serverSettings, type AdventureSummary, type AdventureView, type Health, type Usage } from "../../store/server";
import { plannerLeft } from "../budget";
import { DraftInput, DraftTextarea } from "../Draft";
import { count } from "../format";
import { changesText } from "./changesText";

export function Intake({ srv, adv, list, onPick, onNew, onCreate, onSetting, onPlan, onStop, onUndo, onShowPlan }: {
  srv: Health; adv: AdventureView | null; list: AdventureSummary[];
  onPick: (id: string) => void; onNew: () => void;
  onCreate: (body: Blob | string, name: string, setting: AdventureView["setting"]) => void;
  onSetting: (p: { name?: string; setting?: Partial<AdventureView["setting"]> }) => void;
  onPlan: () => void; onStop: () => void; onUndo: () => void; onShowPlan: () => void;
}) {
  const [paste, setPaste] = useState("");
  // Before an adventure exists the setting is kept here and sent with the upload. It starts
  // from the defaults on the settings page; fields the GM already changed stay.
  const [draft, setDraft] = useState<AdventureView["setting"]>({ ...DEFAULT_SETTING });
  useEffect(() => {
    void serverSettings.get().then((c) => setDraft((d) => ({ ...c.defaults, ...changedFields(d) }))).catch(() => undefined);
  }, []);
  const [drag, setDrag] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => { void serverSettings.usage().then(setUsage, () => undefined); }, [adv?.id, adv?.planning.status]);
  const plan = adv?.plan;
  const places = plan?.places.filter((p) => !p.removed) ?? [];
  const minutes = places.reduce((s, p) => s + p.planned_minutes, 0);
  const fights = places.filter((p) => p.fight.planned);
  const other = plan?.sections.filter((s) => s.kind !== "place") ?? [];
  const routes = places.reduce((s, p) => s + p.routes.length, 0);
  const pl = adv?.planning;
  const elapsed = pl?.started_at ? Math.round((Date.now() - Date.parse(pl.started_at)) / 1000) : 0;
  const s = adv?.setting ?? draft;
  const setS = (p: Partial<AdventureView["setting"]>) => (adv ? onSetting({ setting: p }) : setDraft({ ...draft, ...p }));
  const file = (f: File | undefined) => { if (f) onCreate(f, f.name, draft); };

  return (
    <div class="intake" data-tour="prep">
      <div class="icard">
        <div class="hrow2">
          <span class="hd5">The adventure</span>
          {list.length > 0 && (
            <select aria-label="Open an adventure" value={adv?.id ?? ""} onChange={(e) => { const v = (e.target as HTMLSelectElement).value; v ? onPick(v) : onNew(); }}>
              {!adv && <option value="">New adventure</option>}
              {list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              {adv && <option value="">+ New adventure</option>}
            </select>
          )}
        </div>
        <h3>{adv ? adv.name : "What are you running?"}</h3>
        {!adv ? (
          <>
            <label class={`drop ${drag ? "over" : ""}`}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); file(e.dataTransfer?.files[0]); }}>
              <b>Drop the adventure here, or click to choose</b>
              <span>PDF, Markdown or plain text. The text stays on your server and goes to the planner only when you press “Read and plan”.</span>
              <input type="file" accept=".pdf,.txt,.md,.markdown,application/pdf,text/plain,text/markdown" onChange={(e) => file((e.target as HTMLInputElement).files?.[0])} />
            </label>
            <textarea rows={4} placeholder="…or paste the text" value={paste} onInput={(e) => setPaste((e.target as HTMLTextAreaElement).value)} />
            <div class="inl">
              <button class="btn" disabled={paste.trim().length < 200} onClick={() => onCreate(paste, "pasted.txt", draft)}>Use pasted text</button>
              {paste.trim() && paste.trim().length < 200 && <span class="muted">At least 200 characters.</span>}
            </div>
          </>
        ) : (
          <>
            <div class="srcline">
              <b>{adv.source.filename}</b>
              <span class="muted">{adv.source.pages.length} {adv.source.pages.length === 1 ? "page" : "pages"} · {count(adv.source.chars)} characters{plan?.language ? ` · ${plan.language}` : ""}</span>
              <span class="sp" />
              <button class="lnk" onClick={onNew}>Use another text</button>
            </div>
            {plan ? (
              <dl class="kv">
                <dt>Found</dt><dd>{places.length} places{routes ? " with routes between them" : ""}{other.length ? `, ${other.length} sections without a place` : ""}</dd>
                {plan.structure && <><dt>Structure</dt><dd>{plan.structure}</dd></>}
                <dt>Time</dt><dd>{minutes ? `${minutes} minutes from the guide's own numbers` : "no times in the text"}</dd>
                <dt>Fights</dt><dd>{fights.length ? `${fights.length} ${fights.length === 1 ? "place" : "places"} (${fights.map((p) => p.name).join(", ")})` : "none planned"}</dd>
                {plan.warnings.length > 0 && <><dt>Check</dt><dd>{plan.warnings.join("; ")}</dd></>}
                <dt>Planner</dt><dd>{plan.planner.model}{plan.planner.usage?.usd != null && plan.planner.usage.input_tokens ? ` · ${count(plan.planner.usage.input_tokens)} in, ${count(plan.planner.usage.output_tokens)} out · about $${plan.planner.usage.usd.toFixed(2)}` : ""}</dd>
                {adv.other_plan && (
                  <><dt>{adv.other_plan.newer ? "Newer plan" : "Planned again"}</dt>
                    <dd>{adv.other_plan.newer ? "Compared to this one: " : ""}{changesText(adv.other_plan.changes)}. {pl?.status !== "running" && <button class="lnk" onClick={onUndo}>{adv.other_plan.newer ? "Use the newer plan again" : "Undo: back to the previous plan"}</button>}</dd></>
                )}
              </dl>
            ) : <p class="muted">Not planned yet.</p>}
          </>
        )}
        <div class="plan-act">
          {!srv.planner ? (
            <div class="muted">The planner is off: set <code>ANTHROPIC_API_KEY</code> in the server's <code>.env</code> and restart it. Scenes can still be built by hand in the Scenes tab.</div>
          ) : pl?.status === "running" ? (
            <div class="reading">
              <div class="row"><span>{pl.places ? `Writing the plan · ${pl.places} ${pl.places === 1 ? "place" : "places"} so far` : `Reading ${adv!.source.pages.length} pages and thinking`} · {elapsed} s</span>
                <button class="btn" onClick={onStop} title="What the planner read and wrote until now is charged">Stop</button></div>
              <div class="pbar"><i class="indet" /></div>
            </div>
          ) : (
            <div class="inl">
              {plan
                ? <><button class="btn pri" onClick={onShowPlan}>Show plan ▸</button><button class="btn" onClick={onPlan}>Plan again</button></>
                : <button class="btn pri" disabled={!adv} onClick={onPlan}>Read and plan</button>}
              <span class="muted">
                {adv ? `One request to ${srv.planner.model}, about ${count(Math.round(adv.source.chars / 3.2 / 1000))}k tokens of text.${costText(adv.plan_cost)}${plannerLeft(usage)}` : "Give the adventure first."}
                {plan && " Planning again keeps your edits."}
              </span>
            </div>
          )}
          {pl?.status === "failed" && <div class="err" role="alert">Planning failed: {pl.error}</div>}
        </div>
      </div>

      <div class="icard">
        <span class="hd5">The setting</span>
        <dl class="kv">
          <dt><label for="world">Campaign or world</label></dt>
          <dd><DraftInput id="world" type="text" placeholder="e.g. Eriador" value={s.name} onCommit={(v) => setS({ name: v })} /></dd>
          <dt><label for="sound">How it should sound</label></dt>
          <dd><DraftTextarea id="sound" rows={4} placeholder="e.g. northern, sparse, old. Acoustic instruments only. Music stays in the background under speech."
            value={s.sound} onCommit={(v) => setS({ sound: v })} /></dd>
          <dt><label for="vocals">Vocals</label></dt>
          <dd>
            <select id="vocals" value={s.vocals_default} onChange={(e) => setS({ vocals_default: (e.target as HTMLSelectElement).value as "none" })}>
              <option value="none">Instrumental</option>
              <option value="wordless">Wordless choir allowed</option>
              <option value="lyrics">Sung lyrics allowed</option>
            </select>
          </dd>
          <dt>Library</dt>
          <dd><label class="chk"><input type="checkbox" checked={s.reuse_library} onChange={(e) => setS({ reuse_library: (e.target as HTMLInputElement).checked })} /> Reuse matching sounds from the library first</label></dd>
          <dt>Ambience</dt>
          <dd><label class="chk"><input type="checkbox" checked={s.literal_only} onChange={(e) => setS({ literal_only: (e.target as HTMLInputElement).checked })} /> Only what the text describes (no guesses)</label></dd>
        </dl>
        <p class="muted">{adv ? "Applies to this adventure. Defaults for new adventures are in Settings." : "Starts from the defaults in Settings."}</p>
        {!srv.generator && <p class="muted">Sound generation is off on the server (no <code>ELEVENLABS_API_KEY</code>): only sounds already in the library can be used.</p>}
      </div>
    </div>
  );
}

const dollars = (n: number) => (n < 0.01 ? "less than $0.01" : `$${n.toFixed(2)}`);
/** What the next planning will cost, before it starts: a range, since how much the model writes shows only afterwards. */
const costText = (c: AdventureView["plan_cost"]) =>
  !c ? "" : ` Probably ${dollars(c.low)}${dollars(c.low) === dollars(c.high) ? "" : ` to ${dollars(c.high)}`}, at most ${dollars(c.max)} per answer.`;

/** Fields of a draft setting the GM already changed from the built-in default. */
const changedFields = (d: AdventureSetting) =>
  Object.fromEntries(Object.entries(d).filter(([k, v]) => DEFAULT_SETTING[k as keyof AdventureSetting] !== v));
