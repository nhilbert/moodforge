// Adventures: uploaded text, setting, the planner run and the resulting plan with stable ids.
// The plan's items become library requests (match before generate) when the GM generates.

import {
  buildPlan, changePlaylist, itemRequest, isMusicMood, isSoundCategory, neededItems, newId, DEFAULT_SETTING,
  type AdventurePlan, type AdventureSetting, type Asset, type GameState, type PlanItem, type PlanPlace, type PlanStatus, type Vocals,
} from "@moodforge/domain";
import type { AdventureRecord, Db } from "./db";
import { BudgetError, CANCELLED, type GenerationService, type MatchContext } from "./generation";
import { PlannerError, type LlmPlanner, type MoodItem, type MusicPromptInput } from "./planner/types";

export interface ItemProgress {
  /** Of the line's last order. "ready" also when takes of it failed but the line has files: see `error`. */
  state: "queued" | "generating" | "ready" | "failed";
  done: number;
  total: number;
  /** Why takes of the last order are missing, also when the line has files from before or from the other takes. */
  error?: string;
  /** The takes that are missing were all stopped by the GM before they started: not a failure, nothing was charged. */
  cancelled?: boolean;
}

export interface ItemExtra {
  /** Credits still to spend if this item is generated now (0 when filled or fully matched). */
  credits: number;
  /** Credits of one more take ("Other take"), at today's lengths. */
  take_credits: number;
  /** Fight music that has its long takes but no opener (its take failed): credits to make the opener alone, with generate. */
  opener_credits?: number;
  progress?: ItemProgress;
  assets: Asset[];
}

/** A change to a place's playlist for one state; tracks as sha256 of their content. */
export interface PlaylistPatch {
  state: GameState;
  add?: string[];
  /** Tracks a browser still holds: added unless the GM took them out. */
  adopt?: string[];
  remove?: string[];
  order?: string[];
  mode?: "shuffle" | "sequence";
}

export interface AdventureView extends AdventureRecord {
  extras: Record<string, ItemExtra>;
  planner_ready: boolean;
}

export class NotFound extends Error {}
/** The planner's monthly dollar limit is reached: no new call to the model this month. */
export class PlannerBudgetError extends Error {}
export class Conflict extends Error {}
/** The uploaded adventure cannot be used (not PDF or text, damaged, no text layer). */
export class InvalidUpload extends Error {}

const INTERRUPTED_PLAN = "Planning was interrupted by a server restart. Plan again.";
const DONE = new Set(["matched", "ready", "failed", "proposed"]);
const PAGE_CHARS = 3000;

/** PDF text per page; plain text split at form feeds, else into pages of about 3000 characters. */
export async function extractPages(body: Buffer, filename: string): Promise<{ kind: "pdf" | "text"; pages: string[]; title?: string }> {
  const isPdf = body.subarray(0, 5).toString("latin1") === "%PDF-" || /\.pdf$/i.test(filename);
  if (isPdf) {
    const { extractText, getDocumentProxy, getMeta } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(body)).catch((e: Error) => {
      throw new InvalidUpload(/password/i.test(e.message) ? "This PDF is password-protected. Remove the protection and upload it again." : "This PDF could not be read; it may be damaged. Try exporting it again, or paste the text.");
    });
    const { text } = await extractText(pdf, { mergePages: false });
    const meta = await getMeta(pdf).catch(() => null);
    const title = (meta?.info as { Title?: string } | undefined)?.Title?.trim();
    return { kind: "pdf", pages: stripRunningLines(text.map((t) => t.replace(/\u0000/g, "").trim())), title: title || undefined };
  }
  if (looksBinary(body))
    throw new InvalidUpload(/\.(docx?|odt|rtf|epub)$/i.test(filename)
      ? "Word, OpenDocument and e-book files cannot be read. Save the adventure as PDF or plain text first."
      : "This is not a PDF or text file. Use PDF, Markdown or plain text.");
  const text = body.toString("utf8").replace(/\r\n/g, "\n");
  if (text.includes("\f")) return { kind: "text", pages: text.split("\f").map((p) => p.trim()).filter(Boolean) };
  const pages: string[] = [];
  let cur = "";
  for (const para of text.split(/\n{2,}/)) {
    if (cur && cur.length + para.length > PAGE_CHARS) { pages.push(cur.trim()); cur = ""; }
    cur += para + "\n\n";
  }
  if (cur.trim()) pages.push(cur.trim());
  return { kind: "text", pages };
}

/** Zip containers (docx, odt, epub) and other binaries: NUL bytes or many control characters. */
function looksBinary(b: Buffer): boolean {
  const head = b.subarray(0, 4096);
  if (head.subarray(0, 2).toString("latin1") === "PK") return true;
  let ctrl = 0;
  for (const c of head) { if (c === 0) return true; if (c < 9 || (c > 13 && c < 32)) ctrl++; }
  return ctrl > head.length * 0.05;
}

/** Removes running headers and footers: lines (digits ignored) that repeat on at least half the pages. */
export function stripRunningLines(pages: string[]): string[] {
  if (pages.length < 4) return pages;
  const key = (l: string) => l.replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  const count = new Map<string, number>();
  // Only the first and last two lines of a page can be running lines.
  const edge = (lines: string[]) => new Set([...lines.slice(0, 2), ...lines.slice(-2)]);
  for (const p of pages) for (const k of new Set([...edge(p.split("\n"))].map(key).filter((k) => k.length > 3))) count.set(k, (count.get(k) ?? 0) + 1);
  const limit = Math.ceil(pages.length / 2);
  return pages.map((p) => {
    const lines = p.split("\n");
    const e = edge(lines);
    return lines.filter((l) => !e.has(l) || (count.get(key(l)) ?? 0) < limit).join("\n").trim();
  });
}

export class AdventureService {
  private readonly running = new Map<string, AbortController>();
  /** Ends every call to the planner's model when the server stops. */
  private readonly closing = new AbortController();

  constructor(
    private readonly db: Db,
    private readonly gen: GenerationService,
    private readonly planner: LlmPlanner | null,
    private readonly log: (m: string) => void = () => {},
    /** Setting a new adventure starts with (settings page). */
    private readonly defaults: () => AdventureSetting = () => DEFAULT_SETTING,
    /** Monthly limit in US dollars for the planner's model; 0 = none (PLANNER_BUDGET_USD_MONTH). */
    private readonly plannerBudgetUsd = 0,
  ) {
    try { this.recoverInterrupted(); } catch (e) {
      // A full disk: the server still starts. startPlanning does not trust a mark without a live run.
      this.log(`interrupted plannings were not marked: ${(e as Error).message}`);
    }
  }

  /** On shutdown: planner calls are cut off, and what they leave is written before the database closes. */
  async stop(deadlineMs = 1000) {
    this.closing.abort();
    for (const ac of this.running.values()) ac.abort();
    const end = Date.now() + deadlineMs;
    while (this.running.size && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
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
      this.log(`planning of ${r.name} was interrupted by a restart`);
    }
  }

  /**
   * Refuses a new call to the planner's model when this month's answers already cost the limit.
   * Checked before a call, so one call can still pass it by its own cost.
   */
  private checkPlannerBudget() {
    const cap = this.plannerBudgetUsd;
    if (!(cap > 0)) return;
    const spent = this.db.llmSpent(new Date().toISOString().slice(0, 7));
    if (spent >= cap) throw new PlannerBudgetError(`The planner's budget for this month is used up: about $${spent} of $${cap} (PLANNER_BUDGET_USD_MONTH on the server).`);
  }

  /** What the planner's model cost this month, and its limit (0 = none). */
  plannerUsage() {
    return { spent_usd: this.db.llmSpent(new Date().toISOString().slice(0, 7)), cap_usd: this.plannerBudgetUsd };
  }

  /** A music prompt for a hand-built scene (Scenes tab), written by the planner's model. */
  async musicPrompt(input: MusicPromptInput): Promise<string> {
    if (!this.planner) throw new Conflict("No planner configured: set ANTHROPIC_API_KEY for the server.");
    this.checkPlannerBudget();
    try {
      return await this.planner.musicPrompt(input, AbortSignal.any([this.closing.signal, AbortSignal.timeout(60_000)]));
    } catch (e) {
      if (e instanceof PlannerError) throw new Conflict(e.message);
      throw e;
    }
  }

  /** Moods for tracks, judged by the planner's model (see LlmPlanner.musicMoods). */
  async musicMoods(items: MoodItem[]): Promise<Record<string, string>> {
    if (!this.planner) throw new Conflict("No planner configured: set ANTHROPIC_API_KEY for the server.");
    if (!items.length) return {};
    this.checkPlannerBudget();
    try {
      return await this.planner.musicMoods(items, AbortSignal.any([this.closing.signal, AbortSignal.timeout(5 * 60_000)]));
    } catch (e) {
      if (e instanceof PlannerError) throw new Conflict(e.message);
      throw e;
    }
  }

  get plannerInfo() {
    return this.planner ? { provider: this.planner.provider, model: this.planner.model } : null;
  }

  list() {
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

  /** Starts the planner in the background; poll the adventure for progress. */
  startPlanning(id: string): AdventureView {
    if (!this.planner) throw new Conflict("No planner configured: set ANTHROPIC_API_KEY for the server.");
    const r = this.get(id);
    if (r.source.kind === "hand") throw new Conflict("These scenes were built by hand: there is no adventure text to plan.");
    // Already running in this process: nothing to do. A stored mark without a live run is stale.
    if (r.planning.status === "running" && this.running.has(id)) return this.view(id);
    this.checkPlannerBudget();
    r.planning = { status: "running", started_at: new Date().toISOString(), chars: 0, places: 0 };
    this.save(r);
    const ac = new AbortController();
    this.running.set(id, ac);
    void this.runPlanner(id, ac.signal).finally(() => this.running.delete(id));
    return this.view(id);
  }

  /** Resolves when no planner run is active (tests). */
  async whenPlanned(id: string) {
    for (let i = 0; i < 2000 && this.running.has(id); i++) await new Promise((r) => setTimeout(r, 10));
  }

  private async runPlanner(id: string, signal: AbortSignal) {
    const r0 = this.get(id);
    const planner = this.planner!;
    let lastSave = 0;
    try {
      const res = await planner.plan(
        { title: r0.name, pages: r0.source.pages, setting: r0.setting, previous: r0.plan ?? undefined },
        (p) => {
          if (Date.now() - lastSave < 1000) return;
          lastSave = Date.now();
          const r = this.get(id);
          r.planning = { ...r.planning, chars: p.chars, places: p.places };
          this.save(r);
        },
        signal,
      );
      const r = this.get(id);
      r.plan = buildPlan(res.raw, {
        pages: r.source.pages, setting: r.setting, newId: () => newId(),
        provider: planner.provider, model: planner.model, usage: res.usage,
      }, r.plan ?? undefined);
      if (r.setting.reuse_library) this.matchLibrary(r);
      r.planning = { status: "idle" };
      this.save(r);
      this.log(`planned ${r.name}: ${r.plan.places.length} places${res.usage?.usd != null ? `, about $${res.usage.usd}` : ""}`);
    } catch (e) {
      const r = this.get(id);
      const msg = e instanceof PlannerError ? e.message : "The planner failed unexpectedly. See the server log.";
      if (!(e instanceof PlannerError) && !this.closing.signal.aborted) console.error(e);
      r.planning = { status: "failed", error: this.closing.signal.aborted ? INTERRUPTED_PLAN : msg };
      this.save(r);
    }
  }

  /** Items whose every part is already in the library become "library". */
  private matchLibrary(r: AdventureRecord) {
    const ctx = this.gen.context();
    for (const { item, place } of this.items(r)) {
      if (item.removed || item.edited || item.asset_ids.length) continue;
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

  patchItem(id: string, itemId: string, patch: { status?: PlanStatus; prompt?: string; removed?: boolean; label?: string; category?: string; mood?: string }): AdventureView {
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

  patchPlace(id: string, placeId: string, patch: { mood?: string; name?: string; music?: PlaylistPatch }): AdventureView {
    const r = this.get(id);
    const p = r.plan?.places.find((x) => x.id === placeId);
    if (!p) throw new NotFound("place not found");
    if (patch.mood) { p.mood = patch.mood; p.mood_by_gm = true; }
    if (patch.name?.trim()) { p.name = patch.name.trim(); p.name_by_gm = true; }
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
  generate(id: string, itemIds?: string[], budgetCap = 0, key?: string): AdventureView {
    this.db.once(key, `generate:${id}`, () => (this.order(id, itemIds, budgetCap), id));
    return this.view(id);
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

  /** Cancels everything of this adventure still waiting in the queue; returns how many takes. */
  cancel(id: string): { adventure: AdventureView; cancelled: number } {
    const r = this.get(id);
    const groups = this.items(r).map(({ item }) => item.request_group).filter((g): g is string => !!g);
    const cancelled = this.gen.cancel(groups);
    return { adventure: this.view(id), cancelled };
  }

  /**
   * One more take for an item that already has assets. It is made from the line as it is now
   * (description, mood or category, today's music length), not from the request that made the
   * first takes. Refused while a take of the line is still being made, so a second click cannot buy a second take;
   * asked again with the same request key, it is the same take.
   */
  anotherTake(id: string, itemId: string, key?: string): AdventureView {
    this.db.once(key, `take:${id}/${itemId}`, () => (this.orderTake(id, itemId), id));
    return this.view(id);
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
    return { ...r, extras, planner_ready: !!this.planner };
  }

  /**
   * What changes while a plan is made or generated, without the text, the plan and the files: small
   * enough to be asked for every second. `files` counts a line's files; when it or a state changes,
   * the whole view has news.
   */
  progress(id: string): { planning: AdventureRecord["planning"]; items: Record<string, ItemProgress & { files: number }> } {
    const r = this.get(id);
    if (this.sync(r)) this.save(r);
    const items: Record<string, ItemProgress & { files: number }> = {};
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

/** Fight music with its long takes but without the opener that starts it: the opener's take failed. */
const openerMissing = (item: PlanItem, files: Asset[]) =>
  item.layer === "music" && item.state === "fight" && !item.manual && files.some((a) => a.role === "bed") && !files.some((a) => a.role === "opener");

export type { AdventurePlan };
