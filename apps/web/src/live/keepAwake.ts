// Keeps the screen on while a session runs, whichever tab of the app is open: a locked phone stops the
// browser's audio.

import type { LiveController } from "./controller";

export function keepAwake(ctrl: Pick<LiveController, "t" | "subscribe">, nav: Partial<Pick<Navigator, "wakeLock">> = navigator, doc: Pick<Document, "visibilityState" | "addEventListener"> = document) {
  if (!nav.wakeLock) return;
  let lock: WakeLockSentinel | null = null;
  let asking = false;
  const take = async () => {
    if (lock || asking || !ctrl.t.started || doc.visibilityState !== "visible") return;
    asking = true;
    try {
      const l = await nav.wakeLock!.request("screen");
      lock = l;
      // The browser lets go of it when the app goes to the background; it is taken again on return.
      l.addEventListener("release", () => { if (lock === l) lock = null; });
    } catch { /* low battery, or not allowed: the screen follows the device's own setting */ }
    asking = false;
  };
  let started = false;
  ctrl.subscribe(() => { if (ctrl.t.started !== started) { started = ctrl.t.started; void take(); } });
  doc.addEventListener("visibilitychange", () => void take());
}
