// The live screen's messages, on every tab: ordinary ones on the live screen only, what went wrong
// everywhere (a session runs on while the GM looks at the library). The boxes are always in the page, so
// a screen reader announces what appears in them.

import { useEffect, useState } from "preact/hooks";
import type { LiveController } from "../live/controller";

export function LiveToast({ c, live }: { c: LiveController; /** The live screen shows. */ live: boolean }) {
  const [, force] = useState(0);
  useEffect(() => c.subscribe(() => force((n) => n + 1)), [c]);
  const now = Date.now();
  const text = live && c.t.toast && now < c.t.toast.until ? c.t.toast.text : "";
  const error = c.t.error && now < c.t.error.until ? c.t.error.text : "";
  return (
    <div class="live-toasts">
      <div class={`toast ${text ? "on" : ""}`} role="status">{text}</div>
      <div class={`toast err ${error ? "on" : ""}`} role="status">
        {error && <><span>{error}</span><button aria-label="Close this message" onClick={() => c.dismissError()}>✕</button></>}
      </div>
    </div>
  );
}
