// Sounds of the scenes that could not be sent to the server, above the preparation screens, with the
// ways out: try again, or take the sound out of the scenes. Everything else is in step meanwhile.

import { useEffect, useState } from "preact/hooks";
import type { SceneSync } from "../store/sceneSync";
import { ask } from "./Confirm";
import { message } from "./Problem";

export function SyncNotice({ sync }: { sync: SceneSync }) {
  const [, force] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { const off = sync.onChange(() => force((n) => n + 1)); return () => { off(); }; }, [sync]);
  const stuck = sync.stuck();
  if (!stuck.length) return null;
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await f(); } catch (e) { setErr(message(e)); } finally { setBusy(false); }
  };
  const remove = async (id: string, title: string) => {
    if (await ask({ title: `Take “${title}” out of the scenes?`, body: ["The file stays in this browser's library."], ok: "Take it out", danger: true })) await run(() => sync.takeOut(id));
  };
  return (
    <div class="banner err sync-note" role="alert" style={{ margin: "0 16px 10px" }}>
      <span>
        {stuck.length === 1 ? "One sound of your scenes is" : `${stuck.length} sounds of your scenes are`} only in this browser; your other devices play without {stuck.length === 1 ? "it" : "them"}.
        {stuck.slice(0, 5).map((x) => (
          <span key={x.asset.id} style={{ display: "block" }}><b>{x.asset.title}</b>: {x.text} <button class="lnk" disabled={busy} onClick={() => void remove(x.asset.id, x.asset.title)}>Take it out of the scenes</button></span>
        ))}
        {stuck.length > 5 && <span style={{ display: "block" }}>and {stuck.length - 5} more</span>}
        {err && <span style={{ display: "block" }}>{err}</span>}
      </span>
      <span class="sp" />
      <button class="btn" disabled={busy} onClick={() => void run(() => sync.retryStuck())}>{busy ? "Sending…" : "Try again"}</button>
    </div>
  );
}
