// A planned adventure on the fake server: the plan in short form, the files it has, and the answers
// the Adventure tab asks for. Costs nothing: an order only notes which lines were asked for.
import { DEFAULT_SETTING, type AdventureView, type Asset, type ItemProgress, type PlanItem, type PlanPlace } from "@moodforge/domain";
import { sha256 } from "../src/store/transfer";
import { serverAsset, type FakeServer } from "./browser";

/** Music for the normal state, generated, unless said otherwise. */
export const line = (id: string, over: Partial<PlanItem> = {}): PlanItem => ({
  id, key: id, layer: "music", state: "normal", label: id, prompt: `prompt of ${id}`, status: "generate", source: null, guess: false, asset_ids: [], ...over,
});
export const place = (id: string, items: PlanItem[], over: Partial<PlanPlace> = {}): PlanPlace => ({
  id, key: id, name: id, summary: "", page_from: 0, page_to: 0, mood: "Calm", planned_minutes: 0, optional: false,
  fight: { planned: false, reason: "" }, routes: [], soundscapes: [], items, ...over,
});
/** `extras` per line; every line costs 100 credits as long as it has no files. */
export function adventure(id: string, places: PlanPlace[], defaults: PlanItem[] = []): AdventureView {
  return {
    id, name: `Adventure ${id}`, setting: { ...DEFAULT_SETTING }, source: { filename: "a.txt", kind: "text", pages: ["text"], chars: 4 },
    planning: { status: "idle" }, planner_ready: true, created_at: "", updated_at: "",
    plan: { language: "English", structure: "", sections: [], places, defaults, planner: { provider: "x", model: "x", at: "" }, warnings: [] },
    extras: Object.fromEntries([...places.flatMap((p) => p.items), ...defaults].map((i) => [i.id, { credits: 100, take_credits: 100, assets: [] }])),
  };
}
const lineOf = (a: AdventureView, id: string) => [...a.plan!.places.flatMap((p) => p.items), ...a.plan!.defaults].find((i) => i.id === id)!;
/** The line gets files. */
export function fill(a: AdventureView, id: string, ...files: Asset[]) {
  lineOf(a, id).asset_ids.push(...files.map((f) => f.id));
  a.extras[id].assets.push(...files);
  a.extras[id].credits = 0;
}
export const progress = (a: AdventureView, id: string, state: ItemProgress["state"], over: Partial<ItemProgress> = {}) => {
  a.extras[id].progress = { state, done: state === "ready" ? 1 : 0, total: 1, ...over };
};

/** Answers for the adventure as it is at the time of the question. `ordered`: the lines of each order. */
export function serve(server: FakeServer, a: AdventureView) {
  const ordered: string[][] = [], music: { place: string; music: Record<string, unknown> }[] = [];
  const view = () => Response.json({ adventure: a });
  const at = (rest: string) => new RegExp(`/api/adventures/${a.id}${rest}$`);
  server.rules.push(
    { match: at("/progress"), answer: () => Response.json({ planning: a.planning, items: Object.fromEntries(Object.entries(a.extras).filter(([, x]) => x.progress).map(([k, x]) => [k, { ...x.progress, files: x.assets.length }])) }) },
    { match: at("/generate"), method: "POST", answer: (i) => { ordered.push((JSON.parse(i.body as string) as { items: string[] }).items); return view(); } },
    { match: at("/places/[^/]+"), method: "PATCH", answer: (i) => { const url = server.log.at(-1)!; music.push({ place: url.slice(url.lastIndexOf("/") + 1), ...(JSON.parse(i.body as string) as { music: Record<string, unknown> }) }); return view(); } },
    { match: at(""), method: "GET", answer: view },
    { match: /\/api\/assets\/srv\d+\/url$/, answer: () => { const id = server.log.at(-1)!.match(/srv\d+/)![0]; const f = [...server.assets.values()].find((x) => x.id === id)!; return Response.json({ url: `/files/${f.sha256}` }); } },
  );
  return { ordered, music };
}
/** A file in the server library, with content of its own. */
export async function libraryFile(server: FakeServer, n: number, over: Partial<Asset> = {}): Promise<Asset> {
  const blob = new Blob([`content of file ${n}`]);
  const a = serverAsset(n, { sha256: await sha256(blob), bytes: blob.size, ...over });
  server.add(a, blob);
  return a;
}
