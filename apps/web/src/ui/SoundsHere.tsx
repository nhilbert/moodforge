// Before "Start session": how many of the scenes' sounds are really on this device, so a session
// without network does not start with gaps nobody knew of. Looks at the stored files themselves.

import { useEffect, useMemo, useState } from "preact/hooks";
import { sceneAssets, type Scene } from "@moodforge/domain";
import type { Library } from "../store/library";

export function SoundsHere({ lib, scenes }: { lib: Library; scenes: Scene[] }) {
  const [, force] = useState(0);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { const off = lib.onChange(() => force((n) => n + 1)); return () => { off(); }; }, [lib]);
  const ids = useMemo(() => [...new Set(scenes.flatMap(sceneAssets))], [scenes]);
  useEffect(() => {
    let live = true;
    void lib.check(ids).catch(() => undefined).then(() => { if (live) setChecked(true); });
    return () => { live = false; };
  }, [ids]);
  if (!ids.length || !checked) return null;
  const away = ids.filter((id) => { const a = lib.get(id); return !a || a.remote; });
  if (!away.length) return <p data-testid="sounds-here">{ids.length === 1 ? "The one sound of these scenes is" : `All ${ids.length} sounds are`} in this browser.</p>;
  const fetchable = away.filter((id) => lib.get(id));
  const why = fetchable.map((id) => lib.why(id)?.text).find(Boolean);
  const fetch = async () => {
    setBusy("Fetching…");
    try { await lib.fetchAll(fetchable, (done, total) => setBusy(`Fetching ${Math.min(done + 1, total)} of ${total}…`), true); }
    finally { setBusy(null); }
  };
  return (
    <p data-testid="sounds-here" role="status">
      <b>{ids.length - away.length} of {ids.length} sounds are in this browser.</b>{" "}
      {fetchable.length ? <button class="lnk" disabled={!!busy} onClick={() => void fetch()}>{busy ?? `Fetch the other ${fetchable.length}`}</button> : "The others are gone from the library."}
      {why && !busy && <><br />{why}</>}
    </p>
  );
}
