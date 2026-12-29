// Anthropic adapter for the planner port. One streamed Messages request with adaptive thinking and
// server-side refusal fallback. The JSON schema travels in the system prompt, not as a structured-output
// format: the API rejects the plan schema there ("The compiled grammar is too large"). The answer is
// read with patience (readRawPlan); an answer that is no plan is retried once with its problems named,
// then reported (docs/architecture.md, "Rules for the LLM port").
//
// The SDK repeats nothing by itself here: a request that broke off may have been charged. Only what
// the API turned away (overload, rate limit) is asked again, see `turnedAway`.

import Anthropic from "@anthropic-ai/sdk";
import { readRawPlan, type AdventurePlan, type PlannerUsage, type PlanCost } from "@moodforge/domain";
import { costOf, estimatePlan, maxOutputOf, priceKnown, tokensOf, type Usage } from "./cost";
import { jsonPart } from "./json";
import { SYSTEM_PROMPT, userParts } from "./prompt";
import { cleanMusicPrompt, moodMessage, MOOD_SYSTEM, musicPromptMessage, MUSIC_PROMPT_SYSTEM, readMoods } from "./music-prompt";
import { PlannerError, type LlmPlanner, type LlmUsage, type MayGoOn, type MoodItem, type MoodResult, type MusicPromptInput, type PlannerInput, type PlannerProgress, type PlannerResult } from "./types";

export interface AnthropicPlannerOptions {
  apiKey: string;
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  baseURL?: string;
  maxTokens?: number;
  /** Called with the cost of every answer, also of answers that were discarded (budget, docs/architecture.md). */
  onUsage?: (u: LlmUsage) => void;
  /** Keeps an answer as it came and returns where, for the message when it cannot be used. */
  saveAnswer?: (text: string) => string | undefined;
  /** A plan request without any sign of life for so long is given up (the API pings while the model thinks). */
  idleMs?: number;
  /** Waiting time before the nth repetition of a request the API turned away. */
  backoffMs?: (n: number) => number;
}

const IDLE_MS = 3 * 60_000;
/** Room for thinking and the answer of the short calls; the answer itself is far shorter. */
const PROMPT_TOKENS = 4000, MOOD_TOKENS = 16_000;
const MOOD_BATCH = 80;

/** Models that accept the server-side refusal fallback in its "default" form. */
const FALLBACK_DEFAULT = /^claude-(opus-5|sonnet-5-[56]|fable-5)/;

export class AnthropicPlanner implements LlmPlanner {
  readonly provider = "anthropic";
  readonly model: string;
  readonly smallCallUsd: number;
  /** Output limit of a plan: the configured one, at most what the model can write. */
  private readonly maxTokens: number;
  private readonly client: Anthropic;

  constructor(private readonly o: AnthropicPlannerOptions) {
    this.model = o.model;
    // The key is passed explicitly so a cloud login of another tool is never picked up by accident.
    // The base URL is explicit too: ANTHROPIC_BASE_URL in the environment may belong to another tool.
    this.client = new Anthropic({ apiKey: o.apiKey, baseURL: o.baseURL ?? "https://api.anthropic.com", authToken: null, maxRetries: 0 });
    this.maxTokens = Math.min(o.maxTokens ?? maxOutputOf(o.model), maxOutputOf(o.model));
    this.smallCallUsd = costOf(o.model, { input_tokens: tokensOf(MOOD_BATCH * 420), output_tokens: MOOD_TOKENS }).usd;
  }

  estimate(chars: number, previous?: AdventurePlan): PlanCost & { known: boolean } {
    const keys = previous ? previous.places.reduce((n, p) => n + 40 + p.items.length * 40, 0) : 0;
    const last = previous?.planner.model === this.model ? previous.planner.usage : undefined;
    return { ...estimatePlan(this.model, tokensOf(SYSTEM_PROMPT.length + chars + keys + 1000), this.maxTokens, last), known: priceKnown(this.model) };
  }

  async plan(input: PlannerInput, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal, mayGoOn?: MayGoOn): Promise<PlannerResult> {
    let problems: string[] = [];
    let kept: string | undefined;
    // The cost shown is that of every attempt: a discarded first answer was paid for too.
    const total: PlannerUsage = { input_tokens: 0, output_tokens: 0, usd: 0 };
    const unusable = (more = "") => new PlannerError(`The planner's answer could not be used (${problems.slice(0, 3).join("; ")}).${keptAt(kept)}${more || " Try again."}`);
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt > 1) { const no = mayGoOn?.(); if (no) throw unusable(` No second attempt: ${no}`); }
      const { text, usage, saved } = await this.call(input, problems, onProgress, signal);
      kept = saved;
      total.input_tokens += usage.input_tokens;
      total.output_tokens += usage.output_tokens;
      total.usd = total.usd === null || usage.usd === null ? null : Math.round((total.usd + usage.usd) * 1e6) / 1e6;
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonPart(text));
      } catch {
        problems = ["the answer was not valid JSON"];
        continue;
      }
      const read = readRawPlan(parsed);
      if (read.plan) return { raw: read.plan, warnings: read.warnings, usage: { ...total, usd: total.usd === null ? null : Math.round(total.usd * 1000) / 1000 } };
      problems = read.problems;
    }
    throw unusable();
  }

  /** One short request, low effort: a prompt of a few sentences needs no long thinking. */
  async musicPrompt(input: MusicPromptInput, signal?: AbortSignal): Promise<string> {
    const text = cleanMusicPrompt(await this.short("music_prompt", MUSIC_PROMPT_SYSTEM, musicPromptMessage(input), PROMPT_TOKENS, signal));
    if (!text) throw new PlannerError("The model wrote no prompt. Try again.");
    return text;
  }

  /** Tags tracks in batches, one short low-effort request each. What a batch found is kept when a later one fails. */
  async musicMoods(items: MoodItem[], signal?: AbortSignal, mayGoOn?: MayGoOn): Promise<MoodResult> {
    const moods: Record<string, string> = {};
    let unread = 0;
    for (let i = 0; i < items.length; i += MOOD_BATCH) {
      const batch = items.slice(i, i + MOOD_BATCH);
      try {
        const no = i ? mayGoOn?.() : undefined;
        if (no) throw new PlannerError(no);
        const got = readMoods(await this.short("moods", MOOD_SYSTEM, moodMessage(batch), MOOD_TOKENS, signal), batch);
        if (got) Object.assign(moods, got); else unread += batch.length;
      } catch (e) {
        if (!i || !(e instanceof PlannerError)) throw e;
        return { moods, problem: `${items.length - i} of ${items.length} tracks were not judged: ${e.message}` };
      }
    }
    if (unread && unread === items.length) throw new PlannerError("The model's answer could not be read. Try again.");
    return { moods, ...(unread ? { problem: `The model's answer for ${unread} of ${items.length} tracks could not be read. Try again for these.` } : {}) };
  }

  /** One short request without streaming; returns the text of its answer. */
  private async short(purpose: "music_prompt" | "moods", system: string, message: string, max_tokens: number, signal?: AbortSignal): Promise<string> {
    const w = watch();
    let msg;
    try {
      msg = await this.turnedAway(() => this.client.withOptions({ fetch: w.fetch }).beta.messages.create(
        { model: this.model, max_tokens, system, messages: [{ role: "user", content: message }], output_config: { effort: "low" } }, { signal },
      ), signal);
    } catch (e) {
      // Sent but not answered: the model may have worked on it, so it counts, as far as can be known.
      if (w.maybeCharged()) this.report(purpose, { input_tokens: tokensOf(system.length + message.length), output_tokens: 1000 });
      throw apiError(e, signal, "in time");
    }
    this.report(purpose, msg.usage);
    if (msg.stop_reason === "refusal") throw new PlannerError(purpose === "moods" ? "The model declined to judge these tracks." : "The model declined to write a prompt for this scene.");
    // A prompt that stops in the middle is no prompt; a cut list of moods cannot be read either.
    if (msg.stop_reason === "max_tokens") throw new PlannerError("The model's answer was longer than expected and was cut off. Try again.");
    return textOf(msg.content);
  }

  /**
   * Repeats a request the API turned away without working on it (overload, rate limit, an error of
   * its own), twice at most. Nothing was charged for those. A dropped connection is not repeated.
   */
  private async turnedAway<T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (let n = 1; ; n++) {
      try {
        return await send();
      } catch (e) {
        if (n > 2 || !(e instanceof Anthropic.APIError) || ![429, 500, 502, 503, 529].includes(e.status ?? 0) || signal?.aborted) throw e;
        const asked = Number(e.headers?.get("retry-after")) * 1000;
        if (asked > 60_000) throw e; // longer than anyone waits for it: say so instead
        await new Promise<void>((r) => {
          const t = setTimeout(r, asked || (this.o.backoffMs?.(n) ?? 2000 * 2 ** n));
          signal?.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
        });
        if (signal?.aborted) throw e;
      }
    }
  }

  /** Set after the API refused the refusal-fallback parameter once; later calls go without it. */
  private noFallback = false;

  private async call(input: PlannerInput, problems: string[], onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal): Promise<Answer> {
    const withFallback = !this.noFallback && FALLBACK_DEFAULT.test(this.model);
    const ask = (fallback: boolean) => this.turnedAway(() => this.request(input, problems, fallback, onProgress, signal), signal);
    try {
      return await ask(withFallback).catch((e) => {
        // The fallback beta is optional: if this account or model rejects it, plan without it.
        if (!withFallback || !(e instanceof Anthropic.BadRequestError) || !/fallback/i.test(e.message)) throw e;
        this.noFallback = true;
        return ask(false);
      });
    } catch (e) {
      throw apiError(e, signal, "for minutes");
    }
  }

  private async request(input: PlannerInput, problems: string[], withFallback: boolean, onProgress?: (p: PlannerProgress) => void, signal?: AbortSignal): Promise<Answer> {
    const [adventure, ask] = userParts(input);
    const again = problems.length ? `\n\nAn earlier answer could not be used:\n${problems.slice(0, 20).map((p) => `- ${p}`).join("\n")}\nWrite the whole plan again, exactly as the schema asks.` : "";
    const w = watch(this.o.idleMs ?? IDLE_MS);
    const stream = this.client.withOptions({ fetch: w.fetch }).beta.messages.stream(
      {
        model: this.model,
        max_tokens: this.maxTokens,
        system: SYSTEM_PROMPT,
        // System prompt and adventure are the same when it is planned again soon (another setting,
        // a stopped run): cached. What changes comes after them.
        messages: [{ role: "user", content: [{ type: "text", text: adventure, cache_control: { type: "ephemeral" } }, { type: "text", text: ask + again }] }],
        thinking: { type: "adaptive" },
        output_config: { effort: this.o.effort },
        ...(withFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
      },
      { signal },
    );
    let thought = 0, written = "";
    stream.on("streamEvent", (ev) => {
      if (ev.type === "content_block_delta" && ev.delta.type === "thinking_delta") thought += ev.delta.estimated_tokens ?? 0;
    });
    stream.on("text", (_delta, snapshot) => {
      written = snapshot;
      onProgress?.({ chars: snapshot.length, places: (snapshot.match(/"fight_reason"/g) ?? []).length });
    });
    let msg;
    try {
      msg = await stream.finalMessage();
      // An answer without its end is a connection that was closed early, whatever it says.
      if (!msg.stop_reason) throw new Anthropic.AnthropicError("ended without a stop reason");
    } catch (e) {
      const saved = written ? this.o.saveAnswer?.(written) : undefined;
      // Broken off: what was read and written until then is charged. The exact count comes only with
      // the end of an answer, so it is estimated from what arrived.
      const got = (msg ?? stream.currentMessage)?.usage as Usage | undefined;
      if (got || w.maybeCharged())
        this.report("plan", { ...(got ?? { input_tokens: tokensOf(SYSTEM_PROMPT.length + adventure.length + ask.length) }), output_tokens: Math.max(got?.output_tokens ?? 0, thought + tokensOf(written.length)) });
      if (w.idle) throw new PlannerError(`Anthropic sent nothing for ${Math.round((this.o.idleMs ?? IDLE_MS) / 60_000) || 1} minutes, so planning was given up.${keptAt(saved)} Try again.`);
      throw e;
    } finally {
      w.stop();
    }
    const text = textOf(msg.content);
    const saved = text ? this.o.saveAnswer?.(text) : undefined;
    const cost = this.report("plan", msg.usage);
    this.finished(msg.stop_reason, saved);
    return { text, saved, usage: { input_tokens: cost.input_tokens, output_tokens: cost.output_tokens, usd: priceKnown(this.model) ? cost.usd : null } };
  }

  /** Only an answer that came to its end is a plan. The other ends would come again on a retry, so they are reported at once. */
  private finished(stop: string | null, saved: string | undefined) {
    if (stop === "end_turn" || stop === "stop_sequence") return;
    if (stop === "refusal") throw new PlannerError("The model declined to plan this text.");
    if (stop === "max_tokens")
      throw new PlannerError(`The plan was longer than the output limit of ${this.maxTokens} tokens.${keptAt(saved)} ${this.maxTokens < maxOutputOf(this.model) ? "Raise PLANNER_MAX_TOKENS on the server, or split the adventure." : "Split the adventure into parts and plan each on its own."}`);
    if (stop === "model_context_window_exceeded") throw new PlannerError(`The adventure is too long for this model.${keptAt(saved)} Split it into parts and plan each on its own.`);
    throw new PlannerError(`The model stopped before the plan was finished (${stop ?? "no reason given"}).${keptAt(saved)} Try again.`);
  }

  /** Reports the cost of one answer (onUsage) and returns it. */
  private report(purpose: LlmUsage["purpose"], u: Usage): LlmUsage {
    const cost: LlmUsage = { purpose, model: this.model, ...costOf(this.model, u) };
    this.o.onUsage?.(cost);
    return cost;
  }
}

interface Answer { text: string; usage: PlannerUsage; saved?: string }

const textOf = (content: { type: string; text?: string }[]) => content.map((b) => (b.type === "text" ? b.text ?? "" : "")).join("");
const keptAt = (saved: string | undefined) => (saved ? ` What it wrote is kept on the server (${saved} in the data folder).` : "");

/** Failures before the request left this machine: nothing can have been charged. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const codeOf = (e: unknown): string | undefined => { const x = e as { code?: string; cause?: unknown } | undefined; return x ? x.code ?? codeOf(x.cause) : undefined; };

/**
 * A fetch for one call that knows whether the call may have been charged, and that gives up when no
 * byte arrived for `idleMs`. The time is measured here because the SDK swallows the pings the API
 * sends while the model thinks: seen from outside, thinking and a dead connection look the same.
 */
function watch(idleMs?: number) {
  const silence = new AbortController();
  let timer: NodeJS.Timeout | undefined, sent = false, refused = false;
  const stop = () => clearTimeout(timer);
  const tick = () => { stop(); if (idleMs) timer = setTimeout(() => silence.abort(new Error("no data")), idleMs); };
  return {
    stop,
    get idle() { return silence.signal.aborted; },
    maybeCharged: () => sent && !refused,
    fetch: async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      tick();
      sent = !init?.signal?.aborted;
      refused = false;
      try {
        const res = await fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, silence.signal]) : silence.signal });
        if (!res.ok) refused = true;
        if (!res.body || !idleMs) return res;
        const body = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(c, to) { tick(); to.enqueue(c); }, flush: stop }));
        return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
      } catch (e) {
        if (NOT_SENT.has(codeOf(e) ?? "")) sent = false;
        throw e;
      }
    },
  };
}

/** An SDK error as a PlannerError the game master can act on; anything else unchanged. */
function apiError(e: unknown, signal: AbortSignal | undefined, late: string): unknown {
  if (e instanceof PlannerError) return e;
  if (signal?.aborted || e instanceof Anthropic.APIUserAbortError)
    return new PlannerError((signal?.reason as Error | undefined)?.name === "TimeoutError" ? `The model did not answer ${late}. Try again.` : "Planning was stopped.");
  const type = (e as { type?: string | null }).type;
  if (e instanceof Anthropic.AuthenticationError) return new PlannerError("Anthropic rejected the API key (ANTHROPIC_API_KEY).");
  if (e instanceof Anthropic.RateLimitError || type === "rate_limit_error") return new PlannerError("Anthropic rate limit reached. Wait a minute and try again.");
  if ((e instanceof Anthropic.APIError && e.status === 529) || type === "overloaded_error") return new PlannerError("Anthropic is overloaded at the moment. Try again in a few minutes.");
  if (e instanceof Anthropic.BadRequestError) return new PlannerError(`Anthropic refused the request: ${e.message}`);
  if (e instanceof Anthropic.APIConnectionError)
    return new PlannerError(NOT_SENT.has(codeOf(e) ?? "") ? "Anthropic could not be reached. Check the server's internet connection and try again." : "The connection to Anthropic broke off before an answer came. Try again.");
  if (e instanceof Anthropic.APIError) return new PlannerError(`Anthropic error ${e.status ?? type ?? ""}: ${e.message}`);
  // The SDK's plain error: the stream ended in the middle ("terminated", "ended without…").
  if (e instanceof Anthropic.AnthropicError) return new PlannerError("The connection to Anthropic broke off in the middle of the answer. What was written until then is counted. Try again.");
  return e;
}
