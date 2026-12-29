// The Adventure tab: 1 give the adventure and the setting (Intake), 2 review the plan place by
// place next to the source text (Places, PlanColumn, SourceColumn), 3 generate what is missing,
// store it in this browser and open the live screen (store/prepare.ts, store/openAdventure.ts).
// This file wires them together: what is chosen, and what each button does.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { activeItems, DEFAULT_MOODS, titleFromText, type PlanItem, type PlanPlace, type PlanSection } from "@moodforge/domain";
import type { Setup } from "../../store/db";
import type { Library } from "../../store/library";
import { openAdventure, startPlace } from "../../store/openAdventure";
import { followAndStore, orderMissing, readiness, storedHere } from "../../store/prepare";
import { adventures as api, assetUrl, type AdventureView } from "../../store/server";
import { costLines } from "../budget";
import { ask } from "../Confirm";
import { count } from "../format";
import { Problem } from "../Problem";
import type { Leave, NavSlot } from "../types";
import { removed } from "../undo";
import { usePreview } from "../usePreview";
import { changesText } from "./changesText";
import { Intake } from "./Intake";
import { Places } from "./Places";
import { PlanColumn } from "./PlanColumn";
import { SourceColumn } from "./SourceColumn";
import { Steps } from "./Steps";
import { plannedList, useAdventure } from "./useAdventure";
import { useMessages } from "./useMessages";

interface Props {
  lib: Library;
  setup: Setup;
  /** Opens the live screen, optionally at a scene (a place id). */
  onLive: (sceneId?: string) => void;
  onManual: () => void;
  nav: NavSlot;
  /** Brings this browser's scenes in step with the other devices now (resolves also when the server is away). */
  syncNow: () => Promise<void>;
  /** Sends the scenes on the live screen to the server before others replace them; false when the GM keeps them. */
  leave: Leave;
}

export function PrepScreen({ lib, setup, onLive, onManual, nav, syncNow, leave }: Props) {
  const messages = useMessages();
  const { busy, setBusy, err, retry, setErr, toastMsg, toast } = messages;
  const [step, setStep] = useState<1 | 2>(1);
  const [placeId, setPlaceId] = useState<string>("");
  const [sel, setSel] = useState<string | null>(null);
  /** Waiting for generation started here: the progress bar offers Stop. */
  const [waiting, setWaiting] = useState(false);
  /** Takes cancelled with Stop during the current wait. */
  const stopped = useRef(0);
  const [section, setSection] = useState<PlanSection | null>(null);
  /** Counts the changes to the library: also those that leave its size as it is (a listed file was fetched). */
  const [libNow, setLibNow] = useState(0);
  const { play, stop } = usePreview();

  useEffect(() => lib.onChange(() => setLibNow((n) => n + 1)), [lib]);
  /** Another adventure or a new plan came on screen: from the top. */
  const fromTop = (a: AdventureView) => {
    setStep(a.plan ? 2 : 1);
    setPlaceId(a.plan?.places.find((p) => !p.removed)?.id ?? "");
    setSel(null);
    setSection(null);
  };
  const { srv, list, setList, adv, lost, replanned, setReplanned, load, show, update, clear, onScreen, planEnded, act, rename } = useAdventure(setup, messages, fromTop);

  const undoPlan = () => adv && act(null, async () => {
    const a = await api.undoPlan(adv.id);
    if (!onScreen(a.id)) return;
    setReplanned(null);
    if (!a.plan?.places.some((p) => p.id === placeId && !p.removed)) { setPlaceId(a.plan?.places.find((p) => !p.removed)?.id ?? ""); setSel(null); }
    toast(a.other_plan?.newer ? "The previous plan is back" : "The newer plan is back");
    return a;
  });

  // ---- local files ----
  const localBySha = useMemo(() => storedHere(lib), [libNow, adv]);
  const { extra, isLocal, lineState: pill, scopeItems, tally, isReady } = readiness(adv, localBySha);

  const plan = adv?.plan ?? null;
  const places = plan?.places.filter((p) => !p.removed) ?? [];
  const place = places.find((p) => p.id === placeId) ?? null;

  /** Generate what is missing in a scope, wait for it, then copy every file of the scope into this browser. */
  const prepare = async (p: PlanPlace | null) => {
    if (!adv) return;
    const items = scopeItems(p);
    const t = tally(items);
    if (t.missing > 0) {
      const what = p ? `“${p.name}”` : "the whole adventure";
      if (!(await ask({ title: `Generate ${t.missing} missing items for ${what}?`, body: await costLines(t.credits), ok: `Generate ${t.missing} items` }))) return;
      const ok = await act("Starting generation…", () => orderMissing(adv, items));
      if (!ok) return;
    }
    setBusy("Waiting for generation…");
    setWaiting(true);
    stopped.current = 0;
    try {
      const r = await followAndStore(lib, adv, items, localBySha, { busy: setBusy, onScreen, update });
      if (!r) return;
      const { failed, why } = r;
      if (stopped.current && !failed.length) toast(`Stopped: ${stopped.current} waiting take${stopped.current === 1 ? "" : "s"} cancelled, nothing charged for them. What was finished is stored.`);
      else if (failed.length)
        setErr(new Error(`${failed.length === 1 ? "1 item" : `${failed.length} items`} could not be generated (${failed.map((i) => i.label).join(", ")}): ${why ?? "no reason given"}. Everything else is stored.`), () => void prepare(p));
      else toast(p ? `${p.name} is ready in this browser` : "All needed sounds are in this browser");
    } catch (e) { setErr(e, () => void prepare(p)); } finally { setBusy(null); setWaiting(false); }
  };
  /** Cancels what still waits in the queue; takes already being made finish (their credits are spent). */
  const stopGenerating = async () => {
    if (!adv) return;
    try { const r = await api.cancel(adv.id); stopped.current += r.cancelled; update(r.adventure); }
    catch (e) { setErr(e); }
  };

  const openLive = async () => {
    if (!plan || !adv) return;
    let opened: Set<string> | null;
    try {
      opened = await openAdventure(lib, { adv, current: setup.adventure_id, leave: () => leave(`“${adv.name}”`, setBusy), syncNow, busy: setBusy, update });
    } catch (e) {
      setErr(e, () => void openLive());
      return; // stay here: the live screen would show other scenes
    } finally { setBusy(null); }
    if (opened) onLive(startPlace(places, place, opened, isReady)?.id);
  };

  const listen = async (i: PlanItem) => {
    const x = extra(i)?.assets ?? [];
    const pick = x[Math.floor(Math.random() * x.length)];
    if (!pick) return;
    stop(); // ▶ starts from the front, also on the line that sounds
    const local = pick.sha256 ? localBySha.get(pick.sha256) : undefined;
    await play(pick.id, async () => {
      if (!local) return assetUrl(pick.id);
      const b = await lib.blob(local.id);
      if (!b) throw new Error(lib.why(local.id)?.text ?? `“${local.title}” is missing from this browser's storage.`);
      return b;
    });
    toast(`▶ ${i.label}${x.length > 1 ? ` (take ${x.indexOf(pick) + 1} of ${x.length})` : ""}`);
  };

  // ---- render ----
  if (srv === undefined) return <div class="pv">{nav()}<div class="pv-empty" data-tour="prep">Connecting to the library server…</div></div>;
  if (srv === null)
    return (
      <div class="pv">
        {nav()}
        <div class="pv-empty" data-tour="prep">
          <h2>The library server cannot be reached</h2>
          <p>Reading an adventure and generating sounds run on the server. Check that it is running, and its address and token in Settings.</p>
          <div class="inl"><button class="btn pri" onClick={() => void load()}>Try again</button><button class="btn" onClick={onManual}>Build scenes by hand</button></div>
        </div>
      </div>
    );

  const all = plan ? scopeItems(null) : [];
  const t = tally(all);
  const anyLocal = places.some(isReady);
  const counts = plan ? {
    lib: all.filter((i) => i.status === "library").length,
    gen: all.filter((i) => i.status !== "library" && !extra(i)?.assets.length).length,
    dem: [...places.flatMap(activeItems), ...plan.defaults].filter((i) => !i.removed && i.status === "on_demand").length,
  } : null;

  const right = (
    <>
      {step === 2 && plan && counts && (
        <span class="sum">
          <span><b>{counts.lib}</b> from library</span>
          <span><b>{counts.gen}</b> to generate{t.credits ? <> · ~{count(t.credits)} credits</> : null}</span>
          <span><b>{counts.dem}</b> on demand</span>
          <span><b>{t.local}/{t.total}</b> in this browser</span>
        </span>
      )}
      {step === 2 && plan && (
        t.missing || t.toStore || t.running
          ? <button class="btn pri big" disabled={!!busy || (!srv.generator && t.missing > 0)} title={!srv.generator && t.missing ? "Sound generation is off on the server (no ELEVENLABS_API_KEY)" : undefined}
              onClick={() => void prepare(null)}>{t.missing ? `Generate ${t.missing} missing` : t.running ? "Wait and store" : `Store ${t.toStore} in this browser`}</button>
          : <button class="btn pri big ok" onClick={() => void openLive()}>Open in Play ▸</button>
      )}
    </>
  );

  return (
    <div class="pv" style={{ "--mood": DEFAULT_MOODS[place?.mood ?? "Mystery"] ?? "#5168cf" }}>
      {nav()}
      <Steps
        step={step} done={!!plan && t.total > 0 && t.local === t.total}
        title={adv?.name ?? "New adventure"} onRename={adv ? (name) => void rename(name) : undefined} sub={[adv?.setting.name, adv ? `${adv.source.pages.length} ${adv.source.pages.length === 1 ? "page" : "pages"}` : ""].filter(Boolean).join(" · ")}
        canPlan={!!plan} onStep={(s) => { setStep(s); setSection(null); }}
        right={<>{right}{plan && (t.missing || t.toStore) && anyLocal
          ? <button class="btn" onClick={() => void openLive()} title="Open Play with the places that are complete in this browser">Play what is ready ▸</button> : null}</>}
      />
      {busy && !err && <div class="banner" role="status">{busy}{waiting && <button class="btn" onClick={() => void stopGenerating()} title="Cancel the takes that have not started; the ones being made now finish">Stop</button>}</div>}
      {lost >= 3 && !err && <div class="banner" role="status">Lost the connection to the server. Planning and generation go on there; this page catches up when it is back.</div>}
      <Problem err={err} onRetry={retry ?? undefined} onDismiss={() => setErr(null)} />
      {step === 2 && adv?.other_plan && replanned === adv.id && (
        <div class="banner" role="status">Planned again: {changesText(adv.other_plan.changes)}.
          <button class="lnk" onClick={() => void undoPlan()}>Undo: back to the previous plan</button>
          <button class="lnk" onClick={() => setReplanned(null)}>Keep</button>
        </div>
      )}
      {step === 1 || !plan || !adv ? (
        <Intake
          srv={srv} adv={adv} list={list}
          onPick={(id) => void act(null, async () => { const a = await api.get(id); show(a, true); setStep(1); })}
          onNew={() => { clear(); setStep(1); }}
          onCreate={(body, name, setting) => act("Reading the file…", async () => {
            // Pasted text has no file name to go by: the adventure is named after its first line.
            let a = await api.create(body, name, typeof body === "string" ? titleFromText(body) : undefined);
            a = await api.update(a.id, { setting });
            show(a, true);
            setList(await plannedList());
          })}
          onSetting={(patch) => adv && act(null, () => api.update(adv.id, patch))}
          onPlan={() => adv && act(null, () => api.plan(adv.id))}
          onStop={() => adv && act(null, async () => { const a = await api.stopPlan(adv.id); if (onScreen(a.id)) planEnded(a); return a; })}
          onUndo={() => void undoPlan()}
          onShowPlan={() => setStep(2)}
        />
      ) : (
        <div class="cols" data-tour="prep">
          <Places
            plan={plan} places={places} placeId={section ? "" : placeId} sectionId={section?.id}
            progress={(p) => { const s = scopeItems(p); return [s.filter(isLocal).length, s.length]; }}
            onPlace={(id) => { setPlaceId(id); setSel(null); setSection(null); }}
            onSection={(s) => { setSection(s); setSel(null); }}
            onBack={(p) => void act(null, () => api.place(adv.id, p.id, { removed: false })).then((ok) => { if (ok) toast(`“${p.name}” is back in the plan. Its scene comes with “Open in Play”.`); })}
          />
          <PlanColumn
            plan={plan} adv={adv} place={place} places={places} sel={sel} busy={!!busy}
            pill={pill} isLocal={isLocal} scope={place ? tally(scopeItems(place)) : null}
            onSel={(id) => setSel(sel === id ? null : id)}
            onPlace={(id) => { setPlaceId(id); setSel(null); }}
            onPrepare={() => void prepare(place)}
            onMood={(m) => place && act(null, () => api.place(adv.id, place.id, { mood: m }))}
            onCycle={(i) => {
              const p = pill(i);
              if (p === "gen") void act(null, () => api.item(adv.id, i.id, { status: "on_demand" })).then(() => toast("Kept as a suggestion. Generated only when you ask for it."));
              else if (p === "dem") void act(null, () => api.item(adv.id, i.id, { status: "generate" })).then(() => toast("Will be generated before play"));
              else if (p === "lib") toast("Already in your library. Reused, no generation.");
              else if (p === "rdy") toast(isLocal(i) ? "Generated, and in this browser" : "Generated; it comes into this browser with the next “Store in this browser”");
              else if (p === "fail") toast(extra(i)?.progress?.error ?? "Generation failed");
            }}
            onPrompt={(i, v) => void act(null, () => api.item(adv.id, i.id, { prompt: v }))}
            onFilter={(i, v) => void act(null, () => api.item(adv.id, i.id, i.layer === "music" ? { mood: v } : { category: v }))}
            onRemove={async (i) => {
              if (!(await act(null, () => api.item(adv.id, i.id, { removed: true })))) return;
              setSel(null);
              removed(`Removed “${i.label}” from the plan`, async () => update(await putLineBack(adv, i)));
            }}
            onChecked={(i) => void act(null, () => api.item(adv.id, i.id, { checked: true }))}
            onGenerate={async (i) => {
              const c = extra(i)?.credits || extra(i)?.opener_credits || 0;
              if (c && !(await ask({ title: `Generate “${i.label}” now?`, body: await costLines(c), ok: "Generate" }))) return;
              void act(null, () => api.generate(adv.id, [i.id]));
            }}
            onTake={async (i) => {
              const c = extra(i)?.take_credits ?? 0;
              if (!(await ask({ title: `Another take of “${i.label}”?`, body: c ? await costLines(c, "Made from the description as it is now. ") : ["Made from the description as it is now."], ok: "Generate" }))) return;
              if (await act(null, () => api.take(adv.id, i.id))) toast("Generating another take");
            }}
            onListen={(i) => void listen(i).catch((e) => setErr(e))}
          />
          <SourceColumn adv={adv} place={place} section={section} sel={sel} onMark={(id) => setSel(id)} />
        </div>
      )}
      {toastMsg && <div class="toast on" role="status">{toastMsg}</div>}
    </div>
  );
}

/** Undo for a removed line. Music added by hand has no line of its own to bring back: its tracks are added again. */
async function putLineBack(adv: AdventureView, i: PlanItem): Promise<AdventureView> {
  const place = adv.plan?.places.find((p) => p.items.some((x) => x.id === i.id));
  if (!i.manual || !place || !i.state) return api.item(adv.id, i.id, { removed: false });
  const sha = new Map(Object.values(adv.extras).flatMap((x) => x.assets).map((a) => [a.id, a.sha256]));
  const shas = (ids: string[]) => ids.map((id) => sha.get(id)).filter((s): s is string => !!s);
  // Into the order as it is now, at the place it had: the others may have been moved since.
  const before = place.music?.[i.state]?.order ?? [];
  const now = (await api.get(adv.id)).plan?.places.find((p) => p.id === place.id)?.music?.[i.state]?.order;
  const order = (now ?? before).filter((id) => !i.asset_ids.includes(id));
  const at = before.findIndex((id) => i.asset_ids.includes(id));
  if (order.length || before.length) order.splice(at < 0 ? order.length : at, 0, ...i.asset_ids);
  return api.music(adv.id, place.id, { state: i.state, add: shas(i.asset_ids), ...(order.length ? { order: shas(order) } : {}) });
}
