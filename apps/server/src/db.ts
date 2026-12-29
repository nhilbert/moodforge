// SQLite library index, requests, generation jobs and usage (docs/architecture.md, "Backend").
// node:sqlite (built into Node 22) keeps the server free of native modules.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { AdventurePlan, AdventureSetting, Asset, AssetRequestInput, RequestSpec } from "@moodforge/domain";

export type RequestStatus = "matched" | "queued" | "generating" | "ready" | "failed" | "proposed";
export type JobStatus = "queued" | "running" | "done" | "failed";
export type Lane = "music" | "sfx";

export interface RequestRecord {
  id: string;
  /** Requests expanded from one input share a group (fight: opener + bed). */
  group_id: string;
  family_id: string;
  status: RequestStatus;
  input: AssetRequestInput;
  spec: RequestSpec;
  matches: { id: string; score: number }[];
  reused: string[];
  asset_ids: string[];
  estimated_credits: number;
  error?: string;
  created_at: string;
  updated_at: string;
}

export interface AdventureRecord {
  id: string;
  name: string;
  setting: AdventureSetting;
  /** Uploaded text, never in the repository: published adventures are copyrighted. */
  /** "hand": scenes built by hand in the Scenes tab, kept here so they are in step across devices; no text, no plan. */
  source: { filename: string; kind: "pdf" | "text" | "hand"; pages: string[]; chars: number };
  planning: { status: "idle" | "running" | "failed"; started_at?: string; error?: string; chars?: number; places?: number; /** The GM stopped the last run. */ stopped?: boolean };
  plan: AdventurePlan | null;
  /** The plan before the last planning, to go back to; after going back, the newer one. */
  previous_plan?: AdventurePlan;
  created_at: string;
  updated_at: string;
}

export interface JobRecord {
  id: string;
  request_id: string;
  lane: Lane;
  take: number;
  status: JobStatus;
  attempts: number;
  not_before: number;
  provider: string;
  model: string;
  params: Record<string, unknown>;
  estimated_credits: number;
  credits?: number;
  credits_source?: "provider" | "estimate";
  asset_id?: string;
  error?: string;
  created_at: string;
  started_at?: string;
  finished_at?: string;
}

export interface DecisionRecord {
  id: number;
  at: string;
  request_id?: string | null;
  kind: string;
  category?: string | null;
  request_text: string;
  asset_id?: string | null;
  score?: number | null;
  decision: "accept" | "reject" | "generate" | "auto";
}

export class Db {
  readonly sql: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.sql = new DatabaseSync(path);
    this.sql.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY, sha256 TEXT UNIQUE, kind TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS requests_group ON requests(group_id);
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, request_id TEXT NOT NULL, lane TEXT NOT NULL, status TEXT NOT NULL,
        not_before INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, finished_at TEXT,
        estimated_credits INTEGER NOT NULL DEFAULT 0, credits INTEGER, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, lane, created_at);
      CREATE INDEX IF NOT EXISTS jobs_request ON jobs(request_id);
      CREATE TABLE IF NOT EXISTS adventures (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL);
      -- Every reuse decision: the labelled pairs that can calibrate the match threshold later.
      CREATE TABLE IF NOT EXISTS decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, request_id TEXT, kind TEXT NOT NULL,
        category TEXT, request_text TEXT NOT NULL, asset_id TEXT, score REAL,
        decision TEXT NOT NULL CHECK (decision IN ('accept', 'reject', 'generate', 'auto')));
      -- One row per asset and session it played in: exposure across evenings.
      CREATE TABLE IF NOT EXISTS plays (
        asset_id TEXT NOT NULL, session_id TEXT NOT NULL, at TEXT NOT NULL,
        PRIMARY KEY (asset_id, session_id));
      -- Settings changed in the app (settings page); environment values are the defaults.
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      -- One row per answer from the planner's model (plan attempts, music prompts, mood batches): its cost.
      CREATE TABLE IF NOT EXISTS llm_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, purpose TEXT NOT NULL, model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, usd REAL NOT NULL);
    `);
  }

  close() {
    this.sql.close();
  }

  // ---- settings ----

  setting<T>(key: string): T | undefined {
    const r = this.sql.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : undefined;
  }

  putSetting(key: string, value: unknown) {
    if (value === undefined) this.sql.prepare(`DELETE FROM settings WHERE key = ?`).run(key);
    else this.sql.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, JSON.stringify(value));
  }

  // ---- assets ----

  putAsset(a: Asset) {
    this.sql
      .prepare(`INSERT INTO assets (id, sha256, kind, status, created_at, data) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET status = excluded.status, kind = excluded.kind, data = excluded.data`)
      .run(a.id, a.sha256 ?? null, a.kind, a.status, a.created_at, JSON.stringify(a));
  }

  asset(id: string): Asset | undefined {
    const r = this.sql.prepare(`SELECT data FROM assets WHERE id = ?`).get(id) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as Asset) : undefined;
  }

  assetBySha(sha: string): Asset | undefined {
    const r = this.sql.prepare(`SELECT data FROM assets WHERE sha256 = ?`).get(sha) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as Asset) : undefined;
  }

  assets(filter: { kind?: string; status?: string } = {}): Asset[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.kind) (where.push("kind = ?"), args.push(filter.kind));
    if (filter.status) (where.push("status = ?"), args.push(filter.status));
    const q = `SELECT data FROM assets ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at, rowid`;
    return (this.sql.prepare(q).all(...args) as { data: string }[]).map((r) => JSON.parse(r.data) as Asset);
  }

  // ---- requests ----

  putRequest(r: RequestRecord) {
    this.sql
      .prepare(`INSERT INTO requests (id, group_id, status, created_at, data) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data`)
      .run(r.id, r.group_id, r.status, r.created_at, JSON.stringify(r));
  }

  request(id: string): RequestRecord | undefined {
    const r = this.sql.prepare(`SELECT data FROM requests WHERE id = ?`).get(id) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as RequestRecord) : undefined;
  }

  requestsInGroup(group: string): RequestRecord[] {
    return (this.sql.prepare(`SELECT data FROM requests WHERE group_id = ? ORDER BY created_at, rowid`).all(group) as { data: string }[]).map(
      (r) => JSON.parse(r.data) as RequestRecord,
    );
  }

  recentRequests(limit = 50): RequestRecord[] {
    return (this.sql.prepare(`SELECT data FROM requests ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(limit) as { data: string }[]).map(
      (r) => JSON.parse(r.data) as RequestRecord,
    );
  }

  // ---- jobs ----

  putJob(j: JobRecord) {
    this.sql
      .prepare(`INSERT INTO jobs (id, request_id, lane, status, not_before, created_at, finished_at, estimated_credits, credits, data)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET status = excluded.status, not_before = excluded.not_before,
                  finished_at = excluded.finished_at, credits = excluded.credits, data = excluded.data`)
      .run(j.id, j.request_id, j.lane, j.status, j.not_before, j.created_at, j.finished_at ?? null, j.estimated_credits, j.credits ?? null, JSON.stringify(j));
  }

  job(id: string): JobRecord | undefined {
    const r = this.sql.prepare(`SELECT data FROM jobs WHERE id = ?`).get(id) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as JobRecord) : undefined;
  }

  jobsFor(requestId: string): JobRecord[] {
    return (this.sql.prepare(`SELECT data FROM jobs WHERE request_id = ? ORDER BY created_at, rowid`).all(requestId) as { data: string }[]).map(
      (r) => JSON.parse(r.data) as JobRecord,
    );
  }

  jobs(status?: JobStatus): JobRecord[] {
    const rows = status
      ? this.sql.prepare(`SELECT data FROM jobs WHERE status = ? ORDER BY created_at, rowid`).all(status)
      : this.sql.prepare(`SELECT data FROM jobs ORDER BY created_at DESC, rowid DESC LIMIT 200`).all();
    return (rows as { data: string }[]).map((r) => JSON.parse(r.data) as JobRecord);
  }

  /** Next runnable job in a lane, oldest first. */
  nextJob(lane: Lane, now: number): JobRecord | undefined {
    const r = this.sql
      .prepare(`SELECT data FROM jobs WHERE status = 'queued' AND lane = ? AND not_before <= ? ORDER BY created_at, rowid LIMIT 1`)
      .get(lane, now) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as JobRecord) : undefined;
  }

  /**
   * Jobs a stopped process left running. Their call to the provider was made and may have been
   * charged, so they are not run again on their own: they fail with that note and are booked at
   * their estimate (the monthly cap errs on the safe side). The request shows them as failed; the
   * GM asks again if the take is missing.
   */
  failInterrupted(error: string): JobRecord[] {
    const running = this.jobs("running");
    const now = new Date().toISOString();
    for (const j of running) this.putJob({ ...j, status: "failed", error, credits: j.estimated_credits, credits_source: "estimate", finished_at: now });
    return running;
  }

  // ---- adventures ----

  putAdventure(a: AdventureRecord) {
    this.sql
      .prepare(`INSERT INTO adventures (id, created_at, updated_at, data) VALUES (?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, data = excluded.data`)
      .run(a.id, a.created_at, a.updated_at, JSON.stringify(a));
  }

  adventure(id: string): AdventureRecord | undefined {
    const r = this.sql.prepare(`SELECT data FROM adventures WHERE id = ?`).get(id) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as AdventureRecord) : undefined;
  }

  adventures(): AdventureRecord[] {
    return (this.sql.prepare(`SELECT data FROM adventures ORDER BY updated_at DESC`).all() as { data: string }[]).map(
      (r) => JSON.parse(r.data) as AdventureRecord,
    );
  }

  // ---- decisions and plays ----

  logDecision(d: Omit<DecisionRecord, "id" | "at"> & { at?: string }) {
    this.sql
      .prepare(`INSERT INTO decisions (at, request_id, kind, category, request_text, asset_id, score, decision) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(d.at ?? new Date().toISOString(), d.request_id ?? null, d.kind, d.category ?? null, d.request_text, d.asset_id ?? null, d.score ?? null, d.decision);
  }

  decisions(limit = 500): DecisionRecord[] {
    return this.sql.prepare(`SELECT * FROM decisions ORDER BY id DESC LIMIT ?`).all(limit) as unknown as DecisionRecord[];
  }

  /** Records that an asset played in a session; repeated reports of the same pair count once. */
  logPlay(assetId: string, sessionId: string, at: string): boolean {
    const r = this.sql.prepare(`INSERT OR IGNORE INTO plays (asset_id, session_id, at) VALUES (?, ?, ?)`).run(assetId, sessionId, at);
    return Number(r.changes) > 0;
  }

  /** Sessions each asset played in since a date. */
  exposure(sinceIso: string): Map<string, number> {
    const rows = this.sql.prepare(`SELECT asset_id, COUNT(*) AS n FROM plays WHERE at >= ? GROUP BY asset_id`).all(sinceIso) as { asset_id: string; n: number }[];
    return new Map(rows.map((r) => [r.asset_id, Number(r.n)]));
  }

  // ---- usage ----

  logLlm(u: { purpose: string; model: string; input_tokens: number; output_tokens: number; usd: number }) {
    this.sql.prepare(`INSERT INTO llm_usage (at, purpose, model, input_tokens, output_tokens, usd) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(new Date().toISOString(), u.purpose, u.model, u.input_tokens, u.output_tokens, u.usd);
  }

  /** US dollars the planner's model cost in a month (YYYY-MM), every answer counted. */
  llmSpent(month: string): number {
    const r = this.sql.prepare(`SELECT COALESCE(SUM(usd), 0) AS c FROM llm_usage WHERE substr(at, 1, 7) = ?`).get(month) as { c: number };
    return Math.round(r.c * 1000) / 1000;
  }

  /** Credits charged in a month (YYYY-MM): every job with booked credits, also one that failed after delivery; and still reserved by queued or running jobs. */
  usage(month: string): { spent: number; reserved: number; jobs: number; estimated_jobs: number } {
    const spent = this.sql
      .prepare(`SELECT COALESCE(SUM(credits), 0) AS c, COUNT(*) AS n FROM jobs WHERE credits IS NOT NULL AND substr(finished_at, 1, 7) = ?`)
      .get(month) as { c: number; n: number };
    const est = this.sql
      .prepare(`SELECT COUNT(*) AS n FROM jobs WHERE credits IS NOT NULL AND substr(finished_at, 1, 7) = ? AND json_extract(data, '$.credits_source') = 'estimate'`)
      .get(month) as { n: number };
    const reserved = this.sql
      .prepare(`SELECT COALESCE(SUM(estimated_credits), 0) AS c FROM jobs WHERE status IN ('queued', 'running')`)
      .get() as { c: number };
    return { spent: spent.c, reserved: reserved.c, jobs: spent.n, estimated_jobs: est.n };
  }
}
