// Several browsers and tabs in one test process: each browser has its own IndexedDB and localStorage,
// each tab its own copy of the app's modules (as in a real one), and all talk to one fake server.
// Tests use one browser at a time (`use`), because the app reads the globals of the page it runs in.
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { vi } from "vitest";
import type { Asset, Scene } from "@moodforge/domain";

export const sha = (n: number) => String(n).padStart(64, "0");
export const scene = (id: string, over: Partial<Scene> = {}): Scene => ({
  id, name: id, summary: "", default_mood: "Calm",
  slots: [{ state: "normal", pins: [], mode: "shuffle" }], soundscapes: [],
  pads: Array.from({ length: 8 }, (_, i) => ({ key: i + 1, label: "", asset_id: null })), ...over,
});
export const serverAsset = (n: number, over: Partial<Asset> = {}): Asset => ({
  id: `srv${n}`, kind: "music", title: `Song ${n}`, source: "generated", file: `f${n}`, format: "mp3", bytes: 4, status: "active",
  created_at: "2026-12-01", loudness_lufs: -20, audible_end_ms: 1000, sha256: sha(n), ...over,
});

function storage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k),
    key: (i) => [...m.keys()][i] ?? null, clear: () => m.clear(), get length() { return m.size; },
  };
}

export interface Browser { idb: IDBFactory; ls: Storage }
export const browser = (): Browser => ({ idb: new IDBFactory(), ls: storage() });
export function use(b: Browser) {
  globalThis.indexedDB = b.idb;
  (globalThis as { localStorage: Storage }).localStorage = b.ls;
}

/** Tabs opened so far: a sync they still had due would run in the next test, against its server. */
const open = new Set<{ stop(): void; request(ms?: number): void }>();
const closeTabs = () => { for (const s of open) { s.stop(); s.request = () => undefined; } open.clear(); };

/** Opens a tab: fresh modules on the browser's stored data. */
export async function tab(b: Browser) {
  use(b);
  vi.resetModules();
  const db = await import("../src/store/db");
  const { Library } = await import("../src/store/library");
  const { SceneSync } = await import("../src/store/sceneSync");
  const { setupStore } = await import("../src/store/setupStore");
  const { LiveController } = await import("../src/live/controller");
  const server = await import("../src/store/server");
  const lib = new Library();
  await lib.load();
  lib.fetcher = server.fetchLibraryFile;
  const sync = new SceneSync(lib);
  open.add(sync);
  const ctrl = new LiveController(lib);
  setupStore.subscribe((s) => ctrl.takeScenes(s.scenes));
  const stored = await setupStore.get();
  if (stored) ctrl.takeScenes(stored.scenes);
  return { db, lib, sync, ctrl, setupStore, server };
}
export type Tab = Awaited<ReturnType<typeof tab>>;

/** The library server, as far as the sync talks to it. */
export class FakeServer {
  doc = { version: 0, scenes: null as Scene[] | null };
  name = "Adventure";
  assets = new Map<string, Asset>();
  files = new Map<string, Blob>();
  /** Answers instead of the normal one, first match wins. */
  rules: { match: RegExp; method?: string; answer: (init: RequestInit) => Response | Promise<Response> }[] = [];
  log: string[] = [];
  private next = 900;

  add(a: Asset, file?: Blob) { this.assets.set(a.sha256!, a); if (file) this.files.set(a.sha256!, file); }
  count(re: RegExp) { return this.log.filter((l) => re.test(l)).length; }

  install() {
    closeTabs();
    globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input), m = init.method ?? "GET";
      this.log.push(`${m} ${url}`);
      const rule = this.rules.find((r) => r.match.test(url) && (!r.method || r.method === m));
      if (rule) return rule.answer(init);
      if (url.includes("/api/scenes/")) {
        const view = () => ({ ...this.doc, updated_at: "", name: this.name, assets: [...this.assets.values()].filter((a) => JSON.stringify(this.doc.scenes).includes(a.sha256!)) });
        if (m !== "PUT") return Response.json(structuredClone(view()));
        const b = JSON.parse(init.body as string) as { base: number; scenes: Scene[] };
        if (b.base !== this.doc.version) return Response.json({ error: "changed", code: "conflict" }, { status: 409 });
        this.doc = { version: this.doc.version + 1, scenes: b.scenes };
        return Response.json({ version: this.doc.version });
      }
      if (url.includes("/api/assets?") && m === "POST") {
        const q = new URL(url, "http://x").searchParams;
        const a = serverAsset(++this.next, { title: q.get("title")!, source: "imported" });
        this.add(a, init.body as Blob);
        return Response.json({ asset: a });
      }
      const at = url.match(/sha256\/([0-9a-f]{64})\/url/);
      if (at) return this.files.has(at[1]) ? Response.json({ url: `/files/${at[1]}` }) : Response.json({ error: "not found", code: "not_found" }, { status: 404 });
      const file = url.match(/\/files\/([0-9a-f]{64})/);
      if (file) return new Response(this.files.get(file[1])!, { headers: { "content-type": "audio/mpeg" } });
      if (url.includes("/api/health")) return Response.json({ ok: true, name: "moodforge", auth: false, generator: "x" });
      if (url.includes("/api/plays")) return Response.json({ ok: true });
      return Response.json({ error: `no answer for ${url}`, code: "not_found" }, { status: 404 });
    }) as typeof fetch;
  }
}
export const pause = (ms = 0) => new Promise((r) => setTimeout(r, ms));
