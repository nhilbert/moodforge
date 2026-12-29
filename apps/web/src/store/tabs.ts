// What the open tabs of one browser tell each other: they share the stored scenes and files, but
// each holds its own copy in memory. A tab that changes something says so; the others read it again.

export type Told =
  | { is: "setup" }
  /** A file's entry was added, changed or deleted. */
  | { is: "asset"; id: string }
  /** Everything stored in this browser was deleted. */
  | { is: "cleared" };

const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("moodforge");
// Node (tests): an open channel must not keep the process alive.
(channel as unknown as { unref?: () => void } | null)?.unref?.();

export const tellTabs = (m: Told) => channel?.postMessage(m);

/** Calls `f` with what other tabs say (never with what this one said). */
export function hearTabs(f: (m: Told) => void): () => void {
  const on = (e: MessageEvent) => f(e.data as Told);
  channel?.addEventListener("message", on);
  return () => channel?.removeEventListener("message", on);
}

/**
 * Runs `f` in one tab at a time. A browser without Web Locks (a page that is not served securely has
 * none) runs it at once: then two tabs may do the same work twice.
 */
export function oneTabAtATime<T>(name: string, f: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? (locks.request(`moodforge.${name}`, f) as Promise<T>) : f();
}

/** As above, but when another tab is at it, this one leaves it to that tab and gets undefined. */
export function unlessAnotherTab<T>(name: string, f: () => Promise<T>): Promise<T | undefined> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? (locks.request(`moodforge.${name}`, { ifAvailable: true }, (lock) => (lock ? f() : Promise.resolve(undefined))) as Promise<T | undefined>) : f();
}
