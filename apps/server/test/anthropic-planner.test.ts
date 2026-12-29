// The Anthropic adapter against a local stand-in for the Messages API (server-sent events).
// Checks the request it sends and how it reads the streamed answer; no network, no key.
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { DEFAULT_SETTING } from "@moodforge/domain";
import { AnthropicPlanner, type AnthropicPlannerOptions } from "../src/planner/anthropic";

const raw = readFileSync(new URL("../../../packages/domain/test/fixtures/mill-raw.json", import.meta.url), "utf8");
const pages: string[] = JSON.parse(readFileSync(new URL("../../../packages/domain/test/fixtures/mill-pages.json", import.meta.url), "utf8"));

let srv: Server | undefined;
afterEach(() => new Promise<void>((r) => (srv ? srv.close(() => r()) : r())));

function sse(text: string, stop = "end_turn") {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const half = Math.floor(text.length / 2);
  return [
    ev("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, usage: { input_tokens: 1200, output_tokens: 1 } } }),
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: text.slice(0, half) } }),
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: text.slice(half) } }),
    ev("content_block_stop", { index: 0 }),
    ev("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 3000 } }),
    ev("message_stop", {}),
  ].join("");
}

async function fakeApi(answers: ((body: any, headers: Record<string, unknown>) => { status: number; body: string })[]) {
  const seen: { body: any; headers: Record<string, unknown> }[] = [];
  srv = createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const body = JSON.parse(b);
      seen.push({ body, headers: req.headers });
      const a = answers[Math.min(seen.length - 1, answers.length - 1)](body, req.headers);
      res.writeHead(a.status, { "content-type": a.status === 200 && !a.body.startsWith("{") ? "text/event-stream" : "application/json" });
      res.end(a.body);
    });
  });
  await new Promise<void>((r) => srv!.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(srv!.address() as AddressInfo).port}`, seen };
}

const input = { title: "Mill", pages, setting: { ...DEFAULT_SETTING, sound: "Folk" } };

describe("AnthropicPlanner", () => {
  it("counts every answer it paid for: a discarded first answer is in the cost and reported", async () => {
    const api = await fakeApi([() => ({ status: 200, body: sse("not a plan") }), () => ({ status: 200, body: sse(raw) })]);
    const reported: { purpose: string; usd: number }[] = [];
    const p = new AnthropicPlanner({ apiKey: "test-key", model: "claude-opus-5-5", effort: "medium", baseURL: api.url, onUsage: (u) => reported.push(u) });
    const res = await p.plan(input);
    expect(api.seen).toHaveLength(2);
    expect(res.usage).toMatchObject({ input_tokens: 2400, output_tokens: 6000, usd: 0.13 });
    expect(reported.map((u) => [u.purpose, u.usd])).toEqual([["plan", 0.0648], ["plan", 0.0648]]);
  });

  it("counts a model without a known price at the highest price, so a budget errs on the safe side", async () => {
    const api = await fakeApi([() => ({ status: 200, body: sse(raw) })]);
    const reported: { usd: number }[] = [];
    const p = new AnthropicPlanner({ apiKey: "test-key", model: "claude-future-9", effort: "medium", baseURL: api.url, onUsage: (u) => reported.push(u) });
    const res = await p.plan(input);
    expect(res.usage!.usd).toBeNull(); // not shown as a price
    expect(reported[0].usd).toBe(0.162); // 1200 × $10 + 3000 × $50 per million
    expect(p.estimate(10_000).known).toBe(false);
  });

  it("sends one request with the schema in the prompt and reads the streamed plan", async () => {
    const api = await fakeApi([() => ({ status: 200, body: sse(raw) })]);
    const p = new AnthropicPlanner({ apiKey: "test-key", model: "claude-opus-5-5", effort: "medium", baseURL: api.url });
    const progress: number[] = [];
    const res = await p.plan(input, (x) => progress.push(x.places));
    expect(res.raw.places).toHaveLength(2);
    expect(res.usage).toMatchObject({ input_tokens: 1200, output_tokens: 3000 });
    expect(res.usage!.usd).toBe(0.065); // (1200 × $4 + 3000 × $20) per million, rounded
    const { body, headers } = api.seen[0];
    // Current SDKs send the API key as a bearer token.
    expect(headers["x-api-key"] ?? headers.authorization).toMatch(/^(Bearer )?test-key$/);
    expect(String(headers["anthropic-beta"])).toContain("server-side-fallback-2026-07-01");
    expect(body).toMatchObject({ model: "claude-opus-5-5", stream: true, thinking: { type: "adaptive" }, fallbacks: "default" });
    // No structured-output format: the API rejects the plan schema as a grammar ("too large").
    expect(body.output_config).toEqual({ effort: "medium" });
    expect(body.max_tokens).toBe(128_000);
    expect(body.system).toContain('"fight_reason"');
    expect(body.system).toContain("water-drip:");
    // The adventure is cached on its own, so another setting or a replan reads it from the cache.
    const [text, ask] = body.messages[0].content;
    expect(text).toMatchObject({ type: "text", cache_control: { type: "ephemeral" } });
    expect(text.text).toContain('<page number="3">');
    expect(text.text).not.toContain("Folk");
    expect(ask.text).toContain("Folk");
    expect(ask.cache_control).toBeUndefined();
    expect(progress.at(-1)).toBe(2);
  });

  it("reads a plan wrapped in a code fence", async () => {
    const api = await fakeApi([() => ({ status: 200, body: sse("Here is the plan:\n```json\n" + raw + "\n```") })]);
    const p = new AnthropicPlanner({ apiKey: "k", model: "claude-opus-5-5", effort: "low", baseURL: api.url });
    expect((await p.plan(input)).raw.places).toHaveLength(2);
    expect(api.seen).toHaveLength(1);
  });

  it("retries once on output that is not a plan, then reports", async () => {
    const api = await fakeApi([() => ({ status: 200, body: sse("{}") })]);
    const p = new AnthropicPlanner({ apiKey: "k", model: "claude-opus-5-5", effort: "low", baseURL: api.url });
    await expect(p.plan(input)).rejects.toThrow(/could not be used \(plan.places is empty/);
    expect(api.seen).toHaveLength(2);
    expect(api.seen[1].body.messages[0].content[0]).toEqual(api.seen[0].body.messages[0].content[0]);
    expect(api.seen[1].body.messages[0].content[1].text).toMatch(/could not be used:\n- plan.places is empty/);
  });

  it("plans without the fallback parameter when the API refuses it", async () => {
    const api = await fakeApi([
      () => ({ status: 400, body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "fallbacks: not available" } }) }),
      () => ({ status: 200, body: sse(raw) }),
    ]);
    const p = new AnthropicPlanner({ apiKey: "k", model: "claude-opus-5-5", effort: "medium", baseURL: api.url });
    const res = await p.plan(input);
    expect(res.raw.places).toHaveLength(2);
    expect(api.seen[1].body.fallbacks).toBeUndefined();
  });

  it("turns a rejected key into a clear message", async () => {
    const api = await fakeApi([() => ({ status: 401, body: JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }) })]);
    const p = new AnthropicPlanner({ apiKey: "bad", model: "claude-opus-5-5", effort: "medium", baseURL: api.url });
    await expect(p.plan(input)).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe("AnthropicPlanner.musicPrompt", () => {
  it("sends the scene at low effort and returns the cleaned prompt", async () => {
    const answer = { id: "msg_2", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn",
      content: [{ type: "text", text: '"Sparse cold strings over a low drone, 60 BPM, uneasy."\n\nThis fits the gate.' }],
      usage: { input_tokens: 300, output_tokens: 40 } };
    const api = await fakeApi([() => ({ status: 200, body: JSON.stringify(answer) })]);
    const p = new AnthropicPlanner({ apiKey: "test-key", model: "claude-opus-5-5", effort: "medium", baseURL: api.url });
    const out = await p.musicPrompt({ scene: "Mine, north", summary: "Ice-bound dwarf gate, black well", state: "normal", kind: "music", mood: "Mystery" });
    expect(out).toBe("Sparse cold strings over a low drone, 60 BPM, uneasy.");
    const { body } = api.seen[0];
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body.stream).toBeFalsy();
    expect(body.messages[0].content).toContain("Ice-bound dwarf gate");
    expect(body.messages[0].content).toContain("Mood: Mystery");
    expect(body.system).toMatch(/Describe sound, not the place/);
  });
});

describe("AnthropicPlanner.musicMoods", () => {
  it("asks in one batch and keeps only known keys and moods", async () => {
    const answer = { id: "msg_3", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn",
      content: [{ type: "text", text: '```json\n{"1": "Calm", "2": "Sleepy", "9": "Horror"}\n```' }], usage: { input_tokens: 100, output_tokens: 20 } };
    const api = await fakeApi([() => ({ status: 200, body: JSON.stringify(answer) })]);
    const p = new AnthropicPlanner({ apiKey: "test-key", model: "claude-opus-5-5", effort: "medium", baseURL: api.url });
    const got = await p.musicMoods([{ key: "a", text: "soft harp" }, { key: "b", text: "lullaby" }]);
    expect(got).toEqual({ moods: { a: "Calm" } });
    expect(api.seen).toHaveLength(1);
    expect(api.seen[0].body.messages[0].content).toBe("1: soft harp\n2: lullaby");
    expect(api.seen[0].body.output_config).toEqual({ effort: "low" });
  });
});

/** An API whose answers are written by the test, piece by piece. */
async function rawApi(handle: (n: number, res: import("node:http").ServerResponse) => void) {
  let n = 0;
  srv = createServer((req, res) => { req.resume(); req.on("end", () => handle(++n, res)); });
  await new Promise<void>((r) => srv!.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, count: () => n };
}
const booked: { purpose: string; usd: number; input_tokens: number; output_tokens: number }[] = [];
const make = (baseURL: string, more: Partial<AnthropicPlannerOptions> = {}) => {
  booked.length = 0;
  return new AnthropicPlanner({ apiKey: "k", model: "claude-opus-5-5", effort: "medium", baseURL, backoffMs: () => 5, onUsage: (u) => booked.push(u), ...more });
};
const stream = (res: import("node:http").ServerResponse) => res.writeHead(200, { "content-type": "text/event-stream" });
/** The answer up to its middle: message_start, block start, first half of the text. */
const firstHalf = () => sse(raw).split("\n\n").slice(0, 3).join("\n\n") + "\n\n";

describe("answers that do not come to their end", () => {
  it("books what was read and written when a plan is stopped, and says so", async () => {
    const api = await rawApi((_n, res) => { stream(res); res.write(firstHalf()); });
    const saved: string[] = [];
    const p = make(api.url, { saveAnswer: (t) => { saved.push(t); return "planner-answers/x.txt"; } });
    const ac = new AbortController();
    const run = p.plan(input, () => ac.abort(), ac.signal);
    await expect(run).rejects.toThrow("Planning was stopped.");
    expect(api.count()).toBe(1);
    expect(booked).toHaveLength(1);
    expect(booked[0].input_tokens).toBe(1200);
    expect(booked[0].output_tokens).toBeGreaterThan(raw.length / 2 / 4);
    expect(raw.startsWith(saved[0])).toBe(true);
  });

  it("does not repeat a dropped connection, books it and explains it", async () => {
    const api = await rawApi((_n, res) => { stream(res); res.write(firstHalf()); setTimeout(() => res.destroy(), 30); });
    await expect(make(api.url).plan(input)).rejects.toThrow(/broke off in the middle/);
    expect(api.count()).toBe(1);
    expect(booked).toHaveLength(1);
    await new Promise<void>((r) => srv!.close(() => r()));
    // Dropped before any answer: sent, so it may have been charged.
    const early = await rawApi((_n, res) => res.destroy());
    await expect(make(early.url).plan(input)).rejects.toThrow(/broke off before an answer/);
    expect(early.count()).toBe(1);
    expect(booked).toHaveLength(1);
    expect(booked[0].input_tokens).toBeGreaterThan(1000);
  });

  it("takes an answer that was closed early for broken, not for a short plan", async () => {
    const api = await rawApi((_n, res) => { stream(res); res.end(firstHalf()); });
    await expect(make(api.url).plan(input)).rejects.toThrow(/broke off in the middle/);
    expect(api.count()).toBe(1);
    expect(booked[0].output_tokens).toBeGreaterThan(1);
  });

  it("books nothing when the API cannot be reached", async () => {
    const api = await rawApi(() => undefined);
    await new Promise<void>((r) => srv!.close(() => r()));
    await expect(make(api.url).plan(input)).rejects.toThrow(/could not be reached/);
    expect(booked).toHaveLength(0);
  });

  it("gives up when nothing comes any more, but waits while the API pings", async () => {
    const api = await rawApi((n, res) => {
      stream(res);
      if (n > 1) return void res.write(firstHalf());
      let k = 0;
      const t = setInterval(() => { if (k++ < 8) return void res.write('event: ping\ndata: {"type":"ping"}\n\n'); clearInterval(t); res.end(sse(raw)); }, 50);
    });
    const p = make(api.url, { idleMs: 250 });
    expect((await p.plan(input)).raw.places).toHaveLength(2); // 400 ms of thinking
    await expect(p.plan(input)).rejects.toThrow(/sent nothing for/);
    expect(booked).toHaveLength(2);
  });

  it("asks again when the API is overloaded, a few times, without booking", async () => {
    const busy = { status: 529, body: JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }) };
    const api = await fakeApi([() => busy, () => ({ status: 200, body: sse(raw) }), () => busy]);
    const p = make(api.url);
    await p.plan(input);
    expect(api.seen).toHaveLength(2);
    expect(booked).toHaveLength(1);
    await expect(p.plan(input)).rejects.toThrow(/overloaded at the moment/);
    expect(api.seen).toHaveLength(5);
    expect(booked).toHaveLength(1);
  });

  it("explains an overload in the middle of an answer", async () => {
    const api = await rawApi((_n, res) => { stream(res); res.end(firstHalf() + 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'); });
    await expect(make(api.url).plan(input)).rejects.toThrow(/overloaded at the moment/);
    expect(api.count()).toBe(1);
    expect(booked).toHaveLength(1);
  });

  it("says what to do at the output limit, keeps the answer and does not pay for a second one", async () => {
    const api = await fakeApi([() => ({ status: 200, body: sse(raw.slice(0, 900), "max_tokens") })]);
    const saveAnswer = () => "planner-answers/x.txt";
    await expect(make(api.url, { maxTokens: 64_000, saveAnswer }).plan(input)).rejects.toThrow(/limit of 64000 tokens. What it wrote is kept on the server \(planner-answers\/x.txt in the data folder\). Raise PLANNER_MAX_TOKENS/);
    await expect(make(api.url, { maxTokens: 500_000 }).plan(input)).rejects.toThrow(/limit of 128000 tokens. Split the adventure/);
    expect(api.seen).toHaveLength(2);
    expect(api.seen[1].body.max_tokens).toBe(128_000);
  });

  it("reports other ends once and never reads them as a plan", async () => {
    for (const [stop, says] of [["refusal", /declined/], ["model_context_window_exceeded", /too long for this model/], ["pause_turn", /stopped before the plan was finished/]] as const) {
      const api = await fakeApi([() => ({ status: 200, body: sse(raw, stop) })]);
      await expect(make(api.url).plan(input)).rejects.toThrow(says);
      expect(api.seen).toHaveLength(1);
      await new Promise<void>((r) => srv!.close(() => r()));
    }
    srv = undefined;
  });

  it("makes no second attempt when the budget does not allow it", async () => {
    const api = await fakeApi([() => ({ status: 200, body: sse("{}") })]);
    await expect(make(api.url).plan(input, undefined, undefined, () => "The budget is used up.")).rejects.toThrow(/No second attempt: The budget is used up/);
    expect(api.seen).toHaveLength(1);
  });

  it("keeps a plan with a line it cannot read, and says which", async () => {
    const odd = JSON.parse(raw);
    odd.places[0].sounds[0].prompt = "";
    odd.places[0].planned_minutes = 12.5;
    const api = await fakeApi([() => ({ status: 200, body: sse(JSON.stringify(odd)) })]);
    const res = await make(api.url).plan(input);
    expect(api.seen).toHaveLength(1);
    expect(res.warnings!.join()).toMatch(/1 line of the planner's answer could not be read/);
  });

  it("keeps the moods found when a later batch fails", async () => {
    const msg = (text: string) => JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 100, output_tokens: 20 } });
    const api = await fakeApi([() => ({ status: 200, body: msg('{"1": "Calm"}') }), () => ({ status: 400, body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "no" } }) })]);
    const items = Array.from({ length: 100 }, (_, i) => ({ key: `t${i}`, text: "harp" }));
    const got = await make(api.url).musicMoods(items);
    expect(got.moods).toEqual({ t0: "Calm" });
    expect(got.problem).toMatch(/^20 of 100 tracks were not judged/);
  });
});
