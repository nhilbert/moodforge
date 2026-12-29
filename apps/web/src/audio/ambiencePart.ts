// One part of a background: a continuous one plays its takes one after another with crossfades, an
// occasional one plays short sounds at random intervals.

import { SPOT_INTERVAL, T, faderToGain, nextSpotDelay, spotGainJitter, spotPan, takeOrder, type AmbienceElement } from "@moodforge/domain";
import { fade, glide } from "./fade";
import type { Sounds } from "./sounds";
import type { EngineEvent } from "./types";
import { FETCH_WAIT_MS, within } from "./wait";

/** A continuous part looks for its next take this long before the one that plays ends. */
const TAKE_AHEAD_S = 5;
/** Pauses before a part without a playable file looks again (the last one repeats). */
const PART_RETRY_MS = [3000, 6000, 12_000, 30_000];

interface Take { id: string; buf: AudioBuffer }

export class ElementPlayer {
  readonly out: GainNode;
  private sources = new Set<AudioBufferSourceNode>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastTake: string | undefined;
  /** The take of a continuous part that plays now. */
  private current: (Take & { src: AudioBufferSourceNode; gain: GainNode }) | null = null;
  /** The next take, once it is loaded. */
  private next: Take | null = null;
  /** Epoch ms of the next spot sound (occasional elements), for the UI countdown. */
  nextAt = 0;
  on = false;
  /** On, but none of its files can be played: it looks again from time to time. */
  missing = false;
  level: number;
  private takes: string;

  constructor(private sounds: Sounds, private emit: (e: EngineEvent) => void, dest: AudioNode, public el: AmbienceElement, level = el.level) {
    this.out = sounds.ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
    this.level = level;
    this.takes = el.assets.join();
  }

  private target() { return faderToGain(this.level); }

  /** `secs` may be given as a function: it is asked when the part starts to sound, which can be after its file has arrived. */
  async setOn(on: boolean, fadeSecs: number | (() => number) = T.elementFade) {
    if (on === this.on) return;
    this.on = on;
    const secs = () => (typeof fadeSecs === "function" ? fadeSecs() : fadeSecs);
    if (on) {
      this.halt();
      const gen = this.generation;
      if (this.el.type === "continuous") await this.begin(gen);
      else this.scheduleSpot(gen, true);
      // Switched off again while its file was loading: that counts.
      if (gen !== this.generation) return;
      fade(this.sounds.ctx, this.out.gain, this.target(), secs());
    } else {
      const s = secs();
      fade(this.sounds.ctx, this.out.gain, 0, s);
      this.missing = false;
      const gen = ++this.generation;
      setTimeout(() => { if (!this.on && gen === this.generation) this.halt(); }, s * 1000 + 100);
    }
  }
  private generation = 0;

  setLevel(v: number) {
    this.level = v;
    if (this.on) glide(this.sounds.ctx, this.out.gain, this.target());
  }

  /** The part was edited while it plays: a new file or interval counts from the next take or sound on. */
  change(el: AmbienceElement) {
    this.el = el;
    const takes = el.assets.join();
    if (takes === this.takes) return;
    this.takes = takes;
    if (!this.on || el.type !== "continuous") return;
    // Without a file until now, or on one short take that loops for good: neither has a next take coming.
    if (this.missing) this.again(this.generation, 0, 0);
    else if (this.current?.src.loop) { this.next = null; void this.prepare(this.generation).then((gen) => { if (gen === this.generation && this.current) this.handOver(gen, T.bedCrossfade / 2); }); }
  }

  /** Runs `fn` when the audio clock reaches `at`. That clock stands still while the device holds the sound; a timer would not. */
  private when(gen: number, at: number, fn: () => void) {
    if (this.timer) clearTimeout(this.timer);
    const look = () => {
      if (gen !== this.generation) return;
      const ctx = this.sounds.ctx, left = at - ctx.currentTime;
      if (left <= 0.03) { fn(); return; }
      this.timer = setTimeout(look, Math.max(ctx.state === "running" ? 20 : 500, left * 1000));
    };
    look();
  }

  /** A take that can play: not the last one if there is another, one that is in memory first. */
  private async load(): Promise<Take | null> {
    for (const id of takeOrder(this.el.assets, this.lastTake, (x) => this.sounds.inMemory(x))) {
      const buf = await within(this.sounds.buffer(id), FETCH_WAIT_MS);
      if (buf) return { id, buf };
    }
    return null;
  }

  private async begin(gen: number) {
    const t = await this.load();
    if (gen !== this.generation) return;
    this.missing = !t;
    if (t) this.play(gen, t, "first");
    else this.again(gen, 0);
  }

  /** Nothing of this part can be played: look again later (the file may still be on its way). */
  private again(gen: number, n: number, ms = PART_RETRY_MS[Math.min(n, PART_RETRY_MS.length - 1)]) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      if (gen !== this.generation) return;
      const t = await this.load();
      if (gen !== this.generation) return;
      this.missing = !t;
      if (t) this.play(gen, t, "late");
      else this.again(gen, n + 1);
    }, ms);
  }

  private play(gen: number, t: Take, how: "first" | "late" | "handover") {
    const ctx = this.sounds.ctx, { id, buf } = t;
    this.lastTake = id;
    const xf = Math.min(T.bedCrossfade, buf.duration / 4);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    src.connect(g).connect(this.out);
    this.sources.add(src);
    src.onended = () => { this.sources.delete(src); g.disconnect(); };
    this.current = { ...t, src, gain: g };
    this.next = null;
    // First take starts at a random point so two elements never begin in lockstep.
    const offset = how === "handover" ? 0 : Math.random() * Math.max(0, buf.duration - 2 * xf);
    const trim = this.sounds.gainFor(id, buf);
    g.gain.value = how === "first" ? trim : 0;
    if (how !== "first") fade(ctx, g.gain, trim, how === "late" ? T.elementFade : xf);
    // Very short single take: native looping is the only sensible option.
    src.loop = this.el.assets.length === 1 && buf.duration < 4 * T.bedCrossfade;
    src.start(0, offset);
    if (src.loop) return;
    // Hand over to the next take `xf` seconds before this one ends. The next one is loaded before
    // that: while none is there, this one must not fade out.
    const at = ctx.currentTime + Math.max(0.5, buf.duration - offset - xf);
    this.when(gen, at - TAKE_AHEAD_S, () => {
      void this.prepare(gen);
      this.when(gen, at, () => this.handOver(gen, xf));
    });
  }

  private async prepare(gen: number) {
    const t = await this.load();
    if (gen === this.generation) this.next = t;
    return gen;
  }

  private handOver(gen: number, xf: number) {
    const cur = this.current;
    // No other take could be loaded in time: the same one once more, never silence. Only a part whose
    // files were all taken away ends here.
    const next = this.next ?? (this.el.assets.length ? cur : null);
    if (cur) {
      fade(this.sounds.ctx, cur.gain.gain, 0, xf);
      if (cur.src.loop) cur.src.stop(this.sounds.ctx.currentTime + xf + 0.1);
    }
    if (next) { this.play(gen, { id: next.id, buf: next.buf }, "handover"); return; }
    this.current = null;
    this.missing = true;
    this.again(gen, 0);
  }

  private scheduleSpot(gen: number, first: boolean) {
    const iv = this.el.interval_s ?? SPOT_INTERVAL;
    // First spot comes sooner so a freshly switched-on element is audible quickly.
    const delay = first ? nextSpotDelay([Math.min(2, iv[0]), iv[0]]) : nextSpotDelay(iv);
    this.nextAt = Date.now() + delay * 1000;
    this.timer = setTimeout(async () => {
      if (gen !== this.generation) return;
      await this.fireSpot(gen);
      if (gen === this.generation) this.scheduleSpot(gen, false);
    }, delay * 1000);
  }

  private async fireSpot(gen: number) {
    const ctx = this.sounds.ctx;
    // While the device holds the sound nothing is started: it would all come at once afterwards.
    if (ctx.state !== "running") return;
    const t = await this.load();
    if (gen !== this.generation) return;
    this.missing = !t;
    if (!t || ctx.state !== "running") return;
    this.lastTake = t.id;
    const src = ctx.createBufferSource();
    src.buffer = t.buf;
    const g = ctx.createGain();
    g.gain.value = spotGainJitter() * this.sounds.gainFor(t.id, t.buf);
    const pan = ctx.createStereoPanner();
    pan.pan.value = spotPan(this.el.pan_range ?? 0.7);
    src.connect(g).connect(pan).connect(this.out);
    this.sources.add(src);
    src.onended = () => { this.sources.delete(src); pan.disconnect(); };
    src.start();
    this.emit({ type: "spot", elementId: this.el.id });
  }

  halt() {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } }
    this.sources.clear();
    this.current = null;
    this.next = null;
  }

  dispose() {
    this.on = false;
    this.halt();
    this.out.disconnect();
  }
}
