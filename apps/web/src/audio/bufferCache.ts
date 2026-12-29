// Decoded sounds (ambience takes, pads) in memory. A stereo take of 30 s is about 11 MB decoded, so an
// evening with many places would fill a phone until the browser ends the tab: the sounds used longest ago
// go once a budget is passed. What sounds now, is fading out or sits on a pad is never let go.

const MB = 1024 * 1024;
/** Budget for decoded sound. The phone counts as a full device, with less memory. */
export const DECODED_BUDGET = { small: 160 * MB, large: 480 * MB } as const;

/** Phones, tablets and machines with little memory get the small budget. */
export function decodedBudget(memoryGb = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory,
  touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches): number {
  return touch || (memoryGb !== undefined && memoryGb <= 4) ? DECODED_BUDGET.small : DECODED_BUDGET.large;
}

type Pcm = Pick<AudioBuffer, "length" | "numberOfChannels">;
interface Entry<B> { p: Promise<B | undefined>; buf?: B; bytes: number }

export class BufferCache<B extends Pcm> {
  /** Oldest use first: every use moves an entry to the end. */
  private map = new Map<string, Entry<B>>();

  constructor(private load: (id: string) => Promise<B | undefined>, readonly budget: number, private inUse: (id: string) => boolean) {}

  get(id: string): Promise<B | undefined> {
    const have = this.map.get(id);
    if (have) { this.map.delete(id); this.map.set(id, have); return have.p; }
    const e: Entry<B> = { p: this.load(id).catch(() => undefined), bytes: 0 };
    this.map.set(id, e);
    void e.p.then((buf) => {
      if (this.map.get(id) !== e) return;
      // A sound that could not be loaded (file not here yet, offline) is tried again next time.
      if (!buf) { this.map.delete(id); return; }
      e.buf = buf;
      e.bytes = buf.length * buf.numberOfChannels * 4;
      this.trim(id);
    });
    return e.p;
  }

  /** The decoded sound, if it is in memory at this moment. */
  ready(id: string): B | undefined { return this.map.get(id)?.buf; }

  get bytes() { let n = 0; for (const e of this.map.values()) n += e.bytes; return n; }
  get ids() { return [...this.map.keys()]; }

  /** Lets go of what was used longest ago until the budget holds. `fresh` was just asked for: it stays. */
  trim(fresh?: string) {
    let bytes = this.bytes;
    for (const [id, e] of this.map) {
      if (bytes <= this.budget) return;
      if (!e.buf || id === fresh || this.inUse(id)) continue;
      this.map.delete(id);
      bytes -= e.bytes;
    }
  }
}
