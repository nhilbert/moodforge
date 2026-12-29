// What the server answers and the browser app reads (HTTP API, README.md "Library server"). Types
// only (and two limits): the server builds its answers against them and the app's client reads them, so a field
// renamed on one side does not compile on the other. Fields marked optional "for older servers" are
// always sent today; an app that is set to another server's address may meet one from before.

import type { AdventurePlan, AdventureSetting, PlanChanges, PlaylistChange } from "./plan";
import type { AssetRequestInput, CreditRates, MusicLengths, RequestPlan, RequestSpec } from "./generation";
import type { Asset, GameState, Scene } from "./types";

/** The largest audio file the library takes, and the largest adventure (PDF or text). */
export const MAX_UPLOAD = 200 * 1024 * 1024;
export const MAX_ADVENTURE = 50 * 1024 * 1024;

/** Machine-readable reason in every error answer, so the app can offer the right way out. */
export type ApiErrorCode =
  | "bad_request" | "auth" | "budget" | "not_found"
  /** The adventure these scenes belonged to was deleted. */
  | "deleted"
  | "conflict" | "invalid_file" | "too_large"
  /** The planner's model (Anthropic) failed or refused. */
  | "planner"
  | "generator_off" | "live_off" | "storage" | "internal";

export interface ApiErrorBody {
  error: string;
  code: ApiErrorCode;
  /** Budget: credits needed and left. */
  needed?: number;
  left?: number;
}

/** GET /api/health, open to anyone: whether something needs looking at, not what (GET /api/settings says that). */
export interface Health {
  ok: boolean;
  storage: string;
  generator: boolean;
  /** The server wants a token. */
  auth: boolean;
  /** Whether this call carried the right token, or needs none. For older servers optional. */
  authorised?: boolean;
  planner?: { provider: string; model: string } | null;
  /** For older servers optional, like the next. */
  backup_late?: boolean;
  generation_paused?: boolean;
}

// ---- library ----

export interface AssetAnswer { asset: Asset }
export interface AssetsAnswer { assets: Asset[] }
/** Import of a file; `duplicate`: the library had it, `asset` is that one. */
export interface UploadAnswer { asset: Asset; duplicate: boolean }
/** Time-limited address of a library file. */
export interface AssetLink { url: string; expires_in: number; sha256?: string; format: string }
export interface MusicPromptAnswer { prompt: string }
/** POST /api/library/tag-moods. `extra`: moods of the files only the browser has, by its keys. */
export interface MoodTagsAnswer { tagged: number; untagged: number; extra: Record<string, string>; problem?: string }
export interface PlaysAnswer { added: number; unknown: number }

// ---- requests ----

export type RequestStatus = "matched" | "queued" | "generating" | "ready" | "failed" | "proposed";
/** storing: made and paid for, kept on the server until object storage and the index have it. */
export type JobStatus = "queued" | "running" | "storing" | "done" | "failed";

/** One take being made. */
export interface JobView {
  id: string;
  take: number;
  status: JobStatus;
  attempts: number;
  error?: string;
  credits?: number;
  credits_source?: "provider" | "estimate";
  asset_id?: string;
  started_at?: string;
  finished_at?: string;
}

export interface RequestView {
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
  jobs: JobView[];
  assets: Asset[];
}
export interface RequestsAnswer { requests: RequestView[] }

/** POST /api/requests */
export interface Submitted extends RequestsAnswer { group_id: string; estimated_credits: number }

/** POST /api/match: what a request would reuse and cost; nothing is stored. */
export interface Preview {
  specs: { spec: RequestSpec; plan: RequestPlan }[];
  estimated_credits: number;
  budget: { cap: number; spent: number; reserved: number };
}

// ---- adventures ----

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
export interface PlaylistPatch extends PlaylistChange { state: GameState }

/** "hand": scenes built by hand in the Scenes tab, kept on the server so they are in step across devices; no text, no plan. */
export type AdventureKind = "pdf" | "text" | "hand";

export interface Planning {
  status: "idle" | "running" | "failed";
  started_at?: string;
  error?: string;
  chars?: number;
  places?: number;
  /** The GM stopped the last run. */
  stopped?: boolean;
}

/** What a planning will probably cost, in US dollars; `max` at the model's output limit. */
export interface PlanCost { low: number; high: number; max: number }

export interface AdventureView {
  id: string;
  name: string;
  setting: AdventureSetting;
  source: { filename: string; kind: AdventureKind; pages: string[]; chars: number };
  planning: Planning;
  plan: AdventurePlan | null;
  extras: Record<string, ItemExtra>;
  planner_ready: boolean;
  /** Absent when the model's price is not known. */
  plan_cost?: PlanCost;
  /** The other plan the GM can go to: the one before the last planning, or (`newer`) the one undone. */
  other_plan?: { at: string; model: string; newer: boolean; changes: PlanChanges };
  created_at: string;
  updated_at: string;
}
export interface AdventureAnswer { adventure: AdventureView }
/** To an order: `repeated` says its request_key was known, so nothing was ordered now. */
export interface OrderAnswer extends AdventureAnswer { repeated?: true }

export interface AdventureSummary {
  id: string;
  name: string;
  setting_name: string;
  places: number;
  planning: Planning["status"];
  updated_at: string;
  pages: number;
  kind: AdventureKind;
}
export interface AdventuresAnswer { adventures: AdventureSummary[] }

/**
 * GET /api/adventures/:id/progress: the state of planning and of the lines that were ordered, small
 * enough to be asked for every second. `files` counts a line's files; when it or a state changes, the
 * whole adventure has news.
 */
export interface AdventureProgress { planning: Planning; items: Record<string, ItemProgress & { files: number }> }

/** DELETE /api/adventures/:id */
export interface DeletedAnswer { deleted: string }

export interface CancelAnswer extends AdventureAnswer { cancelled: number }

// ---- scenes ----

/**
 * The scenes of an adventure as the server keeps them for every device, files named by content hash;
 * `assets`: the library's files among them. `name`: what the adventure is called now; missing when the
 * server has no adventure for these scenes.
 */
export interface ScenesAnswer { version: number; updated_at: string | null; name?: string; scenes: Scene[] | null; assets: Asset[] }
export interface ScenesSaved { version: number; updated_at: string }
/** A kept version, without its content. */
export interface SceneVersion { version: number; updated_at: string; scenes: number; names: string[] }
export interface SceneVersionsAnswer { current: number; versions: SceneVersion[] }
/** `restored`: the version whose content is the newest again. */
export interface ScenesRestored extends ScenesSaved { restored: number }

// ---- settings page ----

/** Copies of the library index in storage. */
export interface BackupStatus {
  /** The last copy that reached storage. */
  last_at?: string;
  /** Why the last try failed, or why the shared copy is left alone. */
  last_error?: string;
  /** Changes are waiting for the next backup. */
  pending: boolean;
  /** No copy for more than a day although there should be one, or the shared copy belongs to another installation. */
  late: boolean;
  off?: boolean;
  installation: string;
}

/** What the generation queue does. */
export interface QueueStatus {
  /** Why no new take is made at the moment; empty when all is well. */
  problems: string[];
  since?: string;
  queued: number;
  running: number;
  /** Takes made and paid for that wait to be stored. */
  unstored: number;
}

/** What is configured in the server's environment: never key values, only whether they are set. */
export interface ServerInfo {
  storage: { kind: "local" | "s3"; where: string };
  elevenlabs: { key: boolean; music_model: string; sfx_model: string };
  anthropic: { key: boolean; planner: "anthropic" | "recorded" | "none"; model: string | null; effort: string };
  rates: CreditRates;
  online_play?: boolean;
}

/** What the GM can change in the app. */
export interface SettingsView {
  /** env_credits_month > 0 is the ceiling the app cannot go above (0 = none). */
  budget: { credits_month: number; source: "app" | "env"; env_credits_month: number };
  defaults: AdventureSetting;
  /** Length of one music take per state, in seconds; the music model takes 10 to 300 s. */
  music_lengths: MusicLengths & { min_s: number; max_s: number };
}
/** `backup` and `queue`: optional for older servers. */
export interface ServerSettings extends SettingsView { server: ServerInfo & { backup?: BackupStatus; queue?: QueueStatus } }
export interface SettingsPatch { budget_credits_month?: number | null; defaults?: Partial<AdventureSetting>; music_lengths?: Partial<MusicLengths> }

/** GET /api/usage: what was used in a month. */
export interface Usage {
  month: string;
  spent: number;
  reserved: number;
  cap: number;
  left: number | null;
  jobs?: number;
  estimated_jobs?: number;
  /** Part of `spent`: takes that never arrived and may or may not have been charged. */
  unclear?: number;
  unclear_jobs?: number;
  /** The planner's model (Claude), paid in US dollars: this month's cost and the server's limit (0 = none). */
  planner?: { spent_usd: number; cap_usd: number; reserved_usd?: number };
}

// ---- online play ----

export interface LiveView {
  /** LiveKit is configured on this server. */
  available: boolean;
  on: boolean;
  /** Path of the players' page, e.g. /listen/k3m9x2qp7a4d. */
  link?: string;
}
export interface LivePass { url: string; token: string; room: string; identity: string }
export interface LiveStarted extends LiveView { pass: LivePass }
/** What a player's page needs to listen. */
export type ListenPass = Pick<LivePass, "url" | "token">;
