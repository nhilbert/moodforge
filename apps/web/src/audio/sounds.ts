// Decoded sounds (ambience takes, pads): read, decoded, kept in memory within a budget, and how loud each plays.

import { BufferCache } from "./bufferCache";
import { cappedGain, peakOf } from "./limiter";
import type { AssetSource } from "./types";

export class Sounds {
  /** Decoded sounds, within a memory budget. */
  readonly buffers: BufferCache<AudioBuffer>;
  /** Files on the current scene's pads: they stay in memory. */
  private pads = new Set<string>();
  private peaks = new WeakMap<AudioBuffer, number>();

  /** `inUse`: files of the backgrounds that play, fade out or are on their way; they stay in memory too. */
  constructor(readonly ctx: AudioContext, private source: AssetSource, budget: number, inUse: (id: string) => boolean) {
    this.buffers = new BufferCache((id) => this.decode(id), budget, (id) => this.pads.has(id) || inUse(id));
  }

  private async decode(id: string): Promise<AudioBuffer | undefined> {
    const b = await this.source.blob(id);
    if (!b) return undefined;
    const buf = await this.ctx.decodeAudioData(await b.arrayBuffer());
    this.peaks.set(buf, peakOf(buf));
    return buf;
  }

  buffer(id: string): Promise<AudioBuffer | undefined> { return this.buffers.get(id); }
  inMemory(id: string) { return !!this.buffers.ready(id); }

  /** Playback gain of a decoded sound: to the loudness target, but its loudest sample not above full scale. */
  gainFor(id: string, buf: AudioBuffer) { return cappedGain(this.source.trim(id), this.peaks.get(buf) ?? 0); }

  preload(ids: string[]) { return Promise.all(ids.map((id) => this.buffer(id))); }

  /** The current scene's pads: loaded now and kept in memory, so a key plays at once. */
  setPads(ids: string[]) { this.pads = new Set(ids); void this.preload(ids); }

  /** Resolves when one of the files is in memory, or none can be. */
  anyOf(ids: string[]): Promise<void> {
    return new Promise((done) => {
      let left = ids.length;
      if (!left) done();
      for (const id of ids) void this.buffer(id).then((b) => { if (b || --left === 0) done(); });
    });
  }
}
