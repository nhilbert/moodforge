// The adventure on screen as the server has it: loads the list and the one opened last, asks again
// while it is planned or generated, says how that ended, and keeps its name in step with the scenes.

import { useEffect, useRef, useState } from "preact/hooks";
import type { Setup } from "../../store/db";
import { adventures as api, health, type AdventureSummary, type AdventureView, type Health } from "../../store/server";
import { setupStore } from "../../store/setupStore";
import type { Messages } from "./useMessages";

/** The adventures planned from a text; sets of scenes built by hand open in the Scenes tab. */
export const plannedList = async () => (await api.list()).filter((a) => a.kind !== "hand");

const LAST_KEY = "moodforge.adventure";
const remember = (id: string) => { try { localStorage.setItem(LAST_KEY, id); } catch { /* private mode */ } };
const recall = () => { try { return localStorage.getItem(LAST_KEY) ?? ""; } catch { return ""; } };

/** `onFresh`: another adventure or a new plan came on screen, so the view starts from the top. */
export function useAdventure(setup: Setup, { setErr, setBusy, toast }: Messages, onFresh: (a: AdventureView) => void) {
  const [srv, setSrv] = useState<Health | null | undefined>(undefined);
  const [list, setList] = useState<AdventureSummary[]>([]);
  const [adv, setAdv] = useState<AdventureView | null>(null);
  const [lost, setLost] = useState(0);
  /** A plan replaced the one before while this page was open: the plan step says what changed and offers the way back. */
  const [replanned, setReplanned] = useState<string | null>(null);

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
    if (fresh) onFresh(a);
  };

  /** A planner run ended without an error: stopped, or with a plan. */
  const planEnded = (a: AdventureView) => {
    if (a.planning.stopped) { toast(a.plan ? "Planning stopped. The plan is unchanged." : "Planning stopped"); return; }
    if (!a.plan) return;
    show(a, true);
    if (a.other_plan && !a.other_plan.newer) setReplanned(a.id);
    toast(`Plan ready: ${a.plan.places.filter((p) => !p.removed).length} places`);
  };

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

  /** No adventure on screen: a new one is about to be given. */
  const clear = () => { shown.current = null; setAdv(null); };
  const onScreen = (id: string) => id === shown.current;

  return { srv, list, setList, adv, lost, replanned, setReplanned, load, show, update, clear, onScreen, planEnded, act, rename };
}
