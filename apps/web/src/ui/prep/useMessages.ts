// What the Adventure tab says: what it is busy with, what went wrong (with "Try again"), and short notes.

import { useRef, useState } from "preact/hooks";

export function useMessages() {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErrState] = useState<unknown>(null);
  /** What "Try again" on the error banner repeats. */
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const setErr = (e: unknown, again?: () => void) => { setErrState(e); setRetry(() => (e && again ? again : null)); };
  const [toastMsg, setToast] = useState<string | null>(null);
  const toastT = useRef<number | undefined>(undefined);
  const toast = (m: string) => { setToast(m); clearTimeout(toastT.current); toastT.current = window.setTimeout(() => setToast(null), 2200); };
  return { busy, setBusy, err, retry, setErr, toastMsg, toast };
}
export type Messages = ReturnType<typeof useMessages>;
