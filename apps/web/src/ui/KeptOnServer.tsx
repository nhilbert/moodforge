// Settings card: the adventures and hand-built scenes on the server, with the earlier versions of
// their scenes to go back to, and Delete.

import { useEffect, useState } from "preact/hooks";
import type { SceneVersion } from "@moodforge/domain";
import type { LiveController } from "../live/controller";
import { deleteAdventure, restoreScenes } from "../store/kept";
import type { SceneSync } from "../store/sceneSync";
import { adventures, scenesDoc, type AdventureSummary } from "../store/server";
import { ask } from "./Confirm";
import { Problem } from "./Problem";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function KeptOnServer({ sync, ctrl, openId }: { sync: SceneSync; ctrl: LiveController; openId?: string }) {
  const [list, setList] = useState<AdventureSummary[] | null>(null);
  const [versions, setVersions] = useState<{ id: string; current: number; list: SceneVersion[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const run = async (label: string, f: () => Promise<void>) => {
    setErr(null); setDone(""); setBusy(label);
    try { await f(); } catch (e) { setErr(e); } finally { setBusy(null); }
  };
  const load = async () => setList(await adventures.list());
  useEffect(() => { void load().catch(setErr); }, []);
  const show = async (id: string) => { const v = await scenesDoc.versions(id); setVersions({ id, current: v.current, list: v.versions }); };

  const restore = async (a: AdventureSummary, v: SceneVersion) => {
    if (!(await ask({
      title: `Go back to the scenes of ${when(v.updated_at)}?`,
      body: [`“${a.name}” gets the scenes as they were then, on every device. The scenes as they are now stay in the list of versions.`],
      ok: "Go back",
    }))) return;
    await run("Going back…", async () => {
      await restoreScenes(sync, a.id, v.version);
      await show(a.id);
      setDone(`“${a.name}” has the scenes of ${when(v.updated_at)} again.`);
    });
  };
  const remove = async (a: AdventureSummary) => {
    const hand = a.kind === "hand";
    if (!(await ask({
      title: `Delete “${a.name}”?`,
      body: [
        hand ? "Its scenes and their earlier versions are deleted on the server, for every device." : "Its text, its plan, its scenes and their earlier versions are deleted on the server, for every device.",
        ...(a.id === openId ? ["Its scenes are the ones open here: they are removed from this device, and what plays stops."] : []),
        "Sounds made for it stay in the library. Backups of the server still hold it until they expire.",
        "This cannot be undone.",
      ],
      ok: "Delete", danger: true,
    }))) return;
    await run("Deleting…", async () => {
      if (await deleteAdventure(a.id)) ctrl.stopNow();
      setVersions(null);
      setDone(`“${a.name}” is deleted.`);
      await load();
    });
  };

  if (!list?.length && !err) return null;
  return (
    <section class="card">
      <h2>Adventures on the server</h2>
      <p class="hint">Every adventure and every set of hand-built scenes. The server keeps the last 20 versions of the scenes, for the day something went wrong.</p>
      <Problem err={err} onDismiss={() => setErr(null)} />
      <dl class="form">
        {list?.map((a) => [
          <dt key={a.id}>{a.name}</dt>,
          <dd key={`${a.id}-do`}>
            <div class="inl">
              <span class="hint">{a.kind === "hand" ? "built by hand" : `${a.pages} ${a.pages === 1 ? "page" : "pages"}`}{a.id === openId ? " · open here" : ""}</span>
              <button class="lnk" disabled={!!busy} aria-expanded={versions?.id === a.id} aria-label={`Earlier versions of ${a.name}`}
                onClick={() => (versions?.id === a.id ? setVersions(null) : void run("Loading…", () => show(a.id)))}>Earlier versions</button>
              <button class="lnk" disabled={!!busy} aria-label={`Delete ${a.name}`} onClick={() => void remove(a)}>Delete…</button>
            </div>
            {versions?.id === a.id && (versions.list.length ? (
              <ul>
                {versions.list.map((v) => (
                  <li key={v.version}>
                    {when(v.updated_at)} · {v.scenes ? `${v.scenes} ${v.scenes === 1 ? "scene" : "scenes"}: ${v.names.slice(0, 4).join(", ")}${v.scenes > 4 ? ", …" : ""}` : "no scenes"}{" "}
                    {v.version === versions.current ? <b>now</b> : <button class="lnk" disabled={!!busy} onClick={() => void restore(a, v)}>Go back to this</button>}
                  </li>
                ))}
              </ul>
            ) : <p class="hint">No scenes were saved yet.</p>)}
          </dd>,
        ])}
      </dl>
      {(busy || done) && <p class="hint" role="status">{busy ?? done}</p>}
    </section>
  );
}
