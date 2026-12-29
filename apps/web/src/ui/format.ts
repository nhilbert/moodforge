// How numbers and times are written, the same on every screen.

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Minutes and seconds of a length in seconds, rounded first, so 3:59.6 reads 4:00 and never 3:60. */
export const mmss = (s: number) => { const t = Math.max(0, Math.round(s || 0)); return `${Math.floor(t / 60)}:${pad2(t % 60)}`; };
/** The same for a file's length in ms; nothing when it is not known. */
export const length = (ms?: number) => (ms ? mmss(ms / 1000) : "");
export const count = (n: number) => n.toLocaleString("en-US");
/** A moment, in the way this device writes dates. */
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
