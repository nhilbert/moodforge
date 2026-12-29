// "Add a part" (ambience) and "Find a sound" (sounds) on the live screen: one component, so both
// panels work the same way. At the bottom of the panel:
// - up to three proposals: first what this browser already has (ambience: the place's other
//   backgrounds, then reachable places; sounds: pads of reachable places, then of other places),
//   then this place's items from the plan on the server (downloaded when the library has them,
//   generated after a confirmation with the credit estimate);
// - a field that searches the whole library (this browser and the server library; variants of one
//   ambience sound as a set), then offers "Find or generate" on the server, again asking before
//   anything costs credits.
// A chosen ambience part fades in; a chosen sound plays once and goes onto the first free key, else
// to the end of the scene's sound list (or, with `replace`, into that sound's place).

import { useEffect, useState } from "preact/hooks";
import { lengthInText, type AmbienceElement, type Asset, type AssetKind, type PlanItem, type Scene } from "@moodforge/domain";
import { ensureLocal, matchesQuery, serverLibrary, variantSets, wholeLibrary, type VariantSet } from "../store/variants";
import type { LiveController, Target } from "../live/controller";
import { adventures as api, download, preview, requestAndFetch, type AdventureView } from "../store/server";
import { codeOf } from "../store/errors";
import { ask } from "./Confirm";
import { message } from "./Problem";

export type FinderKind = "ambience" | "fx";

type Proposal =
  | { src: "local"; key: string; label: string; from: string; el?: AmbienceElement; asset?: string }
  | { src: "plan"; key: string; label: string; item: PlanItem; credits: number; stored: boolean };

const MAX_PROPOSALS = 3;
const fmtN = (n: number) => n.toLocaleString("en");

export function Finder({ c, kind, adventureId, inputId, placeholder, replace, onPlaced }: {
  c: LiveController; kind: FinderKind; adventureId?: string; inputId: string; placeholder: string;
  /** Sounds: the position whose sound the chosen one replaces. */
  replace?: number;
  onPlaced?: () => void;
}) {
  const sc = c.current!;
  const [adv, setAdv] = useState<AdventureView | null>(null);
  /** Why the server cannot be asked. */
  const [offline, setOffline] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);

  // The plan of the adventure on the live screen, for proposals not in this browser yet.
  useEffect(() => {
    if (!adventureId) return;
    let live = true;
    api.get(adventureId).then((a) => { if (live) { setAdv(a); setOffline(null); } }, (e) => { if (live) setOffline(codeOf(e) === "offline" ? "Server not reachable" : message(e).replace(/\.$/, "")); });
    return () => { live = false; };
  }, [adventureId, sc.id]);

  const busy = (key: string, text: string | null) =>
    setPending((p) => { const n = { ...p }; if (text) n[key] = text; else delete n[key]; return n; });
  const run = async (key: string, f: () => Promise<void>) => {
    setErr(null);
    try { await f(); } catch (e) { setErr((e as Error).message); } finally { busy(key, null); }
  };

  /** What happens with a chosen file: ambience fades in as a part, a sound plays and gets a pad. */
  // `at`: where it was asked for. Something that arrives after the place or state changed goes there
  // and does not play here.
  const use = async (label: string, assets: string[], at: Target, item?: PlanItem) => {
    if (kind === "ambience") {
      await c.addPart(item ? planElement(item, assets) : { id: "", label, type: "continuous", assets, default_on: true, level: 0.6, pan_range: 0.7 }, at);
      return;
    }
    const here = at.sceneId === c.s.sceneId;
    if (here) await c.fx(assets[0]);
    if (!(await c.assignPad(assets[0], label, here ? replace : undefined, at)) && !replace) c.toast(`“${label}” is in this scene's sounds already`);
    onPlaced?.();
  };

  const proposals = kind === "ambience" ? ambienceProposals(c, sc, adv) : soundProposals(c, sc, adv);

  const take = (p: Proposal) => run(p.key, async () => {
    const at = c.target();
    if (p.src === "local") {
      if (p.el) await c.addPart(p.el, at);
      else if (p.asset) await use(p.label, [p.asset], at);
      return;
    }
    let assets = adv!.extras[p.item.id]?.assets ?? [];
    if (!assets.length) {
      if (!(await ask({
        title: `Generate “${p.label}”?`,
        body: [`About ${fmtN(p.credits)} ElevenLabs credits (estimate).`, "Everything keeps playing; it is ready in a moment."],
        ok: "Generate",
      }))) return;
      busy(p.key, "starting…");
      await api.generate(adv!.id, [p.item.id]);
      assets = await waitForItem(adv!.id, p.item.id, (t) => busy(p.key, t));
    }
    busy(p.key, "downloading…");
    const local: Asset[] = [];
    for (const a of assets) local.push(await download(c.lib, a));
    await use(p.label, local.map((a) => a.id), at, p.item);
    setAdv(await api.get(adv!.id).catch(() => adv));
  });

  // Typed text: this browser first, then the server (library match or generation).
  const ql = q.trim().toLowerCase();
  const inUse = kind === "ambience" ? c.partAssets() : new Set<string>();
  // The whole library answers, not only this browser: what the server library holds is fetched when
  // it is chosen. For ambience, variants of one sound come as a set and become one part.
  const kinds: AssetKind[] = kind === "ambience" ? ["ambience_bed", "ambience_spot"] : ["fx", "ambience_spot"];
  const [serverLib, setServerLib] = useState<Asset[]>([]);
  useEffect(() => {
    if (ql.length < 2 || offline) return;
    let live = true;
    serverLibrary(kinds).then((l) => { if (live) setServerLib(l); }, () => undefined);
    return () => { live = false; };
  }, [ql.length >= 2, !!offline, kind]);
  const found = ql ? wholeLibrary(c.lib, serverLib, kinds).filter((f) => matchesQuery(f.asset, ql) && !(f.local && inUse.has(f.local.id))) : [];
  const hits: VariantSet[] = (kind === "ambience" ? variantSets(found) : found.map((f) => ({ key: f.asset.id, title: f.asset.title, items: [f] })))
    // Names that contain the words come before files that only mention them.
    .sort((a, b) => Number(matchesQuery({ title: b.title } as Asset, ql)) - Number(matchesQuery({ title: a.title } as Asset, ql)))
    .slice(0, 6);
  const addSet = (set: VariantSet) => run(`h:${set.key}`, async () => {
    const at = c.target();
    if (set.items.some((f) => !f.local)) busy(`h:${set.key}`, "fetching…");
    const local: Asset[] = [];
    for (const f of set.items) local.push(await ensureLocal(c.lib, f));
    setQ("");
    if (kind !== "ambience") { await use(set.title, [local[0].id], at); return; }
    const spot = local[0].kind !== "ambience_bed";
    await c.addPart({
      id: "", label: set.title, type: spot ? "occasional" : "continuous", assets: local.map((a) => a.id),
      default_on: true, level: 0.6, pan_range: 0.7, interval_s: spot ? [6, 20] : undefined,
    }, at);
  });
  const findOnServer = (text: string) => run("search", async () => {
    const at = c.target();
    busy("search", "checking the library…");
    const input = { kind: kind === "ambience" ? ("ambience_bed" as const) : ("fx" as const), description: text };
    const pre = await preview(input);
    if (pre.estimated_credits > 0 && !(await ask({
      title: `Generate “${text}”?`,
      body: [`Nothing close enough in the library. About ${fmtN(pre.estimated_credits)} ElevenLabs credits (estimate).`,
        kind === "fx" ? (lengthInText(text) ? `Length: ${lengthInText(text)} s.` : "Length: chosen by the generator, often about a second. Add a length to the text, like “6 s”, to set one.") : "",
        "Everything keeps playing; it is ready in a moment."].filter(Boolean),
      ok: "Generate",
    }))) return;
    const got = await requestAndFetch(c.lib, input, (t) => busy("search", t));
    const ids = got.flatMap((g) => g.assets.map((a) => a.id));
    if (!ids.length) throw new Error(got.find((g) => g.error)?.error ?? "Nothing came back from the server.");
    setQ("");
    await use(text, ids, at);
  });

  const what = kind === "ambience" ? "part" : "sound";
  return (
    <div class="finder">
      <div class="props">
        {proposals.map((p) => (
          <button key={p.key} class={`prop ${p.src}`} disabled={!!pending[p.key]} onClick={() => void take(p)}
            title={p.src === "local" ? `From ${p.from}` : p.stored ? "In the library: download and use" : `Generate, about ${fmtN(p.credits)} credits`}>
            + {p.label}
            <small>{pending[p.key] ?? (p.src === "local" ? p.from : p.stored ? "library" : `~${fmtN(p.credits)} cr`)}</small>
          </button>
        ))}
        {!proposals.length && <span class="foot">{adventureId && offline ? `${offline}: only ${what}s stored here can be added.` : `No ${what} proposals for this place.`}</span>}
      </div>
      <div class="srch">
        <input id={inputId} type="search" placeholder={placeholder} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} autocomplete="off" />
        <div class="hits">
          {hits.map((set) => {
            const n = set.items.length, here = set.items.every((f) => f.local);
            return (
              <button key={set.key} disabled={!!pending[`h:${set.key}`]} onClick={() => void addSet(set)}
                title={set.items[0].asset.description || set.title}>
                {kind === "ambience" ? "+" : "▶"} {set.title}
                <span style={{ color: "var(--b-dim)" }}>
                  {n > 1 ? ` · ${n} variants, one part` : ""} · {pending[`h:${set.key}`] ?? (here ? "stored here" : "in the library")}
                </span>
              </button>
            );
          })}
          {ql && !offline && (
            <button disabled={!!pending.search} onClick={() => void findOnServer(q.trim())}>
              {pending.search ? `“${q.trim()}”: ${pending.search}` : <>⌕ Find or generate “{q.trim()}” <span style={{ color: "var(--b-dim)" }}>· asks before it costs credits</span></>}
            </button>
          )}
          {ql && offline && !hits.length && <div class="none">Nothing stored here. {offline}.</div>}
        </div>
      </div>
      {err && <p class="foot finder-err">{err}</p>}
    </div>
  );
}

/** Places in proposal order: this one, the ways from here, then the rest. */
function placesInOrder(c: LiveController, sc: Scene): Scene[] {
  const routes = new Set(sc.routes ?? []);
  return [sc, ...c.scenes.filter((x) => routes.has(x.id)), ...c.scenes.filter((x) => x.id !== sc.id && !routes.has(x.id))];
}

const isLocal = (c: LiveController, id: string) => c.lib.get(id)?.status === "active";

function ambienceProposals(c: LiveController, sc: Scene, adv: AdventureView | null): Proposal[] {
  const out: Proposal[] = [];
  const running = c.soundscape();
  const inUse = c.partAssets();
  const seen = new Set((running?.elements ?? []).map((e) => e.label.toLowerCase()));
  for (const scene of placesInOrder(c, sc)) {
    for (const bed of scene.soundscapes) {
      if (bed.id === running?.id) continue;
      for (const el of bed.elements) {
        const k = el.label.toLowerCase();
        if (seen.has(k) || !el.assets.length || el.assets.some((a) => inUse.has(a)) || !el.assets.every((a) => isLocal(c, a))) continue;
        seen.add(k);
        out.push({ src: "local", key: `l:${el.id}`, label: el.label, from: scene.id === sc.id ? bed.name : scene.name, el });
        if (out.length >= MAX_PROPOSALS) return out;
      }
    }
  }
  const loaded = new Set(sc.soundscapes.flatMap((b) => b.elements.map((e) => e.id)));
  return [...out, ...planProposals(adv, placesInOrder(c, sc), "ambience", (i) => loaded.has(i.id) || seen.has(i.label.toLowerCase()), MAX_PROPOSALS - out.length)];
}

function soundProposals(c: LiveController, sc: Scene, adv: AdventureView | null): Proposal[] {
  const out: Proposal[] = [];
  const onPads = new Set(sc.pads.map((p) => p.asset_id).filter(Boolean));
  const seen = new Set(sc.pads.filter((p) => p.asset_id).map((p) => p.label.toLowerCase()));
  for (const scene of placesInOrder(c, sc).slice(1)) {
    for (const p of scene.pads) {
      const k = p.label.toLowerCase();
      if (!p.asset_id || onPads.has(p.asset_id) || seen.has(k) || !isLocal(c, p.asset_id)) continue;
      seen.add(k);
      out.push({ src: "local", key: `l:${scene.id}:${p.key}`, label: p.label || c.lib.get(p.asset_id)?.title || "Sound", from: scene.name, asset: p.asset_id });
      if (out.length >= MAX_PROPOSALS) return out;
    }
  }
  return [...out, ...planProposals(adv, placesInOrder(c, sc), "fx", (i) => seen.has(i.label.toLowerCase()), MAX_PROPOSALS - out.length)];
}

/**
 * Items of one layer from the plan that are not on the live screen yet: this place's first, then
 * those of the ways from here, then of the other places.
 */
function planProposals(adv: AdventureView | null, scenes: Scene[], layer: "ambience" | "fx", skip: (i: PlanItem) => boolean, n: number): Proposal[] {
  if (n <= 0 || !adv?.plan) return [];
  const out: Proposal[] = [];
  const labels = new Set<string>();
  for (const sc of scenes) {
    const place = adv.plan.places.find((p) => p.id === sc.id && !p.removed);
    for (const item of place?.items ?? []) {
      const k = item.label.toLowerCase();
      if (item.layer !== layer || item.removed || skip(item) || labels.has(k)) continue;
      labels.add(k);
      const x = adv.extras[item.id];
      out.push({ src: "plan", key: `p:${item.id}`, label: item.label, item, credits: x?.credits ?? 0, stored: !!x?.assets.length });
      if (out.length >= n) return out;
    }
  }
  return out;
}

function planElement(i: PlanItem, assets: string[]): AmbienceElement {
  const type = i.element?.type ?? "continuous";
  return {
    id: i.id, label: i.label, type, assets, default_on: true, level: 0.6, pan_range: 0.7,
    interval_s: type === "occasional" ? i.element?.interval_s ?? [6, 20] : undefined,
  };
}

/** Polls the adventure until the item's generation is done; returns its server assets. */
async function waitForItem(advId: string, itemId: string, progress: (t: string) => void): Promise<Asset[]> {
  const t0 = Date.now();
  while (Date.now() - t0 < 10 * 60_000) {
    await new Promise((r) => setTimeout(r, 1500));
    const x = (await api.get(advId)).extras[itemId];
    const p = x?.progress;
    if (p?.state === "failed" && !x.assets.length) throw new Error(p.error ?? "Generation failed.");
    if (x?.assets.length && (!p || p.state === "ready")) return x.assets;
    progress(p ? `${p.state === "queued" ? "queued" : "generating"} ${p.done}/${p.total} · ${Math.round((Date.now() - t0) / 1000)} s` : "waiting…");
  }
  throw new Error("Generation is taking longer than 10 minutes. It goes on on the server; it can be added later.");
}
