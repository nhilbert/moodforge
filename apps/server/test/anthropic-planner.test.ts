// The Anthropic adapter against a local stand-in for the Messages API (server-sent events).
// Checks the request it sends and how it reads the streamed answer; no network, no key.
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { DEFAULT_SETTING } from "@moodforge/domain";
import { AnthropicPlanner } from "../src/planner/anthropic";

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
    expect(reported.map((u) => [u.purpose, u.usd])).toEqual([["plan", 0.065], ["plan", 0.065]]);
  });

  it("counts a model without a known price at the highest price, so a budget errs on the safe side", async () => {
    const api = await fakeApi([() => ({ status: 200, body: sse(raw) })]);
    const reported: { usd: number }[] = [];
    const p = new AnthropicPlanner({ apiKey: "test-key", model: "claude-future-9", effort: "medium", baseURL: api.url, onUsage: (u) => reported.push(u) });
    const res = await p.plan(input);
    expect(res.usage!.usd).toBeNull(); // not shown as a price
    expect(reported[0].usd).toBe(0.13); // 1200 × $8 + 3000 × $40 per million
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
    expect(body.cache_control).toEqual({ type: "ephemeral" });
    expect(body.system).toContain('"fight_reason"');
    expect(body.system).toContain("water-drip:");
    expect(body.messages[0].content).toContain('<page number="3">');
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
    await expect(p.plan(input)).rejects.toThrow(/could not be used/);
    expect(api.seen).toHaveLength(2);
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
      content: [{ type: "text", text: '```json\n{"a": "Calm", "b": "Sleepy", "zz": "Horror"}\n```' }], usage: { input_tokens: 100, output_tokens: 20 } };
    const api = await fakeApi([() => ({ status: 200, body: JSON.stringify(answer) })]);
    const p = new AnthropicPlanner({ apiKey: "test-key", model: "claude-opus-5-5", effort: "medium", baseURL: api.url });
    const got = await p.musicMoods([{ key: "a", text: "soft harp" }, { key: "b", text: "lullaby" }]);
    expect(got).toEqual({ a: "Calm" });
    expect(api.seen).toHaveLength(1);
    expect(api.seen[0].body.messages[0].content).toBe("a: soft harp\nb: lullaby");
    expect(api.seen[0].body.output_config).toEqual({ effort: "low" });
  });
});
