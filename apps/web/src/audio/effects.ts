// Single sounds (pads, sound keys): play at once, or say why not.

import type { Sounds } from "./sounds";
import { within } from "./wait";

/** A sound key plays at once or not at all: one that comes seconds late is worse than none. */
const FX_WAIT_MS = 300;
/** A sound whose file is in this browser is only read and decoded on its first use: that it may take. */
const FX_DECODE_WAIT_MS = 1500;

export class EffectPlayer {
  /** The sounds that play now. */
  readonly voices = new Set<AudioBufferSourceNode>();
  /** Counts hard stops: a sound that was still being read when one came does not play. */
  private stops = 0;

  constructor(private sounds: Sounds, private out: AudioNode) {}

  /**
   * "loading": the sound is not ready yet; it goes on loading, and the key plays once it is.
   * `here`: its file is in this browser, so the wait is for reading and decoding only.
   * "held": the device holds the sound (or it was stopped meanwhile), and a sound is not kept for later.
   */
  async play(assetId: string, here = false): Promise<"played" | "loading" | "missing" | "held"> {
    const stops = this.stops;
    const pending = this.sounds.buffer(assetId);
    let settled = false;
    void pending.then(() => { settled = true; });
    const buf = await within(pending, here ? FX_DECODE_WAIT_MS : FX_WAIT_MS);
    if (!buf) return settled ? "missing" : "loading";
    if (this.sounds.ctx.state !== "running" || stops !== this.stops) return "held";
    const src = this.sounds.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.sounds.ctx.createGain();
    g.gain.value = this.sounds.gainFor(assetId, buf);
    src.connect(g).connect(this.out);
    this.voices.add(src);
    src.onended = () => { this.voices.delete(src); g.disconnect(); };
    src.start();
    return "played";
  }

  /** Ends every sound at once; one that is still being read does not play. */
  hardStop() {
    this.stops++;
    for (const s of this.voices) { try { s.stop(); } catch { /* done */ } }
    this.voices.clear();
  }
}
