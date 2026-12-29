// One way to show a failure on the preparation screens: what happened, in words the GM can
// act on, and the button that leads out (try again, settings). The live screen keeps its
// short toasts and never blocks play.

import { ApiError } from "../store/errors";

/** Opens the settings page from anywhere (App listens). */
export const openSettings = () => window.dispatchEvent(new CustomEvent("moodforge:nav", { detail: "settings" }));

/** Failures where repeating the same step cannot help until something else changes. */
const NO_RETRY = new Set(["generator_off", "budget", "invalid_file", "auth", "bad_request", "too_large", "not_found", "signin", "full"]);
/** Which settings-page section helps, if any. */
const SETTINGS_HELPS = new Set(["offline", "auth", "budget", "generator_off", "storage", "full"]);

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Problem({ err, onRetry, onDismiss }: { err: unknown; onRetry?: () => void; onDismiss?: () => void }) {
  if (!err) return null;
  const code = err instanceof ApiError ? err.code : null;
  const settings = code && SETTINGS_HELPS.has(code);
  return (
    <div class="banner err" role="alert">
      <span>{message(err)}</span>
      <span class="sp" />
      {onRetry && !(code && NO_RETRY.has(code)) && <button class="btn" onClick={onRetry}>Try again</button>}
      {settings && <button class="btn" onClick={openSettings}>{code === "budget" ? "Budget settings" : "Settings"}</button>}
      {code === "signin" && <button class="btn" onClick={() => location.reload()}>Reload the page</button>}
      {onDismiss && <button class="lnk" onClick={onDismiss}>Dismiss</button>}
    </div>
  );
}
