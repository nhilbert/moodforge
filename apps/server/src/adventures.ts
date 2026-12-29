// Adventures: uploaded text, setting, the planner run and the resulting plan with stable ids.
// The plan's items become library requests (match before generate) when the GM generates.

import {
  bringBackPlace, buildPlan, changePlaylist, itemRequest, isMusicMood, isSoundCategory, neededItems, newId, noteRemovedPlaces, planChanges, restorePlan, DEFAULT_SETTING,
  type AdventurePlan, type AdventureProgress, type AdventureSetting, type AdventureSummary, type AdventureView, type Asset, type ItemExtra, type ItemProgress, type OrderAnswer, type PlanItem, type PlanPlace, type PlanStatus, type PlaylistPatch, type Vocals,
} from "@moodforge/domain";
import { isDbError, type AdventureRecord, type Db } from "./db";
import { BudgetError, CANCELLED, type GenerationService, type MatchContext } from "./generation";
import { Conflict, Deleted, NotFound } from "./errors";
import { extractPages, InvalidUpload } from "./extract";
import type { PlannerBudget } from "./planner/budget";
import { PlannerError, type LlmPlanner, type PlannerResult } from "./planner/types";

/** One planner run in this process. */
interface Run {
  ac: AbortController;
  /** Resolves when the run has ended and its result is stored. */
  done: Promise<void>;
  /** Resolves when the planner itself is through, its cost booked. */
  settled: Promise<unknown>;
}

/** A plan of 128,000 tokens can take half an hour and more, and there may be a second attempt. */
const PLAN_DEADLINE_MS = 60 * 60_000;
class Stopped extends Error {}
class ShuttingDown extends Error {}

const INTERRUPTED_PLAN = "Planning was interrupted by a server restart. Plan again.";
/** What a device is told that still has the scenes of a deleted adventure open. */
export const DELETED = "This adventure was deleted on the server. Its scenes are on this device only, until others are opened.";
const DONE = new Set(["matched", "ready", "failed", "proposed"]);

export class AdventureService {
  private readonly running = new Map<string, Run>();

  constructor(
    private readonly db: Db,
    private readonly gen: GenerationService,
    private readonly planner: LlmPlanner | null,
    private readonly budget: PlannerBudget,
    private readonly log: (m: string) => void = () => {},
    /** Setting a new adventure starts with (settings page). */
    private readonly defaults: () => AdventureSetting = () => DEFAULT_SETTING,
    private readonly planDeadlineMs = PLAN_DEADLINE_MS,
  ) {
    try { this.recoverInterrupted(); } catch (e) {
      // A full disk: the server still starts. startPlanning does not trust a mark without a live run.
      this.log(`interrupted plannings were not marked: ${(e as Error).message}`);
    }
  }

  /**
   * A planner run lives only in this process, but its "running" mark is stored. After a restart
   * (deploy, crash, reboot) nothing would ever clear it, and startPlanning would refuse to start
   * again. So on startup every stored run counts as interrupted.
   */
  private recoverInterrupted() {
    for (const r of this.db.adventures()) {
      if (r.planning.status !== "running") continue;
      r.planning = { status: "failed", error: INTERRUPTED_PLAN };
      this.save(r);
      // A stop in order books what was read and written; after a crash or a power cut nobody knows. It
      // counts with the least such a plan probably costs, so the month's limit is not passed unseen.
      const usd = this.planner?.estimate?.(r.source.chars, r.plan ?? undefined).low;
      if (usd) this.budget.book({ purpose: "plan", model: this.planner!.model, input_tokens: 0, output_tokens: 0, usd });
      this.log(`planning of ${r.name} was interrupted by a restart${usd ? `; about $${usd} counted for it` : ""}`);
    }
  }

  get plannerInfo() {
    return this.planner ? { provider: this.planner.provider, model: this.planner.model } : null;
  }

  list(): AdventureSummary[] {
    return this.db.adventures().map(({ id, name, setting, plan, planning, updated_at, source }) => ({
      id, name, setting_name: setting.name, places: plan?.places.filter((p) => !p.removed).length ?? 0,
      planning: planning.status, updated_at, pages: source.pages.length, kind: source.kind,
    }));
  }

  async create(body: Buffer, filename: string, name?: string): Promise<AdventureRecord> {
    const src = await extractPages(body, filename);
    const chars = src.pages.reduce((s, p) => s + p.length, 0);
    if (chars < 200) throw new InvalidUpload("No text found in this file. A scanned PDF needs OCR first; or paste the text instead.");
    const now = new Date().toISOString();
    const rec: AdventureRecord = {
      id: newId(),
      name: name?.trim() || src.title || filename.replace(/\.[^.]+$/, "") || "Adventure",
      setting: { ...this.defaults() },
      source: { filename, kind: src.kind, pages: src.pages, chars },
      planning: { status: "idle" },
      plan: null,
      created_at: now,
      updated_at: now,
    };
    this.db.putAdventure(rec);
    return rec;
  }

  /**
   * Scenes built by hand: kept like an adventure's (one scenes document, one name for every device),
   * but with no text and no plan. The browser chooses the id, so a request repeated after a lost
   * answer makes no second set.
   */
  createByHand(id: string, name: string): { rec: AdventureRecord; created: boolean } {
    const had = this.db.adventure(id);
    if (had) {
      if (had.source.kind !== "hand") throw new Conflict("An adventure with this id exists already.");
      return { rec: had, created: false };
    }
    if (this.db.deleted(id)) throw new Deleted(DELETED);
    const now = new Date().toISOString();
    const rec: AdventureRecord = {
      id,
      name: name.trim().slice(0, 200) || "Scenes built by hand",
      setting: { ...this.defaults() },
      source: { filename: "", kind: "hand", pages: [], chars: 0 },
      planning: { status: "idle" },
      plan: null,
      created_at: now,
      updated_at: now,
    };
    this.db.putAdventure(rec);
    return { rec, created: true };
  }

  private get(id: string): AdventureRecord {
    const r = this.db.adventure(id);
    if (!r) throw new NotFound("adventure not found");
    return r;
  }

  private save(r: AdventureRecord) {
    r.updated_at = new Date().toISOString();
    this.db.putAdventure(r);
  }

  update(id: string, patch: { name?: string; setting?: Partial<AdventureSetting> }): AdventureView {
    const r = this.get(id);
    if (patch.name?.trim()) r.name = patch.name.trim().slice(0, 200);
    if (patch.setting) {
      const s = patch.setting;
      r.setting = {
        name: typeof s.name === "string" ? s.name.slice(0, 200) : r.setting.name,
        sound: typeof s.sound === "string" ? s.sound.slice(0, 2000) : r.setting.sound,
        vocals_default: (["none", "wordless", "lyrics"] as Vocals[]).includes(s.vocals_default as Vocals) ? (s.vocals_default as Vocals) : r.setting.vocals_default,
        literal_only: typeof s.literal_only === "boolean" ? s.literal_only : r.setting.literal_only,
        reuse_library: typeof s.reuse_library === "boolean" ? s.reuse_library : r.setting.reuse_library,
      };
    }
    this.save(r);
    return this.view(id);
  }

  /** Called with an adventure that is about to be deleted: what else of its text is kept goes too (app.ts). */
  onDelete: (r: AdventureRecord) => void = () => undefined;

  /**
   * Deletes an adventure: text, plan, scenes and their versions. The sounds made for it stay in the
   * library, with their prompts, and what they cost stays booked. Takes still waiting are not made.
   */
  remove(id: string) {
    const r = this.get(id);
    if (this.running.has(id)) throw new Conflict("The adventure is being planned at the moment. Stop it first, then delete the adventure.");
    this.gen.cancel(this.groups(r));
    this.db.deleteAdventure(id);
    this.log(`deleted an adventure and its scenes (${id})`);
    try { this.onDelete(r); this.db.compact(); } catch (e) {
      // It is deleted for everyone; only traces of it stay in the data folder.
      this.log(`traces of the deleted adventure may still be in the data folder: ${(e as Error).message}`);
    }
  }

  /** Starts the planner in the background; poll the adventure for progress. */
  startPlanning(id: string): AdventureView {
    if (!this.planner) throw new Conflict("No planner configured: set ANTHROPIC_API_KEY for the server.");
    const r = this.get(id);
    if (r.source.kind === "hand") throw new Conflict("These scenes were built by hand: there is no adventure text to plan.");
    // Already running in this process: nothing to do. A stored mark without a live run is stale.
    if (r.planning.status === "running" && this.running.has(id)) return this.view(id);
    if (this.stopping) throw new Conflict("The server is shutting down. Try again in a moment.");
    const cost = this.planner.estimate?.(r.source.chars, r.plan ?? undefined);
    const release = this.budget.reserve(cost?.low ?? 0, cost?.max ?? 0);
    r.planning = { status: "running", started_at: new Date().toISOString(), chars: 0, places: 0 };
    try { this.save(r); } catch (e) { release(); throw e; }
    const ac = new AbortController();
    const deadline = setTimeout(() => ac.abort(new PlannerError(`Planning took longer than ${Math.round(this.planDeadlineMs / 60_000)} minutes and was given up. Split the adventure into parts, or choose less thinking (PLANNER_EFFORT on the server).`)), this.planDeadlineMs);
    const call = this.planner.plan(
      { title: r.name, pages: r.source.pages, setting: r.setting, previous: r.plan ?? undefined },
      this.noteProgress(id, ac.signal), ac.signal, () => this.budget.refusal(cost?.low ?? 0, cost?.max ?? 0),
    );
    const settled = call.then(release, release);
    const done = this.finishPlan(id, call, ac.signal).finally(() => { clearTimeout(deadline); this.running.delete(id); });
    this.running.set(id, { ac, done, settled });
    return this.view(id);
  }

  /** Stops a running planning. The plan there was stays; what the model wrote until now is charged. */
  async cancelPlanning(id: string): Promise<AdventureView> {
    const r = this.get(id);
    const run = this.running.get(id);
    if (run) {
      run.ac.abort(new Stopped());
      await run.done;
    } else if (r.planning.status === "running") {
      r.planning = { status: "idle", stopped: true };
      this.save(r);
    }
    return this.view(id);
  }

  private stopping = false;

  /** For the server's shutdown: ends all planner runs, waiting a moment so that their cost is booked before the database closes. */
  async stop(waitMs = 2000): Promise<void> {
    this.stopping = true;
    const runs = [...this.running.values()];
    for (const { ac } of runs) ac.abort(new ShuttingDown());
    let t: NodeJS.Timeout | undefined;
    await Promise.allSettled(runs.map((x) => x.done));
    await Promise.race([Promise.all(runs.map((x) => x.settled)), new Promise<void>((r) => { t = setTimeout(r, waitMs); })]);
    clearTimeout(t);
  }

  /** Resolves when no planner run is active (tests). */
  async whenPlanned(id: string) {
    await this.running.get(id)?.done;
  }

  /** Notes how far the answer is, once a second. */
  private noteProgress(id: string, signal: AbortSignal) {
    let lastSave = 0;
    return (p: { chars: number; places: number }) => {
      if (signal.aborted || Date.now() - lastSave < 1000) return;
      lastSave = Date.now();
      try {
        const r = this.db.adventure(id);
        if (r?.planning.status !== "running") return;
        r.planning = { ...r.planning, chars: p.chars, places: p.places };
        this.save(r);
      } catch { /* only a note: the answer that is being written must not break off for it */ }
    };
  }

  /** Waits for the planner, or for the run to be stopped, and stores what came of it. */
  private async finishPlan(id: string, call: ReturnType<LlmPlanner["plan"]>, signal: AbortSignal) {
    try {
      const stopped = new Promise<never>((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }));
      const res = await Promise.race([call, stopped]);
      // Paid for: while the database refuses (a full disk), it is kept and stored later.
      for (let said = false; ; said = true) {
        try { return this.takePlan(id, res); } catch (e) {
          if (!isDbError(e)) throw e;
          if (!said) this.log(`the finished plan cannot be stored yet: ${(e as Error).message}`);
        }
        await Promise.race([stopped, new Promise((r) => setTimeout(r, this.retryMs).unref())]);
      }
    } catch (err) {
      // A stopped planner fails in its own words, maybe before the stop is noticed here: the reason counts.
      const e: unknown = signal.aborted ? signal.reason : err;
      if (!(e instanceof PlannerError || e instanceof Stopped || e instanceof ShuttingDown)) console.error(e);
      this.noteEnd(id, e instanceof Stopped ? { status: "idle", stopped: true }
        : { status: "failed", error: e instanceof ShuttingDown ? INTERRUPTED_PLAN : e instanceof PlannerError ? e.message : "The planner failed unexpectedly. See the server log." });
    }
  }

  /** Between two tries to store something the database refused. */
  retryMs = 5000;

  /** Stores how a planning ended without a plan; later, if the database refuses now. Never throws: nobody waits for it. */
  private noteEnd(id: string, planning: AdventureRecord["planning"]) {
    try {
      const r = this.db.adventure(id);
      if (!r || r.planning.status !== "running") return;
      r.planning = planning;
      this.save(r);
    } catch (e) {
      this.log(`the end of a planning cannot be stored yet: ${(e as Error).message}`);
      // After a stop the next start does it (recoverInterrupted); a new planning has its own end.
      setTimeout(() => { if (!this.stopping && !this.running.has(id)) this.noteEnd(id, planning); }, this.retryMs).unref();
    }
  }

  private takePlan(id: string, res: PlannerResult) {
    const planner = this.planner!;
    const r = this.get(id);
    const before = r.plan;
    r.plan = buildPlan(res.raw, {
      pages: r.source.pages, setting: r.setting, newId: () => newId(),
      provider: planner.provider, model: planner.model, usage: res.usage, notes: res.warnings,
    }, before ?? undefined);
    if (before) r.previous_plan = before;
    if (r.setting.reuse_library) this.matchLibrary(r);
    r.planning = { status: "idle" };
    this.save(r);
    this.log(`planned ${r.name}: ${r.plan.places.filter((p) => !p.removed).length} places${res.usage?.usd != null ? `, about $${res.usage.usd}` : ""}`);
  }

  /** Goes back to the plan before the last planning, or forward again: the two change places. */
  undoPlan(id: string): AdventureView {
    const r = this.get(id);
    if (this.running.has(id)) throw new Conflict("The adventure is being planned at the moment. Wait for it, or stop it first.");
    if (!r.plan || !r.previous_plan) throw new Conflict("There is no other plan to go back to.");
    this.sync(r);
    const plan = restorePlan(r.previous_plan, r.plan);
    r.previous_plan = r.plan;
    r.plan = plan;
    this.save(r);
    return this.view(id);
  }

  /**
   * The scenes of an adventure were saved by a device: a place whose scene is gone was taken out by
   * the GM, and stays out of the plan until its scene is back or the GM puts the place back.
   */
  scenesSaved(id: string, before: unknown[] | undefined, now: unknown[]) {
    const r = this.db.adventure(id);
    if (!r?.plan) return;
    const ids = (l: unknown[] | undefined) => (l ?? []).map((s) => (s as { id?: unknown } | null)?.id).filter((x): x is string => typeof x === "string");
    if (!noteRemovedPlaces(r.plan, ids(before), ids(now))) return;
    // Like a removed line: what of the place still waits in the queue is not made.
    this.gen.cancel(r.plan.places.filter((p) => p.removed_by_gm).flatMap((p) => p.items.map((i) => i.request_group)).filter((g): g is string => !!g));
    this.save(r);
  }

  /** Items whose every part is already in the library become "library". */
  private matchLibrary(r: AdventureRecord) {
    const ctx = this.gen.context();
    for (const { item, place } of this.items(r)) {
      if (item.removed || item.edited || item.asset_ids.length) continue;
      // Kept on demand because its passage is not in the text ("only what the text describes"): the GM decides.
      if (r.setting.literal_only && item.layer !== "music" && item.status === "on_demand" && item.source?.quote && !item.source.verified) continue;
      const pre = this.gen.preview(itemRequest(item, place, r.setting), undefined, {}, ctx);
      if (pre.specs.every((s) => s.plan.generate === 0 && s.plan.reuse.length > 0)) {
        item.status = "library";
        item.asset_ids = [...new Set(pre.specs.flatMap((s) => s.plan.reuse))];
      }
    }
  }

  private items(r: AdventureRecord): { item: PlanItem; place: PlanPlace | null }[] {
    if (!r.plan) return [];
    return [
      ...r.plan.places.flatMap((place) => place.items.map((item) => ({ item, place }))),
      ...r.plan.defaults.map((item) => ({ item, place: null })),
    ];
  }

  private find(r: AdventureRecord, itemId: string) {
    const hit = this.items(r).find((x) => x.item.id === itemId);
    if (!hit) throw new NotFound("item not found");
    return hit;
  }

  patchItem(id: string, itemId: string, patch: { status?: PlanStatus; prompt?: string; removed?: boolean; label?: string; category?: string; mood?: string; checked?: boolean }): AdventureView {
    const r = this.get(id);
    const { item, place } = this.find(r, itemId);
    // Music added by hand has no description to generate from: it can only leave the plan, with its tracks.
    if (item.manual) {
      if (patch.removed === true && place && item.state) changePlaylist(r.plan!, place, item.state, { remove: [...item.asset_ids] }, newId);
      this.save(r);
      return this.view(id);
    }
    if (patch.status && ["library", "generate", "on_demand"].includes(patch.status)) {
      if (patch.status === "library" && !item.asset_ids.length) throw new Conflict("nothing in the library for this item yet");
      item.status = patch.status;
      item.edited = true;
    }
    const reworded = typeof patch.prompt === "string" && !!patch.prompt.trim() && patch.prompt.trim() !== item.prompt;
    if (reworded) {
      item.prompt = patch.prompt!.trim().slice(0, 1000);
      item.edited = true;
      // A new description no longer matches what was reused from the library.
      if (item.status === "library") { item.status = "generate"; item.asset_ids = []; }
    }
    // Category and mood are hard filters in library matching, so a change drops what was reused.
    const filter = item.layer === "music"
      ? isMusicMood(patch.mood) && patch.mood !== item.mood && (item.mood = patch.mood)
      : isSoundCategory(patch.category) && patch.category !== item.category && (item.category = patch.category);
    if (filter) {
      item.edited = true;
      if (item.status === "library") { item.status = "generate"; item.asset_ids = []; }
    }
    // The GM listened: the files fit the new description. Or there are none left to doubt.
    if (patch.checked || !item.asset_ids.length) delete item.file_check;
    if (typeof patch.label === "string" && patch.label.trim()) { item.label = patch.label.trim().slice(0, 120); item.label_by_gm = true; }
    if (typeof patch.removed === "boolean") {
      item.removed = patch.removed;
      item.removed_by_gm = patch.removed || undefined;
      item.edited = true;
      // A removed line is not generated any more: what of it waits in the queue is cancelled.
      if (patch.removed && item.request_group) this.gen.cancel([item.request_group]);
    }
    this.db.tx(() => {
      // Takes of the line that still wait are made from what it says now.
      if ((reworded || filter) && item.request_group) this.gen.rewrite(item.request_group, itemRequest(item, place, r.setting));
      this.save(r);
    });
    return this.view(id);
  }

  patchPlace(id: string, placeId: string, patch: { mood?: string; name?: string; music?: PlaylistPatch; removed?: boolean }): AdventureView {
    const r = this.get(id);
    const p = r.plan?.places.find((x) => x.id === placeId);
    if (!p) throw new NotFound("place not found");
    if (patch.mood) { p.mood = patch.mood; p.mood_by_gm = true; }
    if (patch.name?.trim()) { p.name = patch.name.trim(); p.name_by_gm = true; }
    // Only putting back: a place is taken out by removing its scene (scenesSaved).
    if (patch.removed === false) bringBackPlace(p);
    if (patch.music) this.changeMusic(r.plan!, p, patch.music);
    this.save(r);
    return this.view(id);
  }

  /**
   * What the GM changed in a place's playlist. Tracks come as content hashes, because every
   * browser has its own ids for its copies; a track must be in the library before it is added.
   */
  private changeMusic(plan: AdventurePlan, p: PlanPlace, m: PlaylistPatch) {
    const known = (shas?: string[]) => (shas ?? []).map((s) => this.db.assetBySha(s)).filter((a): a is Asset => !!a);
    const wanted = [...(m.add ?? []), ...(m.adopt ?? [])];
    const missing = wanted.filter((s) => !this.db.assetBySha(s)).length;
    if (missing) throw new Conflict(`${missing === 1 ? "A track is" : `${missing} tracks are`} not in the server library yet. Upload first, then add.`);
    const music = (a: Asset) => a.kind === "music" || a.kind === "stinger";
    if (known(wanted).some((a) => !music(a))) throw new Conflict("Only music can go into a playlist.");
    changePlaylist(plan, p, m.state, {
      add: known(m.add).map((a) => a.id), adopt: known(m.adopt).map((a) => a.id), remove: known(m.remove).map((a) => a.id),
      order: m.order ? known(m.order).map((a) => a.id) : undefined, mode: m.mode,
    }, newId);
  }

  /**
   * Generates the given items, or every needed item without assets. Matches in the library
   * are reused by the request (policy auto). Checks the whole batch against the budget first.
   * A line asked for by name that has its fight music but lost the opener gets the opener alone.
   * All orders and the plan that points to them are written together, once per request key.
   */
  generate(id: string, itemIds?: string[], budgetCap = 0, key?: string): OrderAnswer {
    const { repeated } = this.db.once(key, `generate:${id}`, () => (this.order(id, itemIds, budgetCap), id));
    return { adventure: this.view(id), ...(repeated ? { repeated } : {}) };
  }

  private order(id: string, itemIds: string[] | undefined, budgetCap: number) {
    const r = this.get(id);
    this.sync(r);
    const wanted = itemIds?.length
      ? itemIds.map((i) => this.find(r, i))
      : this.items(r).filter(({ item }) => neededItems(r.plan!).includes(item));
    const files = new Map(wanted.map(({ item }) => [item.id, this.files(item)]));
    const lost = (item: PlanItem) => !!itemIds?.length && openerMissing(item, files.get(item.id)!);
    const todo = wanted.filter(({ item }) => !item.removed && (!item.asset_ids.length || lost(item)) && !this.isRunning(item));
    const inputs = todo.map(({ item, place }) => itemRequest(item, place, r.setting));
    if (budgetCap > 0) {
      const ctx = this.gen.context();
      const total = inputs.reduce((s, i, k) => s + this.gen.preview(i, undefined, lost(todo[k].item) ? { only: "opener" } : {}, ctx).estimated_credits, 0);
      const b = ctx.budget;
      const left = budgetCap - b.spent - b.reserved;
      if (total > left) throw new BudgetError(total, left);
    }
    todo.forEach(({ item }, k) => {
      const sub = this.gen.submit(inputs[k], undefined, lost(item) ? { only: "opener", family_id: files.get(item.id)!.find((a) => a.family_id)?.family_id } : {});
      item.request_group = sub.group_id;
      if (item.status === "on_demand") item.status = "generate";
    });
    this.save(r);
  }

  private groups(r: AdventureRecord) { return this.items(r).map(({ item }) => item.request_group).filter((g): g is string => !!g); }

  /** Cancels everything of this adventure still waiting in the queue; returns how many takes. */
  cancel(id: string): { adventure: AdventureView; cancelled: number } {
    const r = this.get(id);
    const cancelled = this.gen.cancel(this.groups(r));
    return { adventure: this.view(id), cancelled };
  }

  /**
   * One more take for an item that already has assets. It is made from the line as it is now
   * (description, mood or category, today's music length), not from the request that made the
   * first takes. Refused while a take of the line is still being made, so a second click cannot buy a second take;
   * asked again with the same request key, it is the same take.
   */
  anotherTake(id: string, itemId: string, key?: string): OrderAnswer {
    const { repeated } = this.db.once(key, `take:${id}/${itemId}`, () => (this.orderTake(id, itemId), id));
    return { adventure: this.view(id), ...(repeated ? { repeated } : {}) };
  }

  private orderTake(id: string, itemId: string) {
    const r = this.get(id);
    const { item, place } = this.find(r, itemId);
    if (item.manual) throw new Conflict("This line holds music added by hand: there is nothing to generate another take from.");
    this.sync(r);
    if (this.isRunning(item)) throw new Conflict("A take of this line is already being made. Wait for it before asking for another.");
    // Numbered after the takes the line has and in their family: a request of its own would be
    // "take 1" again, with the first take's title and without the prompt line that makes takes differ.
    const have = this.files(item);
    const sub = this.gen.submit({ ...itemRequest(item, place, r.setting), takes: 1, policy: "generate" }, undefined, {
      only: "no-opener", firstTake: have.filter((a) => a.role !== "opener").length, family_id: have.find((a) => a.family_id)?.family_id,
    });
    item.request_group = sub.group_id;
    if (item.status === "library") item.status = "generate";
    this.save(r);
  }

  private files(item: PlanItem): Asset[] {
    return item.asset_ids.map((a) => this.db.asset(a)).filter((a): a is Asset => !!a);
  }

  private isRunning(item: PlanItem) {
    return !!item.request_group && this.gen.group(item.request_group).some((q) => !DONE.has(q.status));
  }

  /** Copies finished request results into the plan items. */
  private sync(r: AdventureRecord): boolean {
    let changed = false;
    for (const { item } of this.items(r)) {
      if (!item.request_group) continue;
      const reqs = this.gen.group(item.request_group);
      if (!reqs.length) continue;
      const ids = [...new Set(reqs.flatMap((q) => q.asset_ids))];
      const merged = [...new Set([...item.asset_ids, ...ids])];
      if (merged.length !== item.asset_ids.length) { item.asset_ids = merged; changed = true; }
    }
    return changed;
  }

  view(id: string): AdventureView {
    const r = this.get(id);
    if (this.sync(r)) this.save(r);
    const extras: Record<string, ItemExtra> = {};
    // Read once for all lines, and only if a line needs it: this answer is asked for while things are made.
    let ctx: MatchContext | undefined;
    for (const { item, place } of this.items(r)) {
      if (item.removed) continue;
      const assets = this.files(item);
      const input = itemRequest(item, place, r.setting);
      const credits = assets.length ? 0 : this.gen.preview(input, undefined, {}, (ctx ??= this.gen.context())).estimated_credits;
      extras[item.id] = {
        credits, take_credits: item.manual ? 0 : this.gen.takeCredits(input), progress: this.progressOf(item, !!assets.length), assets,
        ...(openerMissing(item, assets) ? { opener_credits: this.gen.openerCredits(input) } : {}),
      };
    }
    const { previous_plan: other, ...rest } = r;
    const cost = r.source.kind === "hand" ? undefined : this.planner?.estimate?.(r.source.chars, r.plan ?? undefined);
    return {
      ...rest, extras, planner_ready: !!this.planner,
      ...(cost?.known ? { plan_cost: { low: cost.low, high: cost.high, max: cost.max } } : {}),
      ...(other && r.plan ? { other_plan: otherPlan(other, r.plan) } : {}),
    };
  }

  /**
   * What changes while a plan is made or generated, without the text, the plan and the files: small
   * enough to be asked for every second. `files` counts a line's files; when it or a state changes,
   * the whole view has news.
   */
  progress(id: string): AdventureProgress {
    const r = this.get(id);
    if (this.sync(r)) this.save(r);
    const items: AdventureProgress["items"] = {};
    for (const { item } of this.items(r)) {
      if (item.removed) continue;
      const p = this.progressOf(item, !!item.asset_ids.length);
      if (p) items[item.id] = { ...p, files: item.asset_ids.length };
    }
    return { planning: r.planning, items };
  }

  /** How the line's last order stands. */
  private progressOf(item: PlanItem, hasFiles: boolean): ItemProgress | undefined {
    if (!item.request_group) return undefined;
    const reqs = this.gen.group(item.request_group);
    const jobs = reqs.flatMap((q) => q.jobs);
    const failed = reqs.find((q) => q.status === "failed");
    const running = reqs.some((q) => !DONE.has(q.status));
    const lost = jobs.filter((j) => j.status === "failed");
    return {
      state: running ? (jobs.some((j) => j.status === "running" || j.status === "storing") ? "generating" : "queued") : failed && !hasFiles ? "failed" : "ready",
      done: jobs.filter((j) => j.status === "done").length,
      total: jobs.length,
      error: failed?.error ?? jobs.find((j) => j.error)?.error,
      cancelled: (lost.length > 0 && lost.every((j) => j.error === CANCELLED)) || undefined,
    };
  }
}

function otherPlan(other: AdventurePlan, plan: AdventurePlan): NonNullable<AdventureView["other_plan"]> {
  const newer = other.planner.at > plan.planner.at;
  return { at: other.planner.at, model: other.planner.model, newer, changes: newer ? planChanges(plan, other) : planChanges(other, plan) };
}

/** Fight music with its long takes but without the opener that starts it: the opener's take failed. */
const openerMissing = (item: PlanItem, files: Asset[]) =>
  item.layer === "music" && item.state === "fight" && !item.manual && files.some((a) => a.role === "bed") && !files.some((a) => a.role === "opener");
