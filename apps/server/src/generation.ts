// Requests and the generation queue: match before generate, a persistent job queue with
// a music lane (Creator plan: 2 concurrent music generations) and a sound-effects lane,
// retries for rate limits and provider errors, credit tracking and a monthly budget cap.

import {
  expandRequest, generationPrompt, planRequest, estimateTakeCredits, newId, specKey,
  type Asset, type AssetRequestInput, type CreditRates, type MusicLengths, type RequestChoices, type RequestSpec, type RequestPlan,
} from "@moodforge/domain";
import type { Db, JobRecord, Lane, RequestRecord, RequestStatus } from "./db";
import { GenerationError, type AudioGenerator } from "./elevenlabs";
import type { LibraryService } from "./library";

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
  log?: (msg: string) => void;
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

export interface Preview {
  specs: { spec: RequestSpec; plan: RequestPlan }[];
  estimated_credits: number;
  budget: { cap: number; spent: number; reserved: number };
}

/** Plays in this window count towards exposure (wear-out of music across evenings). */
export const EXPOSURE_WINDOW_DAYS = 120;

/** Error text of a job whose call to the provider was cut off by a restart. */
export const INTERRUPTED = "Interrupted by a server restart while it was being made. ElevenLabs may have charged it, so it is not made again on its own (booked at its estimate): generate it again if it is missing.";

/** Error text of a job cancelled before it started. */
export const CANCELLED = "Cancelled before it was generated.";

const laneOf = (s: RequestSpec): Lane => (s.kind === "music" || s.kind === "stinger" ? "music" : "sfx");
const month = (d = new Date()) => d.toISOString().slice(0, 7);

export class GenerationService {
  private running: Record<Lane, number> = { music: 0, sfx: 0 };
  private timer?: NodeJS.Timeout;
  private stopped = true;
  private readonly abort = new AbortController();
  /** Jobs being run now, to wait for on shutdown. */
  private inFlight = new Set<Promise<void>>();
  private idleWaiters: (() => void)[] = [];

  constructor(
    private readonly db: Db,
    private readonly lib: LibraryService,
    private readonly gen: AudioGenerator,
    private readonly o: GenerationOptions,
  ) {}

  private get cap(): number {
    const b = this.o.budgetCreditsMonth;
    return typeof b === "function" ? b() : b;
  }

  start() {
    const cut = this.db.failInterrupted(INTERRUPTED);
    for (const j of cut) this.touchRequest(j.request_id);
    if (cut.length) this.o.log?.(`${cut.length} job(s) were interrupted by the last stop: not made again, booked at their estimate`);
    this.stopped = false;
    this.timer = setInterval(() => this.pump(), 1000);
    this.timer.unref();
    this.pump();
  }

  /**
   * Stops the queue. Calls still waiting for ElevenLabs are cut off and their jobs fail (booked, not
   * made again); takes being stored get up to `deadlineMs` to finish. Queued jobs wait for the next start.
   */
  async stop(deadlineMs = 8000) {
    this.stopped = true;
    clearInterval(this.timer);
    // Calls still waiting for ElevenLabs are cut off (they are failed and booked, see run());
    // takes that came back and are being stored get time to finish, so they are not lost.
    this.abort.abort();
    if (this.inFlight.size) await Promise.race([Promise.allSettled([...this.inFlight]), new Promise((r) => setTimeout(r, deadlineMs))]);
  }


  /**
   * Match and estimate without storing anything. With choices: the plan for the GM's pick.
   * `withoutOpener`: fight music without its opener (one more take of the fight music itself).
   */
  preview(input: AssetRequestInput, choices?: RequestChoices, o: { withoutOpener?: boolean } = {}): Preview {
    const library = this.db.assets({ status: "active" });
    const exposure = this.db.exposure(new Date(Date.now() - EXPOSURE_WINDOW_DAYS * 86_400_000).toISOString());
    const specs = this.specs(input, o).map((spec) => ({
      spec,
      plan: planRequest(spec, library, { rates: this.o.rates, exposure, choice: choices?.[specKey(spec)] }),
    }));
    const u = this.db.usage(month());
    return {
      specs,
      estimated_credits: specs.reduce((s, x) => s + x.plan.estimated_credits, 0),
      budget: { cap: this.cap, spent: u.spent, reserved: u.reserved },
    };
  }

  /**
   * Create requests, reuse library matches and queue generation for the rest. `choices` is
   * the GM's pick from the offered matches; it is logged as accept/reject/generate, and an
   * accepted asset remembers the request text as an alias for later matching.
   * `firstTake` and `family_id`: for one more take of something that has takes already. The new
   * take is numbered after them, which gives it its own title and the prompt line that makes takes
   * differ, and it joins their family.
   */
  submit(input: AssetRequestInput, choices?: RequestChoices, o: { withoutOpener?: boolean; firstTake?: number; family_id?: string } = {}): { group_id: string; requests: RequestView[]; estimated_credits: number } {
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
    this.pump();
    return { group_id, requests: out, estimated_credits: p.estimated_credits };
  }

  private specs(input: AssetRequestInput, o: { withoutOpener?: boolean } = {}): RequestSpec[] {
    const all = expandRequest(input, this.o.musicLengths?.());
    const rest = o.withoutOpener ? all.filter((s) => s.role !== "opener") : all;
    return rest.length ? rest : all;
  }

  /** Credits of one more take of a request (fight music without its opener), at today's lengths; no library lookup. */
  takeCredits(input: AssetRequestInput): number {
    return this.specs({ ...input, takes: 1 }, { withoutOpener: true }).reduce((n, s) => n + estimateTakeCredits(s, this.o.rates), 0);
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

  /**
   * Cancels the jobs of these request groups that have not started. Running ones finish: the call
   * to ElevenLabs is already made, stopping it would not save its credits.
   */
  cancel(groupIds: string[]): number {
    let n = 0;
    const now = new Date().toISOString();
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
    if (n) this.o.log?.(`cancelled ${n} queued job(s)`);
    if (this.idle()) for (const w of this.idleWaiters.splice(0)) w();
    return n;
  }

  /** Generate one more take for an existing request (e.g. after a thumbs down). */
  addTake(requestId: string): RequestView | undefined {
    const r = this.db.request(requestId);
    if (!r) return undefined;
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
    this.pump();
    return this.view(r.id);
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

  pump() {
    if (this.stopped) return;
    const now = Date.now();
    for (const lane of ["music", "sfx"] as Lane[]) {
      const limit = lane === "music" ? this.o.musicConcurrency : this.o.sfxConcurrency;
      while (this.running[lane] < limit) {
        const job = this.db.nextJob(lane, now);
        if (!job) break;
        if (this.overBudget(job)) continue;
        // Marked running synchronously, so the next loop pass cannot pick it again.
        const started = { ...job, status: "running" as const, attempts: job.attempts + 1, started_at: new Date().toISOString() };
        this.db.putJob(started);
        this.touchRequest(job.request_id);
        this.running[lane]++;
        const run = this.run(started);
        this.inFlight.add(run);
        void run.finally(() => {
          this.inFlight.delete(run);
          this.running[lane]--;
          if (this.stopped) return;
          this.pump();
          if (this.idle()) for (const w of this.idleWaiters.splice(0)) w();
        });
      }
    }
    // The pass itself can end the last waiting jobs (held back by the budget) without running any.
    if (this.idle()) for (const w of this.idleWaiters.splice(0)) w();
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
    /** Credits of a generation the provider delivered: booked even if storing it fails. */
    let delivered: { credits: number; source: "provider" | "estimate" } | undefined;
    try {
      const res =
        job.lane === "music"
          ? await this.gen.music(job.params as never, this.abort.signal)
          : await this.gen.sfx(job.params as never, this.abort.signal);
      const credits = res.credits ?? job.estimated_credits;
      delivered = { credits, source: res.credits !== undefined ? "provider" : "estimate" };
      const spec = r.spec;
      const { asset } = await this.lib.ingest(res.audio, res.format, {
        kind: spec.kind,
        source: "generated",
        title: titleFor(spec, job.take),
        description: spec.description,
        tags: spec.tags,
        vocals: spec.kind === "music" || spec.kind === "stinger" ? spec.vocals : undefined,
        category: spec.category,
        moods: spec.mood ? [spec.mood] : undefined,
        intensity: spec.intensity,
        loop: spec.loop || undefined,
        role: spec.role,
        family_id: r.family_id,
        provenance: {
          provider: job.provider, model: job.model, params: job.params, job_id: job.id, request_id: r.id,
          credits, credits_source: res.credits !== undefined ? "provider" : "estimate", trace_id: res.trace_id,
          generation_ms: Date.now() - t0, rights: "elevenlabs",
        },
      });
      this.db.putJob({
        ...job, status: "done", asset_id: asset.id, credits, credits_source: res.credits !== undefined ? "provider" : "estimate",
        finished_at: new Date().toISOString(), error: undefined,
      });
      const cur = this.db.request(r.id)!;
      if (!cur.asset_ids.includes(asset.id)) cur.asset_ids.push(asset.id);
      this.db.putRequest(this.withStatus(cur));
      this.o.log?.(`job ${job.id} ${spec.kind} take ${job.take} done in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${credits} credits`);
    } catch (e) {
      if (delivered) {
        // Paid for, but not stored (disk full, storage unreachable). Generating it again would pay again.
        const error = `Generated, but storing it failed: ${(e as Error).message}`;
        this.db.putJob({ ...job, status: "failed", error, credits: delivered.credits, credits_source: delivered.source, finished_at: new Date().toISOString() });
        this.o.log?.(`job ${job.id} ${error}`);
        this.touchRequest(r.id);
        return;
      }
      if (this.stopped) {
        // Cut off by a stop: the call was made and may have been charged. Not made again on its own.
        this.db.putJob({ ...job, status: "failed", error: INTERRUPTED, credits: job.estimated_credits, credits_source: "estimate", finished_at: new Date().toISOString() });
        this.touchRequest(r.id);
        return;
      }
      const err = e instanceof GenerationError ? e : new GenerationError((e as Error).message, false);
      const max = this.o.maxAttempts ?? 3;
      if (err.retry && job.attempts < max) {
        const wait = (this.o.backoffMs ?? defaultBackoff)(job.attempts, err.status);
        this.db.putJob({ ...job, status: "queued", not_before: Date.now() + wait, error: err.message });
        this.o.log?.(`job ${job.id} retry in ${Math.round(wait / 1000)} s: ${err.message}`);
      } else {
        this.db.putJob({ ...job, status: "failed", error: err.message, finished_at: new Date().toISOString() });
        this.o.log?.(`job ${job.id} failed: ${err.message}`);
      }
      this.touchRequest(r.id);
    }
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
    else if (jobs.some((j) => j.status === "running")) status = "generating";
    else if (jobs.some((j) => j.status === "queued")) status = jobs.some((j) => j.status === "done") ? "generating" : "queued";
    else if (failed.length === jobs.length && !r.reused.length) status = "failed";
    else status = "ready";
    if (failed.length) error = `${failed.length} of ${jobs.length} take(s) failed: ${failed[failed.length - 1].error}`;
    return { ...r, status, error, updated_at: new Date().toISOString() };
  }
}

function defaultBackoff(attempt: number, status?: number): number {
  // Concurrency limit: the other jobs finish within seconds. Other errors: back off harder.
  if (status === 429) return 3000 * attempt;
  return [5000, 20000, 60000][Math.min(attempt - 1, 2)];
}

function titleFor(spec: RequestSpec, take: number): string {
  const base = spec.description.length > 48 ? `${spec.description.slice(0, 47).trimEnd()}…` : spec.description;
  const role = spec.role === "opener" ? " (fight opener)" : spec.role === "bed" ? " (fight)" : spec.kind === "stinger" ? " (stinger)" : "";
  return `${base}${role}${take > 0 ? ` #${take + 1}` : ""}`;
}
