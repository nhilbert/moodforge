// The live screen's ambience card: which background plays, its parts (switch and level), and
// "Add a part" with up to three proposals. Proposals come
// first from this browser (parts of the place's other backgrounds, then of places reachable from
// here), then from the plan on the server (this place's parts not loaded yet: downloaded when the
// library has them, generated after a confirmation with the cost otherwise).

import { useEffect, useRef, useState } from "preact/hooks";
import { everyText, type AmbienceElement, type Asset, type PlanItem, type Scene } from "@moodforge/domain";
import type { LiveController } from "../live/controller";
import { adventures as api, download, preview, requestAndFetch, type AdventureView } from "../store/server";
import { ask } from "./Confirm";

type Proposal =
  | { kind: "local"; key: string; label: string; from: string; el: AmbienceElement }
  | { kind: "plan"; key: string; label: string; item: PlanItem; credits: number; stored: boolean };

const MAX_PROPOSALS = 3;
const fmtN = (n: number) => n.toLocaleString("en");

export function AmbienceCard({ c, adventureId, searchId }: { c: LiveController; adventureId?: string; searchId: string }) {
  const sc = c.current!;
  const scape = c.soundscape();
  const [adv, setAdv] = useState<AdventureView | null>(null);
  const [offline, setOffline] = useState(false);
  const [pending, setPending] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const [picker, setPicker] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // The plan of the adventure on the live screen, for proposals that are not in this browser yet.
  useEffect(() => {
    if (!adventureId) return;
    let live = true;
    api.get(adventureId).then((a) => { if (live) { setAdv(a); setOffline(false); } }, () => { if (live) setOffline(true); });
    return () => { live = false; };
  }, [adventureId, sc.id]);

  const busy = (key: string, text: string | null) =>
    setPending((p) => { const n = { ...p }; if (text) n[key] = text; else delete n[key]; return n; });

  const run = async (key: string, f: () => Promise<void>) => {
    setErr(null);
    try { await f(); } catch (e) { setErr((e as Error).message); } finally { busy(key, null); }
  };

  const proposals = buildProposals(c, sc, adv);

  const take = (p: Proposal) => run(p.key, async () => {
    if (p.kind === "local") { await c.addPart(p.el); return; }
    let assets = adv!.extras[p.item.id]?.assets ?? [];
    if (!assets.length) {
      if (!(await ask({
        title: `Generate “${p.label}”?`,
        body: [`About ${fmtN(p.credits)} ElevenLabs credits (estimate).`, "Everything keeps playing; the part fades in when it is ready."],
        ok: "Generate",
      }))) return;
      busy(p.key, "starting…");
      await api.generate(adv!.id, [p.item.id]);
      assets = await waitForItem(adv!.id, p.item.id, (t) => busy(p.key, t));
    }
    busy(p.key, "downloading…");
    const local: Asset[] = [];
    for (const a of assets) local.push(await download(c.lib, a));
    await c.addPart(planElement(p.item, local.map((a) => a.id)));
    setAdv(await api.get(adv!.id).catch(() => adv));
  });

  // Typed text: parts stored here first, then the server (library match or generation).
  const ql = q.trim().toLowerCase();
  const inUse = c.partAssets();
  const hits = ql ? c.lib.byKind("ambience_bed", "ambience_spot").filter((a) => !inUse.has(a.id) && a.title.toLowerCase().includes(ql)).slice(0, 4) : [];
  const findOnServer = (text: string) => run("search", async () => {
    busy("search", "checking the library…");
    const input = { kind: "ambience_bed" as const, description: text };
    const pre = await preview(input);
    if (pre.estimated_credits > 0 && !(await ask({
      title: `Generate “${text}”?`,
      body: [`Nothing close enough in the library. About ${fmtN(pre.estimated_credits)} ElevenLabs credits (estimate).`, "Everything keeps playing; the part fades in when it is ready."],
      ok: "Generate",
    }))) return;
    const got = await requestAndFetch(c.lib, input, (t) => busy("search", t));
    const ids = got.flatMap((g) => g.assets.map((a) => a.id));
    if (!ids.length) throw new Error(got.find((g) => g.error)?.error ?? "Nothing came back from the server.");
    setQ("");
    await c.addPart({ id: "", label: text, type: "continuous", assets: ids, default_on: true, level: 0.6, pan_range: 0.7 });
  });

  return (
    <div class="card amb">
      <div class="amb-head">
        <span class="amb-tag">Ambience</span>
        <div class="amb-pick">
          <button class="amb-cur" aria-haspopup="menu" aria-expanded={picker} onClick={() => setPicker(!picker)} title="Switch the whole background">
            {scape?.name ?? "No background"}{c.s.scapeSceneId && c.s.scapeSceneId !== sc.id && <small> from {c.scene(c.s.scapeSceneId)?.name}</small>} ▾
          </button>
          {picker && <BackgroundMenu c={c} sc={sc} close={() => setPicker(false)} />}
        </div>
        <span class="amb-count">{scape ? `${scape.elements.filter((e) => c.elementOn(e)).length} of ${scape.elements.length} on` : ""}</span>
      </div>

      <div class="els">
        {scape?.elements.map((e) => <PartRow key={e.id} c={c} e={e} />)}
        {!scape?.elements.length && <p class="foot">No parts in this background. Add one below.</p>}
      </div>

      <div class="amb-foot">
      <div class="amb-add">
        <span class="lbl">Add</span>
        {proposals.map((p) => (
          <button key={p.key} class={`prop ${p.kind}`} disabled={!!pending[p.key]} onClick={() => void take(p)}
            title={p.kind === "local" ? `From ${p.from}` : p.stored ? "In the library: download and add" : `Generate, about ${fmtN(p.credits)} credits`}>
            + {p.label}
            <small>{pending[p.key] ?? (p.kind === "local" ? p.from : p.stored ? "library" : `~${fmtN(p.credits)} cr`)}</small>
          </button>
        ))}
        {!proposals.length && <span class="foot">{adventureId && offline ? "Server not reachable: only parts stored here can be added." : "No proposals for this place."}</span>}
      </div>
      <div class="srch amb-srch">
        <input id={searchId} type="search" placeholder="Add a part, e.g. rain (A)" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} autocomplete="off" />
        <div class="hits">
          {hits.map((a) => <button key={a.id} onClick={() => { setQ(""); void c.addElement(a); }}>+ {a.title} <span style={{ color: "var(--b-dim)" }}>· stored here</span></button>)}
          {ql && !offline && (
            <button disabled={!!pending.search} onClick={() => void findOnServer(q.trim())}>
              {pending.search ? `“${q.trim()}”: ${pending.search}` : <>⌕ Find or generate “{q.trim()}” <span style={{ color: "var(--b-dim)" }}>· asks before it costs credits</span></>}
            </button>
          )}
          {ql && offline && !hits.length && <div class="none">Nothing stored here, and the server is not reachable.</div>}
        </div>
      </div>
      {err && <p class="foot amb-err">{err}</p>}
      </div>
    </div>
  );
}

/** Up to three parts to add: this browser first (free, offline), then the plan on the server. */
function buildProposals(c: LiveController, sc: Scene, adv: AdventureView | null): Proposal[] {
  const out: Proposal[] = [];
  const running = c.soundscape();
  const inUse = c.partAssets();
  const seen = new Set((running?.elements ?? []).map((e) => e.label.toLowerCase()));
  const routes = new Set(sc.routes ?? []);
  const order = [sc, ...c.scenes.filter((x) => routes.has(x.id)), ...c.scenes.filter((x) => x.id !== sc.id && !routes.has(x.id))];
  for (const scene of order) {
    for (const bed of scene.soundscapes) {
      if (bed.id === running?.id) continue;
      for (const el of bed.elements) {
        const k = el.label.toLowerCase();
        if (seen.has(k) || !el.assets.length || el.assets.some((a) => inUse.has(a)) || !el.assets.every((a) => c.lib.get(a)?.status === "active")) continue;
        seen.add(k);
        out.push({ kind: "local", key: `l:${el.id}`, label: el.label, from: scene.id === sc.id ? bed.name : scene.name, el });
        if (out.length >= MAX_PROPOSALS) return out;
      }
    }
  }
  const place = adv?.plan?.places.find((p) => p.id === sc.id && !p.removed);
  const loaded = new Set(sc.soundscapes.flatMap((b) => b.elements.map((e) => e.id)));
  for (const item of place?.items ?? []) {
    if (item.layer !== "ambience" || item.removed || loaded.has(item.id) || seen.has(item.label.toLowerCase())) continue;
    const x = adv!.extras[item.id];
    seen.add(item.label.toLowerCase());
    out.push({ kind: "plan", key: `p:${item.id}`, label: item.label, item, credits: x?.credits ?? 0, stored: !!x?.assets.length });
    if (out.length >= MAX_PROPOSALS) break;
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
  throw new Error("Generation is taking longer than 10 minutes. It goes on on the server; the part can be added later.");
}

/** One part: switch, name, how it plays, level. */
function PartRow({ c, e }: { c: LiveController; e: AmbienceElement }) {
  const on = c.elementOn(e);
  const now = Date.now();
  const next = c.engineRef?.spotNextAt(e.id) ?? 0;
  const pinged = now - (c.t.pinged[e.id] ?? 0) < 700;
  const kd = e.type === "continuous" ? "continuous"
    : `${everyText(e.interval_s ?? [8, 20])}${on && next > now ? ` · next ${Math.ceil((next - now) / 1000)} s` : ""}`;
  return (
    <div class={`el ${on ? "" : "off"} ${pinged ? "ping" : ""}`}>
      <button class={`sw ${on ? "on" : ""}`} onClick={() => void c.toggleElement(e.id)} aria-label={`${on ? "Switch off" : "Switch on"} ${e.label}`} />
      <span class="nm">{e.label}</span>
      <span class="kd">{kd}</span>
      <input type="range" min="0" max="100" value={Math.round(c.elementLevel(e) * 100)} aria-label={`${e.label} level`}
        onInput={(ev) => c.setElementLevel(e.id, +(ev.target as HTMLInputElement).value / 100)} />
    </div>
  );
}

/** Whole-background switch: this place first, then the ways from here, then everything else. */
function BackgroundMenu({ c, sc, close }: { c: LiveController; sc: Scene; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    setTimeout(() => document.addEventListener("click", h));
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("click", h); document.removeEventListener("keydown", k); };
  }, []);
  const routes = new Set(sc.routes ?? []);
  const groups: [string, Scene[]][] = [
    ["This place", [sc]],
    ["Ways from here", c.scenes.filter((x) => routes.has(x.id))],
    ["Other places", c.scenes.filter((x) => x.id !== sc.id && !routes.has(x.id))],
  ];
  const cur = c.s.soundscapeId ?? c.soundscape()?.id;
  return (
    <div class="amb-menu" role="menu" ref={ref}>
      {groups.filter(([, list]) => list.some((x) => x.soundscapes.length)).map(([title, list]) => (
        <div key={title}>
          <h6>{title}</h6>
          {list.flatMap((scene) => scene.soundscapes.map((b) => (
            <button key={b.id} role="menuitem" class={b.id === cur ? "on" : ""} onClick={() => { close(); void c.switchSoundscape(scene.id, b.id); }}>
              {b.name}{scene.id !== sc.id && <small>{scene.name}</small>}
            </button>
          )))}
        </div>
      ))}
    </div>
  );
}
