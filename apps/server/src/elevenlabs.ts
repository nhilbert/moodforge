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

/** Thrown for failures; `retry` says whether trying again later can help. */
export class GenerationError extends Error {
  constructor(message: string, readonly retry: boolean, readonly status?: number) {
    super(message);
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
      const timedOut = timeout.aborted;
      throw new GenerationError(timedOut ? "ElevenLabs did not answer in time." : `ElevenLabs cannot be reached from the server (${(e as Error).message}).`, true);
    }
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 500);
      // 429: rate or concurrency limit. 5xx: provider trouble. Both worth a later retry.
      const retry = res.status === 429 || res.status >= 500;
      throw new GenerationError(xiMessage(res.status, detail(text)), retry, res.status);
    }
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new GenerationError("empty audio response", true);
    const cost = Number(res.headers.get("character-cost"));
    return {
      audio,
      format: this.o.outputFormat.split("_")[0] || "mp3",
      credits: Number.isFinite(cost) && res.headers.has("character-cost") ? cost : undefined,
      trace_id: res.headers.get("x-trace-id") ?? undefined,
    };
  }
}

/** What an ElevenLabs refusal means for the GM, with the provider's own words at the end. */
export function xiMessage(status: number, d: string): string {
  const said = d && d !== "no detail" ? ` (ElevenLabs: ${d})` : "";
  if (status === 401) return `ElevenLabs rejected the API key. Check ELEVENLABS_API_KEY on the server${said}.`;
  if (/quota|credit|insufficient/i.test(d) || status === 402) return `Your ElevenLabs credits are used up for this billing period${said}.`;
  if (status === 403) return `The ElevenLabs key may not use this feature (plan or key permissions)${said}.`;
  if (status === 429) return `ElevenLabs is busy or the plan's limit of parallel generations is reached; retrying${said}.`;
  if (status === 400 || status === 422) return `ElevenLabs refused this description. Reword it and try again${said}.`;
  if (status >= 500) return `ElevenLabs had a problem on its side (${status}); retrying${said}.`;
  return `ElevenLabs answered ${status}${said}.`;
}

function detail(text: string): string {
  try {
    const j = JSON.parse(text) as { detail?: unknown };
    const d = j.detail;
    if (typeof d === "string") return d;
    if (d && typeof d === "object") {
      const o = d as { message?: string; status?: string };
      return [o.status, o.message].filter(Boolean).join(": ") || JSON.stringify(d);
    }
  } catch {
    /* not JSON */
  }
  return text || "no detail";
}
