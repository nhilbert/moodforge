// Polling asks for the small progress answer; the whole adventure is fetched only when it says something new.
import { afterEach, describe, expect, it, vi } from "vitest";
import { adventures, isNews, type AdventureView, type AdventureProgress } from "../src/store/server";

const asset = { id: "a1" } as never;
const view = (progress: object, assets: never[] = []) => ({
  id: "adv", planning: { status: "idle" }, extras: { i1: { credits: 0, take_credits: 0, progress, assets }, i2: { credits: 28, take_credits: 28, assets: [] } },
}) as unknown as AdventureView;
const running = { state: "generating", done: 0, total: 2 };
const answer = (items: object, planning: object = { status: "idle" }) => ({ planning, items }) as unknown as AdventureProgress;

afterEach(() => vi.unstubAllGlobals());

describe("news about an adventure", () => {
  it("is a state, a count, a file, a line or the planning that changed", () => {
    const v = view(running);
    expect(isNews(v, answer({ i1: { ...running, files: 0 } }))).toBe(false);
    expect(isNews(v, answer({ i1: { ...running, done: 1, files: 1 } }))).toBe(true);
    expect(isNews(v, answer({ i1: { ...running, files: 1 } }))).toBe(true);
    expect(isNews(v, answer({ i1: { ...running, files: 0 }, i2: { ...running, files: 0 } }))).toBe(true);
    expect(isNews(v, answer({ i1: { ...running, files: 0 } }, { status: "running" }))).toBe(true);
    expect(isNews(view(running, [asset]), answer({ i1: { ...running, files: 1 } }))).toBe(false);
  });

  it("fetches the whole adventure only then, and always from a server without the small answer", async () => {
    const asked: string[] = [];
    let progress: () => Response = () => Response.json(answer({ i1: { ...running, files: 0 } }));
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.startsWith("/api/adventures")) asked.push(url); // the client also asks how the server is
      return url.endsWith("/progress") ? progress() : Response.json({ adventure: view({ ...running, done: 1 }) });
    });
    expect(await adventures.news(view(running))).toBeUndefined();
    expect(asked).toEqual(["/api/adventures/adv/progress"]);
    progress = () => Response.json({ error: "not found", code: "not_found" }, { status: 404 });
    expect((await adventures.news(view(running)))?.extras.i1.progress?.done).toBe(1);
    progress = () => Response.json({ error: "no", code: "auth" }, { status: 401 });
    await expect(adventures.news(view(running))).rejects.toThrow("no");
  });
});
