// Requests and the generation queue: match before generate, a persistent job queue with
// a music lane (Creator plan: 2 concurrent music generations) and a sound-effects lane,
// retries for rate limits and provider errors, credit tracking and a monthly budget cap.
//
// Two rules hold it together. A call is made only when its result can be kept: the queue waits while
// storage, the database or the disk cannot take one. And what was paid for is never dropped: it goes
// to the spool folder first (spool.ts) and stays there until storage and index have it.

import {
  expandRequest, freeAssetTitle, generationPrompt, planRequest, estimateTakeCredits, newId, specKey,
  type Asset, type AssetRequestInput, type CreditRates, type MusicLengths, type RequestChoices, type RequestSpec, type RequestPlan,
} from "@moodforge/domain";
import type { Db, JobRecord, Lane, RequestRecord, RequestStatus } from "./db";
import { GenerationError, type AudioGenerator, type GenerateResult } from "./elevenlabs";
import type { LibraryService } from "./library";
import type { Spool, SpooledTake } from "./spool";
import { PROBE_KEY, StorageError } from "./store/types";

/**
 * How closely ElevenLabs follows a sound's description (0 to 1; its default is 0.3). Higher keeps
 * words like "deep", "slow" or "rusty" from being treated as loose suggestions.
 */
export const SFX_PROMPT_INFLUENCE = 0.6;

export interface GenerationOptions {
  rates: CreditRates;
  /** Monthly credit cap, 0 = none; a function when it can change at run time (settings page). */
  budgetCreditsMonth: number | (() => number);
  musicConcurrency: number;
  sfxConcurrency: number;
  /** Length of one music take per state (settings page); defaults when absent. */
  musicLengths?: () => MusicLengths;
  maxAttempts?: number;
  /** Backoff in ms before retry n (1-based). */
  backoffMs?: (attempt: number, status?: number) => number;
  /** How long a lane keeps trying while the provider only answers "too many requests". */
  giveUpMs?: number;
  /** Wait before the first check whether a storage, database or disk problem is over; doubles up to a minute. */
  probeMs?: number;
  /** Free bytes where paid takes are written first. */
  freeBytes?: () => number;
  log?: (msg: string) => void;
}

/** What the queue does, for the settings page. */
export interface QueueStatus {
  /** Why no new take is made at the moment; empty when all is well. */
  problems: string[];
  since?: string;
  queued: number;
  running: number;
  /** Takes made and paid for that wait to be stored. */
  unstored: number;
}

/** The library as a set of previews sees it: read once for a whole plan, not once per line. */
export interface MatchContext {
  library: Asset[];
  exposure: Map<string, number>;
  budget: Preview["budget"];
}

export class BudgetError extends Error {
  constructor(readonly needed: number, readonly left: number) {
    super(`Monthly credit budget exceeded: this request needs about ${needed} credits, ${Math.max(0, left)} left`);
  }
}

export interface RequestView extends RequestRecord {
  jobs: Pick<JobRecord, "id" | "take" | "status" | "attempts" | "error" | "credits" | "credits_source" | "asset_id" | "started_at" | "finished_at">[];
  assets: Asset[];
}

export type SpecPick = "opener" | "no-opener";
export interface Submitted { group_id: string; requests: RequestView[]; estimated_credits: number }

export interface Preview {
  specs: { spec: RequestSpec; plan: RequestPlan }[];
  estimated_credits: number;
  budget: { cap: number; spent: number; reserved: number };
}

/** Plays in this window count towards exposure (wear-out of music across evenings). */
export const EXPOSURE_WINDOW_DAYS = 120;

/** Error text of a job whose call to the provider was cut off by a restart. */
export const INTERRUPTED = "Interrupted by a server restart while it was being made. ElevenLabs may have charged it, so it is not made again on its own (booked at its estimate): generate it again if it is missing.";

/** Error text of the jobs an index brought along that was restored from a backup. */
export const RESTORED = "Not made: the library index was restored from a backup, and this take may have been made after that copy. Look in the library first, then generate it again if it is missing.";

/** Less free space than this and no take is bought: it could not be kept. The longest take is about 5 MB. */
export const MIN_FREE_BYTES = 64 * 1024 * 1024;
const GIVE_UP_MS = 15 * 60_000;
const PROBE_MS = 5000;
/** A take that cannot be stored although storage works (a damaged file, say) is tried again this often. */
const RETRY_STORE_MS = 10 * 60_000;

type Trouble = "storage" | "database" | "disk";
/** Set by backup.ts in an index it restored; this service turns it into failed jobs on its first start. */
export const RESTORE_HOLD = "restore:hold";

/** Error text of a job cancelled before it started. */
export const CANCELLED = "Cancelled before it was generated.";

const laneOf = (s: RequestSpec): Lane => (s.kind === "music" || s.kind === "stinger" ? "music" : "sfx");
const isDbError = (e: unknown) => (e as { code?: string })?.code === "ERR_SQLITE_ERROR";
/** SQLite's codes for "cannot write now": busy, read-only, I/O error, full. Anything else is wrong with the write itself. */
const CANNOT_WRITE = new Set([5, 6, 8, 10, 13, 14]);
const month = (d = new Date()) => d.toISOString().slice(0, 7);

export class GenerationService {
  private running: Record<Lane, number> = { music: 0, sfx: 0 };
  private timer?: NodeJS.Timeout;
  private wake?: NodeJS.Timeout;
  private stopped = true;
  /** What the last process left behind has been sorted out: only then may new calls be made. */
  private recovered = false;
  private readonly abort = new AbortController();
  /** Jobs being run or stored now, to wait for on shutdown. */
  private inFlight = new Set<Promise<void>>();
  private idleWaiters: (() => void)[] = [];
  /** Why the queue waits. */
  private readonly trouble = new Map<Trouble, { reason: string; since: number }>();
  private probing = false;
  private probes = 0;
  private nextProbe = 0;
  private nextStore = 0;
  /** Outcomes the database could not take; written in order once it can. */
  private readonly unsaved: (() => void)[] = [];
  private readonly storing = new Set<string>();
  /** A lane the provider refuses for now (429): since when without a success, until when it waits. */
  private limited: Partial<Record<Lane, { since: number; until: number; n: number }>> = {};

  constructor(
    private readonly db: Db,
    private readonly lib: LibraryService,
    private readonly gen: AudioGenerator,
    private readonly spool: Spool,
    private readonly o: GenerationOptions,
  ) {}

  private get cap(): number {
    const b = this.o.budgetCreditsMonth;
    return typeof b === "function" ? b() : b;
  }

  /** Never throws: a server that cannot write its database still serves its library. */
  start() {
    this.stopped = false;
    this.recover();
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref();
    this.track(this.spool.fetchRescued(this.lib.store, (j) => this.db.job(j)?.status === "done")
      .then((n) => { if (n) this.o.log?.(`${n} take(s) the last stop could only put into storage are back`); })
      .catch(() => undefined) // storage is down: the next start looks again
      .then(() => { if (!this.stopped) this.storePending(); }));
    this.pump();
  }

  /** Settles what the last process, or a backup this index was restored from, left unfinished. */
  private recover() {
    try {
      this.db.tx(() => {
        const touched = new Set<string>();
        const put = (j: JobRecord) => { this.db.putJob(j); touched.add(j.request_id); };
        const now = new Date().toISOString();
        const kept = new Set(this.spool.jobs());
        const restored = this.db.setting<boolean>(RESTORE_HOLD);
        // Made and paid for, but the process ended before the job said so.
        for (const j of this.db.jobs("running")) if (kept.has(j.id)) put(this.delivered(j, this.spool.info(j.id)));
        for (const j of this.db.jobs("storing"))
          if (!kept.has(j.id)) put({ ...j, status: "failed", error: "Generated, but its file was lost before it could be stored. Generate it again if it is missing." });
        const cut = this.db.failInterrupted(restored ? RESTORED : INTERRUPTED);
        for (const j of cut) touched.add(j.request_id);
        if (cut.length) this.o.log?.(`${cut.length} job(s) were interrupted by the last stop: not made again, booked at their estimate`);
        if (restored) {
          const waiting = this.db.jobs("queued");
          for (const j of waiting) put({ ...j, status: "failed", error: RESTORED, finished_at: now });
          this.db.putSetting(RESTORE_HOLD, undefined);
          if (waiting.length) this.o.log?.(`${waiting.length} job(s) waited in the restored index: not started, ask for them again where a take is missing`);
        }
        for (const r of touched) this.touchRequest(r);
      });
      this.recovered = true;
    } catch (e) {
      this.hold("database", e);
    }
  }

  private delivered(j: JobRecord, t: Pick<SpooledTake, "credits" | "credits_source" | "made_at"> | undefined): JobRecord {
    return {
      ...j, status: "storing", error: undefined, finished_at: t?.made_at ?? new Date().toISOString(),
      credits: t?.credits ?? j.estimated_credits, credits_source: t?.credits_source ?? "estimate",
    };
  }

  /**
   * Stops the queue. Calls still waiting for ElevenLabs are cut off and their jobs fail (booked, not
   * made again); takes being stored get up to `deadlineMs` to finish, what is left is stored at the
   * next start. Queued jobs wait for the next start.
   */
  async stop(deadlineMs = 5000) {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.wake);
    this.abort.abort();
    if (this.inFlight.size) await Promise.race([Promise.allSettled([...this.inFlight]), new Promise((r) => setTimeout(r, deadlineMs))]);
    const lost = await this.spool.flush(this.lib.store);
    if (lost) this.o.log?.(`${lost} paid take(s) could be stored nowhere and are lost: the server's disk and its storage both refused them`);
  }

  // ---- waiting out trouble ----

  status(): QueueStatus {
    const since = Math.min(...[...this.trouble.values()].map((t) => t.since));
    const now = Date.now();
    return {
      problems: [
        ...[...this.trouble.values()].map((t) => t.reason),
        ...(["music", "sfx"] as Lane[]).filter((l) => (this.limited[l]?.until ?? 0) > now)
          .map((l) => `ElevenLabs is busy or the plan's limit is reached: ${l === "music" ? "music" : "sounds"} wait a moment, then go on.`),
      ],
      since: Number.isFinite(since) ? new Date(since).toISOString() : undefined,
      queued: this.db.jobs("queued").length,
      running: this.running.music + this.running.sfx,
      unstored: this.pending().length,
    };
  }

  /** No new take is made because the result could not be kept (a rate limit does not count: that is only waiting). */
  get paused() { return this.trouble.size > 0; }

  private hold(what: Trouble, e: unknown) {
    const reason = what === "database"
      ? `The server cannot write its database (${(e as Error).message}). Its disk may be full.`
      : (e as Error).message;
    if (!this.trouble.has(what) && !this.probing) {
      this.o.log?.(`generation waits: ${reason}`);
      this.probes = 0;
      this.nextProbe = Date.now() + (this.o.probeMs ?? PROBE_MS);
    }
    this.trouble.set(what, { reason, since: this.trouble.get(what)?.since ?? Date.now() });
  }

  private over(what: Trouble) {
    if (this.trouble.delete(what)) this.o.log?.(`${what} works again: generation goes on`);
  }

  private tick() {
    if (this.stopped) return;
    if (this.trouble.size) this.track(this.probe());
    else {
      if (Date.now() >= this.nextStore) this.storePending();
      this.pump();
    }
  }

  /** Looks whether what holds the queue is over; what is waiting to be stored goes first then. */
  private async probe() {
    if (this.probing || Date.now() < this.nextProbe) return;
    this.probing = true;
    try {
      if (this.trouble.has("disk") && this.freeBytes() >= MIN_FREE_BYTES) this.over("disk");
      if (this.trouble.has("database")) {
        try {
          this.db.probe();
          this.writeUnsaved();
          this.over("database");
          if (!this.recovered) this.recover();
        } catch { /* not yet */ }
      }
      const t = this.trouble.get("storage");
      if (t && !this.trouble.has("database")) {
        try {
          await this.lib.store.put(PROBE_KEY, Buffer.from(`moodforge ${new Date().toISOString()}\n`), "text/plain");
          // A small write proves little: a finished take that waits has to get through as well
          // before the next one is bought.
          this.trouble.delete("storage");
          const first = this.pending()[0];
          if (first) await this.store(first);
          if (this.trouble.has("storage")) this.trouble.get("storage")!.since = t.since;
          else this.o.log?.("storage works again: generation goes on");
        } catch (e) { this.hold("storage", e); }
      }
    } finally {
      this.probing = false;
      this.nextProbe = Date.now() + Math.min(60_000, (this.o.probeMs ?? PROBE_MS) * 2 ** ++this.probes);
    }
    if (this.trouble.size || this.stopped) return;
    this.storePending();
    this.pump();
  }

  /** Writes an outcome; while the database refuses, it is kept and written later. */
  private save(write: () => void) {
    if (!this.unsaved.length) {
      try { return write(); } catch (e) {
        if (!isDbError(e)) throw e;
        this.hold("database", e);
      }
    }
    this.unsaved.push(write);
  }

  private writeUnsaved() {
    while (this.unsaved.length) {
      try { this.unsaved[0](); } catch (e) {
        if (CANNOT_WRITE.has(((e as { errcode?: number }).errcode ?? 13) & 0xff)) throw e;
        this.o.log?.(`an outcome could not be written and is dropped: ${(e as Error).message}`);
      }
      this.unsaved.shift();
    }
  }

  private freeBytes(): number {
    return this.o.freeBytes?.() ?? Number.POSITIVE_INFINITY;
  }

  private track(p: Promise<void>) {
    this.inFlight.add(p);
    void p.catch((e) => this.o.log?.(`queue: ${(e as Error).message}`)).finally(() => this.inFlight.delete(p));
  }

  // ---- requests ----

  /** What previews compare against; read once for many of them. */
  context(): MatchContext {
    const u = this.db.usage(month());
    return {
      library: this.db.assets({ status: "active" }),
      exposure: this.db.exposure(new Date(Date.now() - EXPOSURE_WINDOW_DAYS * 86_400_000).toISOString()),
      budget: { cap: this.cap, spent: u.spent, reserved: u.reserved },
    };
  }

  /**
   * Match and estimate without storing anything. With choices: the plan for the GM's pick.
   * `only`: one part of fight music, the opener or all but the opener.
   */
  preview(input: AssetRequestInput, choices?: RequestChoices, o: { only?: SpecPick } = {}, { library, exposure, budget }: MatchContext = this.context()): Preview {
    const specs = this.specs(input, o.only).map((spec) => ({
      spec,
      plan: planRequest(spec, library, { rates: this.o.rates, exposure, choice: choices?.[specKey(spec)] }),
    }));
    return { specs, estimated_credits: specs.reduce((s, x) => s + x.plan.estimated_credits, 0), budget };
  }

  /**
   * Create requests, reuse library matches and queue generation for the rest. `choices` is
   * the GM's pick from the offered matches; it is logged as accept/reject/generate, and an
   * accepted asset remembers the request text as an alias for later matching.
   * `firstTake` and `family_id`: for one more take of something that has takes already. The new
   * take is numbered after them, which gives it its own title and the prompt line that makes takes
   * differ, and it joins their family.
   */
  submit(input: AssetRequestInput, choices?: RequestChoices, o: { only?: SpecPick; firstTake?: number; family_id?: string } = {}): Submitted {
    return this.db.tx(() => this.order(input, choices, o));
  }

  /** Like submit, but once per request key: asked again, it returns the order made the first time. */
  submitOnce(key: string | undefined, input: AssetRequestInput, choices?: RequestChoices): Submitted {
    let made: Submitted | undefined;
    const { ref } = this.db.once(key, "request", () => (made = this.submit(input, choices)).group_id);
    if (made) return made;
    const requests = this.group(ref);
    return { group_id: ref, requests, estimated_credits: requests.reduce((n, r) => n + r.estimated_credits, 0) };
  }

  private order(input: AssetRequestInput, choices: RequestChoices | undefined, o: { only?: SpecPick; firstTake?: number; family_id?: string }): Submitted {
    const p = this.preview(input, choices, o);
    const cap = this.cap;
    if (cap > 0 && p.estimated_credits > 0) {
      const left = cap - p.budget.spent - p.budget.reserved;
      if (p.estimated_credits > left) throw new BudgetError(p.estimated_credits, left);
    }
    const now = new Date().toISOString();
    const group_id = newId();
    const family_id = o.family_id ?? newId();
    const out: RequestView[] = [];
    for (const { spec, plan } of p.specs) {
      const r: RequestRecord = {
        id: newId(),
        group_id,
        family_id,
        status: plan.generate > 0 ? "queued" : plan.reuse.length ? "matched" : "proposed",
        input,
        spec,
        matches: plan.matches.map((m) => ({ id: m.asset.id, score: m.score })),
        reused: plan.reuse,
        asset_ids: [...plan.reuse],
        estimated_credits: plan.estimated_credits,
        created_at: now,
        updated_at: now,
      };
      this.db.putRequest(r);
      this.logDecisions(r, plan, !!choices?.[specKey(spec)]);
      for (let i = 0; i < plan.generate; i++) this.db.putJob(this.makeJob(r, (o.firstTake ?? 0) + i, now));
      out.push(this.view(r.id)!);
    }
    // Not before the order is written, with everything it belongs to: a call must never outrun its record.
    this.db.afterCommit(() => this.pump());
    return { group_id, requests: out, estimated_credits: p.estimated_credits };
  }

  private specs(input: AssetRequestInput, only?: SpecPick): RequestSpec[] {
    const all = expandRequest(input, this.o.musicLengths?.());
    const rest = only ? all.filter((s) => (s.role === "opener") === (only === "opener")) : all;
    return rest.length ? rest : all;
  }

  /** Credits of one more take of a request (fight music without its opener), at today's lengths; no library lookup. */
  takeCredits(input: AssetRequestInput): number {
    return this.specs({ ...input, takes: 1 }, "no-opener").reduce((n, s) => n + estimateTakeCredits(s, this.o.rates), 0);
  }

  private logDecisions(r: RequestRecord, plan: RequestPlan, byGm: boolean) {
    const base = { request_id: r.id, kind: r.spec.kind, category: r.spec.category ?? null, request_text: r.spec.description };
    const score = (id: string) => plan.matches.find((m) => m.asset.id === id)?.score ?? null;
    for (const id of plan.reuse) {
      this.db.logDecision({ ...base, asset_id: id, score: score(id), decision: byGm ? "accept" : "auto" });
      if (byGm) this.lib.addAlias(id, r.spec.description);
    }
    if (byGm) for (const m of plan.matches) if (!plan.reuse.includes(m.asset.id)) this.db.logDecision({ ...base, asset_id: m.asset.id, score: m.score, decision: "reject" });
    if (plan.generate > 0) this.db.logDecision({ ...base, decision: "generate" });
  }

  /** Credits of a fight opener alone. */
  openerCredits(input: AssetRequestInput): number {
    return this.specs(input, "opener").filter((s) => s.role === "opener").reduce((n, s) => n + estimateTakeCredits(s, this.o.rates), 0);
  }

  /**
   * The line these orders were made for was changed: takes that still wait are made from it as it is
   * now, in place, so nothing is bought twice. Takes being made now keep the old text. Returns how
   * many were changed.
   */
  rewrite(groupId: string, input: AssetRequestInput): number {
    let n = 0;
    this.db.tx(() => {
      const specs = this.specs(input);
      for (const r of this.db.requestsInGroup(groupId)) {
        const spec = specs.find((s) => specKey(s) === specKey(r.spec));
        const waiting = this.db.jobsFor(r.id).filter((j) => j.status === "queued");
        if (!spec || !waiting.length) continue;
        // Number and, for music, length stay as ordered.
        const music = laneOf(spec) === "music";
        const next: RequestRecord = {
          ...r, input: { ...input, takes: r.input.takes, policy: r.input.policy },
          spec: { ...spec, takes: r.spec.takes, policy: r.spec.policy, ...(music ? { duration_s: r.spec.duration_s } : {}) },
        };
        for (const j of waiting) {
          const made = this.makeJob(next, j.take, j.created_at);
          next.estimated_credits += made.estimated_credits - j.estimated_credits;
          this.db.putJob({ ...made, id: j.id, attempts: j.attempts, not_before: j.not_before });
          n++;
        }
        this.db.putRequest(next);
      }
    });
    if (n) this.o.log?.(`${n} waiting job(s) take the changed description`);
    return n;
  }

  /**
   * Cancels the jobs of these request groups that have not started. Running ones finish: the call
   * to ElevenLabs is already made, stopping it would not save its credits.
   */
  cancel(groupIds: string[]): number {
    let n = 0;
    const now = new Date().toISOString();
    this.db.tx(() => {
      for (const g of new Set(groupIds)) {
        for (const r of this.db.requestsInGroup(g)) {
          for (const j of this.db.jobsFor(r.id)) {
            if (j.status !== "queued") continue;
            this.db.putJob({ ...j, status: "failed", error: CANCELLED, finished_at: now });
            n++;
          }
          this.touchRequest(r.id);
        }
      }
    });
    if (n) this.o.log?.(`cancelled ${n} queued job(s)`);
    this.tellIdle();
    return n;
  }

  /** Generate one more take for an existing request (e.g. after a thumbs down); once per request key. */
  addTake(requestId: string, key?: string): RequestView | undefined {
    if (!this.db.request(requestId)) return undefined;
    this.db.once(key, `take:${requestId}`, () => (this.oneMore(this.db.request(requestId)!), requestId));
    return this.view(requestId);
  }

  private oneMore(r: RequestRecord) {
    const cost = estimateTakeCredits(r.spec, this.o.rates);
    const cap = this.cap;
    if (cap > 0) {
      const u = this.db.usage(month());
      if (cost > cap - u.spent - u.reserved) throw new BudgetError(cost, cap - u.spent - u.reserved);
    }
    const take = this.db.jobsFor(r.id).length;
    this.db.putJob(this.makeJob(r, take, new Date().toISOString()));
    r.estimated_credits += cost;
    this.db.putRequest(this.withStatus(r));
    this.db.afterCommit(() => this.pump());
  }

  private makeJob(r: RequestRecord, take: number, now: string): JobRecord {
    const spec = r.spec;
    const prompt = generationPrompt(spec, take);
    const lane = laneOf(spec);
    const params =
      lane === "music"
        ? { prompt, length_ms: Math.round((spec.duration_s ?? 60) * 1000), force_instrumental: spec.vocals === "none" }
        : { text: prompt, duration_s: spec.duration_s, loop: spec.loop, prompt_influence: SFX_PROMPT_INFLUENCE };
    return {
      id: newId(),
      request_id: r.id,
      lane,
      take,
      status: "queued",
      attempts: 0,
      not_before: 0,
      provider: this.gen.provider,
      model: lane === "music" ? this.gen.musicModel : this.gen.sfxModel,
      params,
      estimated_credits: estimateTakeCredits(spec, this.o.rates),
      created_at: now,
    };
  }

  view(id: string): RequestView | undefined {
    const r = this.db.request(id);
    if (!r) return undefined;
    const jobs = this.db.jobsFor(id).map(({ id, take, status, attempts, error, credits, credits_source, asset_id, started_at, finished_at }) => ({
      id, take, status, attempts, error, credits, credits_source, asset_id, started_at, finished_at,
    }));
    const assets = r.asset_ids.map((a) => this.db.asset(a)).filter((a): a is Asset => !!a);
    return { ...r, jobs, assets };
  }

  group(groupId: string): RequestView[] {
    return this.db.requestsInGroup(groupId).map((r) => this.view(r.id)!);
  }

  /** Resolves when no job is queued or running (tests, shutdown). */
  whenIdle(): Promise<void> {
    if (this.idle()) return Promise.resolve();
    return new Promise((res) => this.idleWaiters.push(res));
  }

  private idle() {
    return this.running.music + this.running.sfx === 0 && this.db.jobs("queued").length === 0;
  }

  /** Starts what can be started. Never throws: it runs from timers. */
  pump() {
    if (this.stopped || !this.recovered || this.trouble.size || this.probing) return;
    try { this.startJobs(); } catch (e) {
      if (!isDbError(e)) { this.o.log?.(`queue: ${(e as Error).message}`); return; }
      this.hold("database", e);
    }
  }

  private startJobs() {
    const now = Date.now();
    for (const lane of ["music", "sfx"] as Lane[]) {
      const wait = this.limited[lane];
      if (wait && wait.until > now) { this.wakeIn(wait.until - now); continue; }
      // After "too many requests" one call goes first; the others follow when it is answered.
      const limit = wait ? 1 : lane === "music" ? this.o.musicConcurrency : this.o.sfxConcurrency;
      while (this.running[lane] < limit) {
        const job = this.db.nextJob(lane, now);
        if (!job) break;
        if (this.overBudget(job)) continue;
        if (this.freeBytes() < MIN_FREE_BYTES) return this.hold("disk", new Error("The server's disk is almost full: no new sound is made, because it could not be kept. Make room on the server."));
        // Marked running synchronously, so the next loop pass cannot pick it again.
        const started = { ...job, status: "running" as const, attempts: job.attempts + 1, started_at: new Date().toISOString() };
        this.db.tx(() => {
          this.db.putJob(started);
          this.touchRequest(job.request_id);
        });
        this.running[lane]++;
        const run = this.run(started).catch((e) => this.o.log?.(`job ${job.id}: ${(e as Error).message}`)).finally(() => {
          this.running[lane]--;
          if (this.stopped) return;
          this.pump();
          this.tellIdle();
        });
        this.track(run);
      }
    }
    // The pass itself can end the last waiting jobs (held back by the budget) without running any.
    this.tellIdle();
  }

  private tellIdle() {
    if (this.idleWaiters.length && this.idle()) for (const w of this.idleWaiters.splice(0)) w();
  }

  private wakeIn(ms: number) {
    clearTimeout(this.wake);
    this.wake = setTimeout(() => this.pump(), ms + 1);
    this.wake.unref();
  }

  /**
   * The cap is checked again right before each call to the provider, not only when a request is
   * accepted: estimates can be low, and the cap can be lowered while jobs wait. A job that would
   * pass it is not generated; it fails with a message and can be asked for again later.
   */
  private overBudget(job: JobRecord): boolean {
    const cap = this.cap;
    if (cap <= 0) return false;
    const spent = this.db.usage(month()).spent;
    const inFlight = this.db.jobs("running").reduce((n, j) => n + j.estimated_credits, 0);
    if (spent + inFlight + job.estimated_credits <= cap) return false;
    const error = `Not generated: the monthly credit budget is used up (${spent} of ${cap} credits spent, about ${job.estimated_credits} more needed).`;
    this.db.putJob({ ...job, status: "failed", error, finished_at: new Date().toISOString() });
    this.touchRequest(job.request_id);
    this.o.log?.(`job ${job.id} held back: ${error}`);
    return true;
  }

  private async run(job: JobRecord) {
    const r = this.db.request(job.request_id);
    if (!r) return;
    const t0 = Date.now();
    let res: GenerateResult;
    try {
      res =
        job.lane === "music"
          ? await this.gen.music(job.params as never, this.abort.signal)
          : await this.gen.sfx(job.params as never, this.abort.signal);
    } catch (e) {
      return this.notDelivered(job, e);
    }
    delete this.limited[job.lane];
    const t: SpooledTake = {
      job_id: job.id, request_id: r.id, family_id: r.family_id, take: job.take, spec: r.spec,
      provider: job.provider, model: job.model, params: job.params, format: res.format,
      credits: res.credits ?? job.estimated_credits, credits_source: res.credits !== undefined ? "provider" : "estimate",
      trace_id: res.trace_id, generation_ms: Date.now() - t0, made_at: new Date().toISOString(),
    };
    const memoryOnly = await this.spool.put(t, res.audio);
    if (memoryOnly) this.o.log?.(`job ${job.id}: the finished take is only in memory (${memoryOnly})`);
    // Booked now, whatever becomes of the file.
    this.save(() => this.db.tx(() => { this.db.putJob(this.delivered(job, t)); this.touchRequest(r.id); }));
    if (!this.trouble.has("database")) await this.store(job.id);
  }

  private pending() { return this.spool.jobs().filter((j) => !this.storing.has(j)); }

  /** Takes left in the spool, one after the other. */
  private storePending() {
    this.nextStore = Date.now() + RETRY_STORE_MS;
    if (!this.recovered || this.trouble.has("storage") || this.trouble.has("database")) return;
    const jobs = this.pending();
    if (!jobs.length) return;
    this.track((async () => {
      for (const j of jobs) if (!this.stopped && !this.trouble.has("storage") && !this.trouble.has("database")) await this.store(j);
    })());
  }

  /** Brings a finished take from the spool into storage and index. On failure it stays there. */
  private async store(id: string) {
    if (this.storing.has(id)) return;
    this.storing.add(id);
    try {
      const t = this.spool.info(id) ?? this.describe(id);
      if (!t) { this.o.log?.(`spool: ${id} has no description and no job; left where it is`); return; }
      const job = this.db.job(id);
      if (job?.status !== "done") {
        const { spec } = t;
        const { asset } = await this.lib.ingest(await this.spool.audio(id), t.format, {
          kind: spec.kind,
          source: "generated",
          // A further take asked for alone is take 0 of its own request: numbered past the takes the library has.
          title: freeAssetTitle(spec, t.take, this.db.assets({ kind: spec.kind }).map((a) => a.title)),
          description: spec.description,
          tags: spec.tags,
          vocals: spec.kind === "music" || spec.kind === "stinger" ? spec.vocals : undefined,
          category: spec.category,
          moods: spec.mood ? [spec.mood] : undefined,
          intensity: spec.intensity,
          loop: spec.loop || undefined,
          role: spec.role,
          family_id: t.family_id,
          provenance: {
            provider: t.provider, model: t.model, params: t.params, job_id: id, request_id: t.request_id,
            credits: t.credits, credits_source: t.credits_source, trace_id: t.trace_id,
            generation_ms: t.generation_ms, rights: "elevenlabs",
          },
        });
        // Without a job (an index restored from before it): the take is in the library all the same.
        this.db.tx(() => {
          const now = this.db.job(id);
          if (now) this.db.putJob({ ...this.delivered(now, t), status: "done", asset_id: asset.id, maybe_charged: undefined });
          const r = this.db.request(t.request_id);
          if (!r) return;
          if (!r.asset_ids.includes(asset.id)) r.asset_ids.push(asset.id);
          this.db.putRequest(this.withStatus(r));
        });
        this.o.log?.(`job ${id} ${spec.kind} take ${t.take} done in ${(t.generation_ms / 1000).toFixed(1)} s, ${t.credits} credits`);
      }
      await this.spool.remove(id);
    } catch (e) {
      const why = (e as Error).message;
      if (e instanceof StorageError) this.hold("storage", e);
      if (isDbError(e)) this.hold("database", e);
      this.o.log?.(`job ${id} is made, but storing it failed: ${why}`);
      const error = `Made and paid for, but not stored yet: ${why} The server keeps the file and tries again by itself.`;
      this.save(() => this.db.tx(() => {
        const j = this.db.job(id);
        if (!j || j.status !== "storing") return;
        this.db.putJob({ ...j, error });
        this.touchRequest(j.request_id);
      }));
    } finally {
      this.storing.delete(id);
    }
  }

  /** What a spooled take is, from its job, when its own description is missing. */
  private describe(id: string): SpooledTake | undefined {
    const job = this.db.job(id);
    const r = job && this.db.request(job.request_id);
    if (!job || !r) return undefined;
    return {
      job_id: id, request_id: r.id, family_id: r.family_id, take: job.take, spec: r.spec, provider: job.provider, model: job.model, params: job.params,
      format: "mp3", credits: job.credits ?? job.estimated_credits, credits_source: job.credits_source ?? "estimate",
      generation_ms: 0, made_at: job.finished_at ?? new Date().toISOString(),
    };
  }

  /** The provider did not deliver: wait and try again, or fail with what the GM needs to know. */
  private notDelivered(job: JobRecord, e: unknown) {
    const err = e instanceof GenerationError ? e : new GenerationError((e as Error).message, false, undefined, { maybeCharged: true });
    const end = (j: JobRecord, error: string, maybe = false): JobRecord => ({
      ...j, status: "failed", error, finished_at: new Date().toISOString(),
      ...(maybe ? { credits: j.estimated_credits, credits_source: "estimate" as const, maybe_charged: true } : {}),
    });
    const put = (...jobs: JobRecord[]) => this.save(() => this.db.tx(() => {
      for (const j of jobs) this.db.putJob(j);
      for (const r of new Set(jobs.map((j) => j.request_id))) this.touchRequest(r);
    }));
    // Cut off by a stop: the call was made and may have been charged. Not made again on its own.
    if (this.stopped) return put(end(job, INTERRUPTED, true));

    if (err.status === 429 && err.retry) return this.rateLimited(job, err, put, end);
    delete this.limited[job.lane];
    if (err.quota) {
      // Whatever costs as much as this one would be refused as well.
      const waiting = this.waiting().filter((j) => j.estimated_credits >= job.estimated_credits);
      this.o.log?.(`job ${job.id} failed: ${err.message}${waiting.length ? ` ${waiting.length} waiting job(s) that need as much are not tried.` : ""}`);
      return put(end(job, err.message), ...waiting.map((j) => end(j, err.message)));
    }
    if (err.retry && job.attempts < (this.o.maxAttempts ?? 3)) {
      const wait = (this.o.backoffMs ?? defaultBackoff)(job.attempts, err.status);
      put({ ...job, status: "queued", not_before: Date.now() + wait, error: err.message });
      this.o.log?.(`job ${job.id} retry in ${Math.round(wait / 1000)} s: ${err.message}`);
      return this.wakeIn(wait);
    }
    put(end(job, err.message, err.maybeCharged));
    this.o.log?.(`job ${job.id} failed: ${err.message}`);
  }

  /** Jobs that wait, of one lane or of both; none when the database cannot say. */
  private waiting(lane?: Lane): JobRecord[] {
    try { return this.db.jobs("queued").filter((j) => !lane || j.lane === lane); } catch { return []; }
  }

  /**
   * "Too many requests" concerns the account, not this job: the whole lane waits, and the try does
   * not count. Otherwise a short busy spell would use up the tries of every job in the queue.
   */
  private rateLimited(job: JobRecord, err: GenerationError, put: (...j: JobRecord[]) => void, end: (j: JobRecord, error: string) => JobRecord) {
    const now = Date.now();
    let l = this.limited[job.lane];
    // An old limit nobody ran into since is over; this is a new one.
    if (!l || now - l.until > 2 * 60_000) l = { since: now, until: 0, n: 0 };
    if (now - l.since >= (this.o.giveUpMs ?? GIVE_UP_MS)) {
      delete this.limited[job.lane];
      const minutes = Math.round((now - l.since) / 60_000);
      const error = `Not generated: ElevenLabs refused every call for ${minutes} minutes because of too many requests. Nothing was charged. Check whether the account is used elsewhere, then generate again.`;
      const all = [job, ...this.waiting(job.lane)];
      this.o.log?.(`${all.length} ${job.lane} job(s) given up: ${error}`);
      return put(...all.map((j) => end(j, error)));
    }
    if (l.until <= now) {
      l.n++;
      l.until = now + Math.min(GIVE_UP_MS, err.retryAfterMs ?? (this.o.backoffMs ?? defaultBackoff)(l.n, 429));
      this.o.log?.(`${job.lane} waits ${Math.round((l.until - now) / 1000)} s: ${err.message}`);
    } else if (err.retryAfterMs) l.until = Math.max(l.until, now + Math.min(GIVE_UP_MS, err.retryAfterMs));
    this.limited[job.lane] = l;
    put({ ...job, status: "queued", attempts: job.attempts - 1, error: err.message });
    this.wakeIn(l.until - now);
  }

  private touchRequest(id: string) {
    const r = this.db.request(id);
    if (r) this.db.putRequest(this.withStatus(r));
  }

  private withStatus(r: RequestRecord): RequestRecord {
    const jobs = this.db.jobsFor(r.id);
    let status: RequestStatus;
    let error: string | undefined;
    const failed = jobs.filter((j) => j.status === "failed");
    if (!jobs.length) status = r.asset_ids.length ? "matched" : "proposed";
    else if (jobs.some((j) => j.status === "running" || j.status === "storing")) status = "generating";
    else if (jobs.some((j) => j.status === "queued")) status = jobs.some((j) => j.status === "done") ? "generating" : "queued";
    else if (failed.length === jobs.length && !r.reused.length) status = "failed";
    else status = "ready";
    if (failed.length) error = `${failed.length} of ${jobs.length} take(s) failed: ${failed[failed.length - 1].error}`;
    else error = jobs.find((j) => j.status === "storing")?.error;
    return { ...r, status, error, updated_at: new Date().toISOString() };
  }
}

function defaultBackoff(attempt: number, status?: number): number {
  // Too many requests: the lane waits, 5 s to a minute. Others were never sent: the network is down.
  if (status === 429) return Math.min(60_000, 5000 * 2 ** (attempt - 1));
  return [5000, 20000, 60000][Math.min(attempt - 1, 2)];
}

