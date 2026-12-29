// Prep view (accepted mockup prep-view-v1): 1 give the adventure and the setting, 2 review the
// plan place by place next to the source text, 3 generate what is missing, store it in this
// browser and open the live screen. The manual Setup stays as a fallback editor.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  activeItems, buildScenes, mergeBuiltScenes, playlistIds, DEFAULT_MOODS, DEFAULT_SETTING, locateQuote, MUSIC_MOODS, neededItems, paragraphs, soundCategory, SOUND_CATEGORIES, titleFromText,
  type AdventurePlan, type AdventureSetting, type Asset, type GameState, type PlanChanges, type PlanItem, type PlanPlace, type PlanSection,
} from "@moodforge/domain";
import type { Library } from "../store/library";
import type { Setup } from "../store/db";
import { setupStore } from "../store/setupStore";
import { playBlob } from "./playBlob";
import type { Leave, NavSlot } from "./types";
import { Problem } from "./Problem";
import { adventures as api, assetUrl, download, health, poll, settings as serverSettings, type AdventureSummary, type AdventureView, type Health, type Usage } from "../store/server";
import { ask } from "./Confirm";
import { costLines, plannerLeft } from "./budget";
import { removed } from "./undo";
import { DraftInput, DraftTextarea } from "./Draft";
import { EditableTitle } from "./EditableTitle";
import { planMusic } from "../store/planMusic";
import { nameTracksAfterPlan } from "../store/planNames";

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

/** The adventures planned from a text; sets of scenes built by hand open in the Scenes tab. */
const plannedList = async () => (await api.list()).filter((a) => a.kind !== "hand");

const LAST_KEY = "moodforge.adventure";
const remember = (id: string) => { try { localStorage.setItem(LAST_KEY, id); } catch { /* private mode */ } };
const recall = () => { try { return localStorage.getItem(LAST_KEY) ?? ""; } catch { return ""; } };

const LC = { music: "var(--c-music)", ambience: "var(--c-atmo)", fx: "var(--c-fx)" } as const;
const STATES: [GameState, string][] = [["normal", "Normal"], ["fight", "Fight"], ["success", "Success"]];
const fmt = (n: number) => n.toLocaleString("en-US");
const DEFAULTS = "defaults";

type Pill = "lib" | "gen" | "dem" | "run" | "rdy" | "fail";
const PILL: Record<Pill, string> = { lib: "From library", gen: "To generate", dem: "On demand", run: "Generating…", rdy: "Ready", fail: "Failed" };

export function PrepScreen({ lib, setup, onLive, onManual, nav, syncNow, leave }: Props) {
  const [srv, setSrv] = useState<Health | null | undefined>(undefined);
  const [list, setList] = useState<AdventureSummary[]>([]);
  const [adv, setAdv] = useState<AdventureView | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [placeId, setPlaceId] = useState<string>("");
  const [sel, setSel] = useState<string | null>(null);
  /** Waiting for generation started here: the progress bar offers Stop. */
  const [waiting, setWaiting] = useState(false);
  /** Takes cancelled with Stop during the current wait. */
  const stopped = useRef(0);
  const [section, setSection] = useState<PlanSection | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErrState] = useState<unknown>(null);
  /** What "Try again" on the error banner repeats. */
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const setErr = (e: unknown, again?: () => void) => { setErrState(e); setRetry(() => (e && again ? again : null)); };
  const [lost, setLost] = useState(0);
  const [toastMsg, setToast] = useState<string | null>(null);
  /** A plan replaced the one before while this page was open: the plan step says what changed and offers the way back. */
  const [replanned, setReplanned] = useState<string | null>(null);
  const [, force] = useState(0);
  const toastT = useRef<number | undefined>(undefined);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => lib.onChange(() => force((n) => n + 1)), [lib]);
  const toast = (m: string) => { setToast(m); clearTimeout(toastT.current); toastT.current = window.setTimeout(() => setToast(null), 2200); };

  // ---- loading ----
  const load = async (id?: string) => {
    const h = await health();
    setSrv(h);
    if (!h) return;
    try {
      const l = await plannedList();
      setList(l);
      const want = id ?? recall();
      const pick = l.find((x) => x.id === want) ?? l[0];
      if (pick) {
        const a = await api.get(pick.id);
        show(a, true);
      }
    } catch (e) { setErr(e, () => void load(id)); }
  };
  useEffect(() => { void load(); }, []);

  /**
   * The adventure on screen. Answers that arrive later (a poll, a generation wait, an action) about
   * another adventure are dropped, so switching adventures while one plans or generates sticks.
   */
  const shown = useRef<string | null>(null);
  const update = (a: AdventureView) => { if (a.id === shown.current) setAdv(a); };
  const show = (a: AdventureView, fresh = false) => {
    shown.current = a.id;
    setAdv(a);
    remember(a.id);
    if (fresh) {
      setStep(a.plan ? 2 : 1);
      setPlaceId(a.plan?.places.find((p) => !p.removed)?.id ?? "");
      setSel(null);
      setSection(null);
    }
  };

  /** A planner run ended without an error: stopped, or with a plan. */
  const planEnded = (a: AdventureView) => {
    if (a.planning.stopped) { toast(a.plan ? "Planning stopped. The plan is unchanged." : "Planning stopped"); return; }
    if (!a.plan) return;
    show(a, true);
    if (a.other_plan && !a.other_plan.newer) setReplanned(a.id);
    toast(`Plan ready: ${a.plan.places.filter((p) => !p.removed).length} places`);
  };
  const undoPlan = () => adv && act(null, async () => {
    const a = await api.undoPlan(adv.id);
    if (a.id !== shown.current) return;
    setReplanned(null);
    if (!a.plan?.places.some((p) => p.id === placeId && !p.removed)) { setPlaceId(a.plan?.places.find((p) => !p.removed)?.id ?? ""); setSel(null); }
    toast(a.other_plan?.newer ? "The previous plan is back" : "The newer plan is back");
    return a;
  });

  // Poll while the planner or generation runs.
  const running = !!adv && (adv.planning.status === "running" || Object.values(adv.extras).some((x) => x.progress && (x.progress.state === "queued" || x.progress.state === "generating")));
  useEffect(() => {
    if (!running || !adv) return;
    let last = adv;
    const t = window.setInterval(async () => {
      try {
        const a = await api.news(last);
        if (!a) return setLost(0);
        last = a;
        if (a.id !== shown.current) return;
        const wasPlanning = adv.planning.status === "running";
        setAdv(a);
        setLost(0);
        if (wasPlanning && a.planning.status !== "running") {
          // A failed run keeps the old plan: say that it failed, on the step in view, not "Plan ready".
          // (A first plan that fails shows its error in the intake step already.)
          if (a.planning.status === "failed") { if (a.plan) setErr(new Error(`Planning again failed: ${a.planning.error ?? "no reason given"}. The previous plan is unchanged.`)); }
          else planEnded(a);
          setList(await plannedList());
        }
      } catch { setLost((n) => n + 1); /* next tick; shown after a few misses */ }
    }, 1500);
    return () => clearInterval(t);
  }, [running, adv?.id, adv?.planning.status]);

  // A line whose order ended with takes missing although it has files (one more take failed, or
  // one of several): it reads "Ready" all the same, so this is where the GM hears of it. Lines left
  // without any file show as failed on their own; takes the GM stopped are not failures.
  const ordered = useRef({ adv: "", lines: new Set<string>() });
  useEffect(() => {
    if (!adv) return;
    if (ordered.current.adv !== adv.id) ordered.current = { adv: adv.id, lines: new Set() };
    const short: string[] = [];
    for (const [id, x] of Object.entries(adv.extras)) {
      const p = x.progress;
      if (p && (p.state === "queued" || p.state === "generating")) ordered.current.lines.add(id);
      else if (ordered.current.lines.delete(id) && p?.state === "ready" && p.error && !p.cancelled) short.push(id);
    }
    if (!short.length) return;
    const all = [...(adv.plan?.places.flatMap((p) => p.items) ?? []), ...(adv.plan?.defaults ?? [])];
    const names = short.map((id) => `“${all.find((i) => i.id === id)?.label ?? "a line"}”`).join(", ");
    setErr(new Error(`Not every take of ${names} was made: ${adv.extras[short[0]].progress!.error}. ${short.length === 1 ? "The line keeps" : "The lines keep"} the takes ${short.length === 1 ? "it has" : "they have"}.`));
  }, [adv]);

  /** Runs a server action; on failure shows why, with "Try again". Returns whether it worked. */
  const act = async (label: string | null, f: () => Promise<AdventureView | void>): Promise<boolean> => {
    setErr(null);
    if (label) setBusy(label);
    try { const a = await f(); if (a) update(a); return true; }
    catch (e) { setErr(e, () => void act(label, f)); return false; }
    finally { if (label) setBusy(null); }
  };

  // The name is the adventure's on the server, for every device. The scenes on the live screen,
  // when they are this adventure's, show it at once; the other devices with their next sync.
  const rename = (name: string) => adv && act(null, async () => {
    const a = await api.update(adv.id, { name });
    setList((l) => l.map((x) => (x.id === a.id ? { ...x, name: a.name } : x)));
    if (setup.adventure_id === a.id) await setupStore.update((s) => { if (s.adventure_id !== a.id) return false; s.name = a.name; delete s.name_unsent; });
    return a;
  });
  // A sync brought the name another device gave the adventure on screen (or sent the one given here).
  useEffect(() => {
    if (!adv || setup.adventure_id !== adv.id || setup.name_unsent || setup.name === adv.name) return;
    setAdv({ ...adv, name: setup.name });
    setList((l) => l.map((x) => (x.id === adv.id ? { ...x, name: setup.name } : x)));
  }, [setup.name, setup.name_unsent]);

  // ---- local files ----
  const localBySha = useMemo(() => {
    const m = new Map<string, Asset>();
    // A file this browser only lists (from synced scenes) is not stored here yet.
    for (const a of lib.all()) if (a.sha256 && !a.remote) m.set(a.sha256, a);
    return m;
  }, [lib.size, adv]);
  const extra = (i: PlanItem) => adv?.extras[i.id];
  const isLocal = (i: PlanItem) => { const a = extra(i)?.assets ?? []; return a.length > 0 && a.every((x) => x.sha256 && localBySha.has(x.sha256)); };
  const pill = (i: PlanItem): Pill => {
    const x = extra(i);
    if (x?.progress && (x.progress.state === "queued" || x.progress.state === "generating")) return "run";
    if (x?.assets.length) return i.status === "library" ? "lib" : "rdy";
    if (x?.progress?.state === "failed" && !x.progress.cancelled) return "fail"; // takes the GM stopped are not failures
    return i.status === "on_demand" ? "dem" : i.status === "library" ? "lib" : "gen";
  };

  const plan = adv?.plan ?? null;
  const places = plan?.places.filter((p) => !p.removed) ?? [];
  const place = places.find((p) => p.id === placeId) ?? null;

  /** Items needed for a scope: one place (with the defaults it falls back to) or the whole adventure. */
  const scopeItems = (p: PlanPlace | null): PlanItem[] => {
    if (!plan) return [];
    const all = neededItems(plan);
    if (!p) return all;
    const own = activeItems(p).filter((i) => i.status !== "on_demand");
    const fallback = plan.defaults.filter((d) => !d.removed && d.status !== "on_demand" && !own.some((i) => i.layer === "music" && i.state === d.state));
    return [...own, ...fallback];
  };
  const tally = (items: PlanItem[]) => {
    const missing = items.filter((i) => !extra(i)?.assets.length);
    return {
      total: items.length,
      local: items.filter(isLocal).length,
      missing: missing.filter((i) => pill(i) !== "run").length,
      running: items.filter((i) => pill(i) === "run").length,
      credits: missing.reduce((s, i) => s + (extra(i)?.credits ?? 0), 0),
      toStore: items.filter((i) => extra(i)?.assets.length && !isLocal(i)).length,
    };
  };

  /** Generate what is missing in a scope, wait for it, then copy every file of the scope into this browser. */
  const prepare = async (p: PlanPlace | null) => {
    if (!adv) return;
    const items = scopeItems(p);
    const t = tally(items);
    if (t.missing > 0) {
      const what = p ? `“${p.name}”` : "the whole adventure";
      if (!(await ask({ title: `Generate ${t.missing} missing items for ${what}?`, body: await costLines(t.credits), ok: `Generate ${t.missing} items` }))) return;
      const ok = await act("Starting generation…", () => api.generate(adv.id, items.filter((i) => !extra(i)?.assets.length).map((i) => i.id)));
      if (!ok) return;
    }
    setBusy("Waiting for generation…");
    setWaiting(true);
    stopped.current = 0;
    try {
      let a = await poll(() => api.get(adv.id), setBusy);
      const get = async () => (await poll(() => api.news(a), setBusy)) ?? a;
      for (;;) {
        // Another adventure was opened meanwhile: its generation goes on on the server; stop following it here.
        if (a.id !== shown.current) return;
        const busyItems = items.filter((i) => { const pr = a.extras[i.id]?.progress; return pr && (pr.state === "queued" || pr.state === "generating"); });
        setAdv(a);
        if (!busyItems.length) break;
        const jobs = items.map((i) => a.extras[i.id]?.progress).filter(Boolean);
        // Counted in items, as the button and the question before were ("Generate 11 missing"); one item can be several takes.
        setBusy(`Generating · ${jobs.filter((j) => j!.done >= j!.total).length} of ${jobs.length} items done (${jobs.reduce((s, j) => s + j!.done, 0)} of ${jobs.reduce((s, j) => s + j!.total, 0)} takes)`);
        await new Promise((r) => setTimeout(r, 1500));
        a = await get();
      }
      const assets = items.flatMap((i) => a.extras[i.id]?.assets ?? []);
      const todo = assets.filter((x) => !x.sha256 || !localBySha.has(x.sha256));
      let n = 0;
      for (const x of todo) {
        setBusy(`Storing in this browser ${++n}/${todo.length} · ${x.title}`);
        await download(lib, x);
      }
      // Takes the GM stopped are not failures. (The server says which lines those are; their
      // error text starts with "3 of 3 take(s) failed", so it cannot be told from its beginning.)
      const failed = items.filter((i) => a.extras[i.id]?.progress?.state === "failed" && !a.extras[i.id]?.progress?.cancelled);
      if (stopped.current && !failed.length) toast(`Stopped: ${stopped.current} waiting take${stopped.current === 1 ? "" : "s"} cancelled, nothing charged for them. What was finished is stored.`);
      else if (failed.length)
        setErr(new Error(`${failed.length === 1 ? "1 item" : `${failed.length} items`} could not be generated (${failed.map((i) => i.label).join(", ")}): ${a.extras[failed[0].id]?.progress?.error ?? "no reason given"}. Everything else is stored.`), () => void prepare(p));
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
    const other = setup.adventure_id !== adv.id;
    /** The scenes on the live screen afterwards: a place without one is no place to start at. */
    let opened: Set<string> | null = null;
    // The scenes there now are sent to the server first, so they come back when they are opened
    // again; the GM is asked only when that cannot be done.
    if (other && !(await leave(`“${adv.name}”`, setBusy))) return;
    try {
      // 1. This browser's scenes of this adventure, in step with the other devices. A browser that
      //    has none yet gets them here, with everything that was changed by hand elsewhere.
      setBusy("Getting the scenes in step with your other devices…");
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
            setBusy(`Saving music added by hand to the plan · ${sc.name}`);
            if (await planMusic(lib, adv.id, sc.id, slot.state, { adopt: unknown, ...(order ? { order, mode: "sequence" as const } : {}) })) changed = true;
          }
        }
        if (changed) { cur = await api.get(adv.id); update(cur); }
      } catch { /* the scenes keep the music either way; the plan hears of it next time */ }

      // 3. What is new in the plan goes into the scenes. What the game master made of them stays:
      //    only files not put in before are added (new places, new takes, new parts and sounds).
      const fresh = cur.plan ?? plan;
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
    } catch (e) {
      setErr(e, () => void openLive());
      return; // stay here: the live screen would show other scenes
    } finally { setBusy(null); }
    // Start at the place on screen if it is ready, else at the first ready place.
    const ready = (p: PlanPlace) => { const s = scopeItems(p); return s.length > 0 && s.every(isLocal); };
    const there = places.filter((p) => !opened || opened.has(p.id));
    const start = place && there.includes(place) && ready(place) ? place : there.find(ready);
    onLive(start?.id);
  };

  const listen = async (i: PlanItem) => {
    const x = extra(i)?.assets ?? [];
    const pick = x[Math.floor(Math.random() * x.length)];
    if (!pick) return;
    audio.current?.pause();
    const local = pick.sha256 ? localBySha.get(pick.sha256) : undefined;
    let el: HTMLAudioElement;
    if (local) {
      const b = await lib.blob(local.id);
      if (!b) throw new Error(lib.why(local.id)?.text ?? `“${local.title}” is missing from this browser's storage.`);
      el = playBlob(b);
    } else el = new Audio(await assetUrl(pick.id));
    audio.current = el;
    await el.play();
    toast(`▶ ${i.label}${x.length > 1 ? ` (take ${x.indexOf(pick) + 1} of ${x.length})` : ""}`);
  };
  const stop = () => { audio.current?.pause(); audio.current = null; };
  useEffect(() => stop, []);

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
  const anyLocal = places.some((p) => { const s = scopeItems(p); return s.length > 0 && s.every(isLocal); });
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
          <span><b>{counts.gen}</b> to generate{t.credits ? <> · ~{fmt(t.credits)} credits</> : null}</span>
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
      {busy && !err && <div class="banner" role="status">{busy}{waiting && <button class="lnk" onClick={() => void stopGenerating()} title="Cancel the takes that have not started; the ones being made now finish">Stop</button>}</div>}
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
          onNew={() => { shown.current = null; setAdv(null); setStep(1); }}
          onCreate={(body, name, setting) => act("Reading the file…", async () => {
            // Pasted text has no file name to go by: the adventure is named after its first line.
            let a = await api.create(body, name, typeof body === "string" ? titleFromText(body) : undefined);
            a = await api.update(a.id, { setting });
            show(a, true);
            setList(await plannedList());
          })}
          onSetting={(patch) => adv && act(null, () => api.update(adv.id, patch))}
          onPlan={() => adv && act(null, () => api.plan(adv.id))}
          onStop={() => adv && act(null, async () => { const a = await api.stopPlan(adv.id); if (a.id === shown.current) planEnded(a); return a; })}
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
function putLineBack(adv: AdventureView, i: PlanItem): Promise<AdventureView> {
  const place = adv.plan?.places.find((p) => p.items.some((x) => x.id === i.id));
  if (!i.manual || !place || !i.state) return api.item(adv.id, i.id, { removed: false });
  const sha = new Map(Object.values(adv.extras).flatMap((x) => x.assets).map((a) => [a.id, a.sha256]));
  const shas = (ids: string[]) => ids.map((id) => sha.get(id)).filter((s): s is string => !!s);
  const order = place.music?.[i.state]?.order ?? [];
  return api.music(adv.id, place.id, { state: i.state, add: shas(i.asset_ids), ...(order.length ? { order: shas(order) } : {}) });
}

// ---------- steps bar ----------

function Steps({ step, done = false, title, onRename, sub, canPlan, onStep, right }: {
  step: 1 | 2; done?: boolean; title: string; sub: string; canPlan: boolean; onStep: (s: 1 | 2) => void; right: preact.ComponentChildren;
  /** Given once there is an adventure: its name can be changed in place. */
  onRename?: (name: string) => void;
}) {
  return (
    <div class="steps" data-tour="prep-steps">
      <div class="ttl">{onRename ? <EditableTitle value={title} onSave={onRename} label="Rename this adventure" /> : <b>{title}</b>}{sub}</div>
      <button class={`step ${step === 1 ? "on" : canPlan ? "done" : ""}`} onClick={() => onStep(1)}><i>{step === 1 || !canPlan ? 1 : "✓"}</i>Adventure</button>
      <button class={`step ${step === 2 && !done ? "on" : step === 2 ? "done" : ""}`} disabled={!canPlan} onClick={() => onStep(2)}><i>{done ? "✓" : 2}</i>Plan</button>
      <span class={`step state ${done ? "on" : ""}`}><i>{done ? "✓" : 3}</i>Ready to play</span>
      <span class="sp" />
      {right}
    </div>
  );
}

// ---------- step 1: adventure and setting ----------

function Intake({ srv, adv, list, onPick, onNew, onCreate, onSetting, onPlan, onStop, onUndo, onShowPlan }: {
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
              <span class="muted">{adv.source.pages.length} {adv.source.pages.length === 1 ? "page" : "pages"} · {fmt(adv.source.chars)} characters{plan?.language ? ` · ${plan.language}` : ""}</span>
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
                <dt>Planner</dt><dd>{plan.planner.model}{plan.planner.usage?.usd != null && plan.planner.usage.input_tokens ? ` · ${fmt(plan.planner.usage.input_tokens)} in, ${fmt(plan.planner.usage.output_tokens)} out · about $${plan.planner.usage.usd.toFixed(2)}` : ""}</dd>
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
                <button class="lnk" onClick={onStop} title="What the planner read and wrote until now is charged">Stop</button></div>
              <div class="pbar"><i class="indet" /></div>
            </div>
          ) : (
            <div class="inl">
              {plan
                ? <><button class="btn pri" onClick={onShowPlan}>Show plan ▸</button><button class="btn" onClick={onPlan}>Plan again</button></>
                : <button class="btn pri" disabled={!adv} onClick={onPlan}>Read and plan</button>}
              <span class="muted">
                {adv ? `One request to ${srv.planner.model}, about ${fmt(Math.round(adv.source.chars / 3.2 / 1000))}k tokens of text.${costText(adv.plan_cost)}${plannerLeft(usage)}` : "Give the adventure first."}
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

/** "2 places new (Mill, Cellar), 1 line gone", for the GM who planned again. */
function changesText(c: PlanChanges): string {
  const names = (l: string[]) => ` (${l.slice(0, 4).join(", ")}${l.length > 4 ? ", …" : ""})`;
  const n = (k: number, what: string) => `${k} ${what}${k === 1 ? "" : "s"}`;
  return [
    c.places_added.length && `${n(c.places_added.length, "place")} new${names(c.places_added)}`,
    c.places_dropped.length && `${n(c.places_dropped.length, "place")} gone${names(c.places_dropped)}`,
    c.lines_added && `${n(c.lines_added, "line")} new`,
    c.lines_dropped && `${n(c.lines_dropped, "line")} gone`,
  ].filter(Boolean).join(", ") || "the same places and lines";
}

/** Fields of a draft setting the GM already changed from the built-in default. */
const changedFields = (d: AdventureSetting) =>
  Object.fromEntries(Object.entries(d).filter(([k, v]) => DEFAULT_SETTING[k as keyof AdventureSetting] !== v));

// ---------- places column ----------

function Places({ plan, places, placeId, sectionId, progress, onPlace, onSection, onBack }: {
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

// ---------- plan column ----------

interface PlanColProps {
  plan: AdventurePlan; adv: AdventureView; place: PlanPlace | null; places: PlanPlace[]; sel: string | null; busy: boolean;
  pill: (i: PlanItem) => Pill; isLocal: (i: PlanItem) => boolean;
  scope: { total: number; local: number; missing: number; credits: number; toStore: number; running: number } | null;
  onSel: (id: string) => void; onPlace: (id: string) => void; onPrepare: () => void; onMood: (m: string) => void;
  onCycle: (i: PlanItem) => void; onPrompt: (i: PlanItem, v: string) => void; onFilter: (i: PlanItem, v: string) => void; onRemove: (i: PlanItem) => void;
  /** The GM listened: the files fit the line's new description. */
  onChecked: (i: PlanItem) => void;
  onGenerate: (i: PlanItem) => void; onTake: (i: PlanItem) => void; onListen: (i: PlanItem) => void;
}

function PlanColumn(props: PlanColProps) {
  const { plan, place, places, scope } = props;
  const defaults = plan.defaults.filter((d) => !d.removed);
  if (!place)
    return (
      <div class="col plan">
        <div class="phead"><span class="hd5">Whole adventure</span><h2>Fallback music</h2>
          <div class="meta"><span class="mchip why">plays wherever a place has no fight or success music of its own</span></div></div>
        <div class="sect" style={{ "--lc": LC.music }}>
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
                  {scope.missing ? `Prepare only this place · ${scope.missing} to generate · ~${fmt(scope.credits)} credits` : scope.running ? "Prepare only this place · generating…" : `Store this place in this browser · ${scope.toStore}`}
                </button>}
          </div>
        )}
      </div>

      <div class="sect" style={{ "--lc": LC.music }}>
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

      <div class="sect" style={{ "--lc": LC.ambience }}>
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

      <div class="sect" style={{ "--lc": LC.fx, paddingBottom: "16px" }}>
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
      <div class={`it ${on ? "sel" : ""}`} style={{ "--lc": LC[i.layer] }} data-row={i.id} onClick={(e) => { if (!(e.target as HTMLElement).closest("button")) onSel(i.id); }}>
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
    <div class={`it ${on ? "sel" : ""}`} style={{ "--lc": LC[i.layer] }} data-row={i.id} onClick={(e) => { if (!(e.target as HTMLElement).closest("textarea,button,select")) onSel(i.id); }}>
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
                {!!x.opener_credits && p !== "run" && <button disabled={busy} title="The crescendo the fight starts with is missing: its take failed" onClick={() => onGenerate(i)}>Make the missing opener · ~{fmt(x.opener_credits)} credits</button>}
              </>
            ) : p !== "run" ? <button disabled={busy} onClick={() => onGenerate(i)}>Generate this now{x?.credits ? ` · ~${fmt(x.credits)} credits` : ""}</button> : null}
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

// ---------- source column ----------

function SourceColumn({ adv, place, section, sel, onMark }: { adv: AdventureView; place: PlanPlace | null; section: PlanSection | null; sel: string | null; onMark: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const pages = adv.source.pages;
  const from = section ? section.page_from : place?.page_from ?? 0;
  const to = section ? section.page_to : place?.page_to ?? 0;
  const items = section || !place ? [] : activeItems(place).filter((i) => i.source?.verified && i.source.quote);

  useEffect(() => {
    const el = ref.current?.querySelector("mark.act");
    if (el && ref.current) {
      const c = ref.current.getBoundingClientRect(), r = el.getBoundingClientRect();
      if (r.top < c.top + 40 || r.bottom > c.bottom - 20) ref.current.scrollTop += r.top - c.top - 90;
    }
  }, [sel]);
  useEffect(() => { if (ref.current) ref.current.scrollTop = 0; }, [place?.id, section?.id]);

  if (!from) return <div class="col src"><div class="hd5"><span>From your guide</span></div><p class="muted">{place
    ? place.summary || "The planner gave no page for this place."
    : section ? "The planner gave no page for this part." : "The fallback music belongs to no single passage: it plays wherever a place has no fight or success music of its own."}</p></div>;

  const blocks: { page: number; para: string; marks: { a: number; b: number; item: PlanItem }[] }[] = [];
  for (let pg = from; pg <= to && pg <= pages.length; pg++) {
    for (const para of paragraphs(pages[pg - 1])) {
      const marks: { a: number; b: number; item: PlanItem }[] = [];
      for (const it of items) {
        if (Math.abs(it.source!.page - pg) > 0 && it.source!.page) continue;
        const hit = locateQuote(para, it.source!.quote);
        if (hit && !marks.some((m) => hit[0] < m.b && hit[1] > m.a)) marks.push({ a: hit[0], b: hit[1], item: it });
      }
      blocks.push({ page: pg, para, marks: marks.sort((x, y) => x.a - y.a) });
    }
  }
  const linked = new Set(blocks.flatMap((b) => b.marks.map((m) => m.item.id))).size;

  return (
    <div class="col src" ref={ref}>
      <div class="hd5"><span>{section ? section.title : "From your guide"} · p. {from}{to > from ? `–${to}` : ""}</span>{!section && <span>{linked} lines linked</span>}</div>
      {blocks.map((b, k) => {
        const parts: preact.ComponentChildren[] = [];
        let pos = 0;
        for (const m of b.marks) {
          if (m.a > pos) parts.push(b.para.slice(pos, m.a));
          parts.push(<mark key={m.item.id} style={{ "--mk": LC[m.item.layer] }} class={sel === m.item.id ? "act" : ""} title={m.item.label} role="button" tabIndex={0} aria-pressed={sel === m.item.id} onClick={() => onMark(m.item.id)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onMark(m.item.id); } }}>{b.para.slice(m.a, m.b)}</mark>);
          pos = m.b;
        }
        parts.push(b.para.slice(pos));
        const firstOnPage = k === 0 || blocks[k - 1].page !== b.page;
        return <>{firstOnPage && from !== to && <div class="pgno">p. {b.page}</div>}<p key={k}>{parts}</p></>;
      })}
      <div class="lang">Text stays in {adv.plan?.language || "its language"}. Descriptions for generation are written in English.</div>
    </div>
  );
}
