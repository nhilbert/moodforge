// AudioGenerator port and its ElevenLabs adapter (music + sound effects).
// Model ids are set explicitly. The key stays in this process and is never logged.

export interface GenerateResult {
  audio: Buffer;
  /** File extension of the returned audio. */
  format: string;
  /** Credits charged, when the provider reports them (sound effects send a character-cost header). */
  credits?: number;
  trace_id?: string;
}

export interface MusicParams {
  prompt: string;
  length_ms: number;
  force_instrumental: boolean;
}

export interface SfxParams {
  text: string;
  duration_s?: number;
  loop: boolean;
  prompt_influence?: number;
}

export interface AudioGenerator {
  readonly provider: string;
  readonly musicModel: string;
  readonly sfxModel: string;
  music(p: MusicParams, signal?: AbortSignal): Promise<GenerateResult>;
  sfx(p: SfxParams, signal?: AbortSignal): Promise<GenerateResult>;
}

/**
 * Thrown for failures; `retry` says whether the queue may try again on its own. Only failures where
 * ElevenLabs certainly did not make (and charge) the sound are retried: a rate limit (429), or a
 * request that never reached it. After a timeout, a server error or a connection lost while the
 * sound came back, it may have been made and charged, so a person decides whether to ask again.
 */
export class GenerationError extends Error {
  /** It may have been made and charged although it did not arrive: booked at its estimate. */
  readonly maybeCharged: boolean;
  /** How long the provider asks to wait before the next call (429). */
  readonly retryAfterMs?: number;
  /** The account's credits do not cover this: nothing of this size can be made until they are topped up. */
  readonly quota: boolean;
  constructor(message: string, readonly retry: boolean, readonly status?: number, o: { maybeCharged?: boolean; retryAfterMs?: number; quota?: boolean } = {}) {
    super(message);
    this.maybeCharged = !!o.maybeCharged;
    this.retryAfterMs = o.retryAfterMs;
    this.quota = !!o.quota;
  }
}

export interface ElevenLabsOptions {
  apiKey: string;
  baseUrl: string;
  musicModel: string;
  sfxModel: string;
  outputFormat: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class ElevenLabs implements AudioGenerator {
  readonly provider = "elevenlabs";
  readonly musicModel: string;
  readonly sfxModel: string;
  private readonly f: typeof fetch;

  constructor(private readonly o: ElevenLabsOptions) {
    this.musicModel = o.musicModel;
    this.sfxModel = o.sfxModel;
    this.f = o.fetch ?? fetch;
  }

  music(p: MusicParams, signal?: AbortSignal) {
    return this.post("/v1/music", {
      prompt: p.prompt,
      music_length_ms: Math.round(p.length_ms),
      model_id: this.musicModel,
      force_instrumental: p.force_instrumental,
    }, signal);
  }

  sfx(p: SfxParams, signal?: AbortSignal) {
    return this.post("/v1/sound-generation", {
      text: p.text,
      model_id: this.sfxModel,
      loop: p.loop,
      ...(p.duration_s !== undefined ? { duration_seconds: p.duration_s } : {}),
      ...(p.prompt_influence !== undefined ? { prompt_influence: p.prompt_influence } : {}),
    }, signal);
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<GenerateResult> {
    if (!this.o.apiKey) throw new GenerationError("Sound generation is off: ELEVENLABS_API_KEY is not set on the server.", false);
    const url = `${this.o.baseUrl}${path}?output_format=${encodeURIComponent(this.o.outputFormat)}`;
    const timeout = AbortSignal.timeout(this.o.timeoutMs ?? 300_000);
    let res: Response;
    try {
      res = await this.f(url, {
        method: "POST",
        headers: { "xi-api-key": this.o.apiKey, "content-type": "application/json", accept: "audio/mpeg" },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (e) {
      if (signal?.aborted) throw new GenerationError("aborted", true);
      if (timeout.aborted) throw new GenerationError(`ElevenLabs did not answer within ${Math.round((this.o.timeoutMs ?? 300_000) / 60_000)} minutes. ${MAY_BE_CHARGED}`, false, undefined, { maybeCharged: true });
      const code = (e as { cause?: { code?: string } }).cause?.code ?? "";
      // These fail before the request is sent: nothing was made or charged.
      const notSent = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"].includes(code);
      throw new GenerationError(`ElevenLabs cannot be reached from the server (${code || (e as Error).message}).${notSent ? "" : ` ${MAY_BE_CHARGED}`}`, notSent, undefined, { maybeCharged: !notSent });
    }
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 500);
      // 429: rate or concurrency limit, nothing made: retried later. 5xx: unknown whether it was made.
      const said = detail(text);
      throw new GenerationError(xiMessage(res.status, said), res.status === 429, res.status, {
        maybeCharged: res.status >= 500, retryAfterMs: retryAfter(res.headers.get("retry-after")), quota: isQuota(res.status, said),
      });
    }
    let audio: Buffer;
    try {
      audio = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      throw new GenerationError(`The connection broke while the sound came back (${(e as Error).message}). ${MAY_BE_CHARGED}`, false, undefined, { maybeCharged: true });
    }
    if (!audio.length) throw new GenerationError(`ElevenLabs sent an empty answer. ${MAY_BE_CHARGED}`, false, undefined, { maybeCharged: true });
    const cost = Number(res.headers.get("character-cost"));
    return {
      audio,
      format: this.o.outputFormat.split("_")[0] || "mp3",
      credits: Number.isFinite(cost) && res.headers.has("character-cost") ? cost : undefined,
      trace_id: res.headers.get("x-trace-id") ?? undefined,
    };
  }
}

const MAY_BE_CHARGED = "It may have been made and charged anyway, so it is not retried on its own: check the usage at elevenlabs.io, then ask again if needed.";

/**
 * Used-up credits come as 402, or as 400 or 401 with the provider's code for it, which `detail` puts first. Only
 * the code counts: a message may speak of credits or permissions for other reasons. A 429 or 5xx is about something else.
 */
const isQuota = (status: number, d: string) => status === 402 || (status < 500 && status !== 429 && /^(quota_exceeded|insufficient_credits)\b/.test(d));

/** Retry-After: seconds, or a date. */
export function retryAfter(v: string | null, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const ms = /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) * 1000 : Date.parse(v) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** What an ElevenLabs refusal means for the GM, with the provider's own words at the end. */
export function xiMessage(status: number, d: string): string {
  const said = d && d !== "no detail" ? ` (ElevenLabs: ${d})` : "";
  if (isQuota(status, d)) return `Your ElevenLabs credits are used up for this billing period${said}.`;
  if (status === 401) return `ElevenLabs rejected the API key. Check ELEVENLABS_API_KEY on the server${said}.`;
  if (status === 403) return `The ElevenLabs key may not use this feature (plan or key permissions)${said}.`;
  if (status === 429) return `ElevenLabs is busy or the plan's limit of parallel generations is reached; retrying${said}.`;
  if (status === 400 || status === 422) return `ElevenLabs refused this description. Reword it and try again${said}.`;
  if (status >= 500) return `ElevenLabs had a problem on its side (${status})${said}. ${MAY_BE_CHARGED}`;
  return `ElevenLabs answered ${status}${said}.`;
}

function detail(text: string): string {
  try {
    const j = JSON.parse(text) as { detail?: unknown };
    const d = j.detail;
    if (typeof d === "string") return d;
    if (d && typeof d === "object") {
      // "status" is what "code" was called before; answers may have either.
      const o = d as { message?: string; code?: string; status?: string };
      return [o.code ?? o.status, o.message].filter(Boolean).join(": ") || JSON.stringify(d);
    }
  } catch {
    /* not JSON */
  }
  return text || "no detail";
}
