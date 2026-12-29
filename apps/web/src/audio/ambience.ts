// Backgrounds: the one that plays, those that still fade out, and the one that waits for its files.

import { T, type AmbienceElement, type Soundscape } from "@moodforge/domain";
import { ElementPlayer } from "./ambiencePart";
import { fade } from "./fade";
import type { Sounds } from "./sounds";
import type { EngineEvent, Part } from "./types";
import { FETCH_WAIT_MS, within } from "./wait";

/** How long a background waits for its parts to start before it fades in without the late ones. */
const PART_WAIT_MS = 400;

export class SoundscapePlayer {
  readonly out: GainNode;
  readonly elements = new Map<string, ElementPlayer>();
  /** Parts taken out of the background while it plays, until they have faded out. */
  private leaving = new Set<ElementPlayer>();
  /** Called once when the background is gone (the engine keeps it until then, also while it fades out). */
  gone?: () => void;

  constructor(private sounds: Sounds, private emit: (e: EngineEvent) => void, dest: AudioNode, readonly scape: Soundscape) {
    this.out = sounds.ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(dest);
  }

  async start(parts: Part[], secs: number) {
    // Parts whose files are loaded start within a moment and come up with the background's own
    // fade. One whose file is still on its way must not keep the others silent until it is here:
    // the background fades in without it, and it joins with the fade of a part switched on by hand.
    let late = false;
    const starting = parts.map(({ el, on, level }) => {
      const p = this.add(el, level);
      return on ? p.setOn(true, () => (late ? T.elementFade : 0.05)) : undefined;
    });
    await within(Promise.all(starting), PART_WAIT_MS);
    late = true;
    if (!this.stopped) fade(this.sounds.ctx, this.out.gain, 1, secs);
  }

  add(el: AmbienceElement, level?: number) {
    const have = this.elements.get(el.id);
    if (have) return have;
    const p = new ElementPlayer(this.sounds, this.emit, this.out, el, level);
    this.elements.set(el.id, p);
    return p;
  }

  /** Brings the running background to what it should be: only what differs changes, the rest plays on. */
  update(parts: Part[]) {
    const want = new Map(parts.map((p) => [p.el.id, p]));
    for (const [id, p] of this.elements) {
      if (want.get(id)?.el.type === p.el.type) continue;
      this.elements.delete(id);
      this.leaving.add(p);
      void p.setOn(false);
      setTimeout(() => { p.dispose(); this.leaving.delete(p); }, T.elementFade * 1000 + 150);
    }
    for (const { el, on, level } of parts) {
      const p = this.add(el, level);
      p.change(el);
      if (level !== p.level) p.setLevel(level);
      if (on !== p.on) void p.setOn(on);
    }
  }

  /** Files this background may play. */
  uses(id: string) { return [...this.elements.values(), ...this.leaving].some((p) => p.el.assets.includes(id)); }

  private stopped = false;
  stop(secs: number) {
    this.stopped = true;
    fade(this.sounds.ctx, this.out.gain, 0, secs);
    setTimeout(() => this.dispose(), secs * 1000 + 150);
  }

  dispose() {
    this.stopped = true;
    for (const p of [...this.elements.values(), ...this.leaving]) p.dispose();
    this.elements.clear();
    this.leaving.clear();
    this.out.disconnect();
    this.gone?.();
    this.gone = undefined;
  }
}

export class AmbiencePlayer {
  /** The background that plays. */
  scape: SoundscapePlayer | null = null;
  /** Every background until it is disposed, including those still fading out (a hard stop ends them too). */
  readonly scapes = new Set<SoundscapePlayer>();
  /** The background that waits for its files; what plays until then is still the old one. */
  private coming: Soundscape | null = null;
  /** Counts background changes: one that waited for its files and is no longer the latest is dropped. */
  private scapeSeq = 0;

  constructor(private sounds: Sounds, private emit: (e: EngineEvent) => void, private out: AudioNode) {}

  /** The file belongs to a background that plays, fades out or is on its way. */
  uses(id: string) { return !!this.coming?.elements.some((e) => e.assets.includes(id)) || [...this.scapes].some((p) => p.uses(id)); }

  /**
   * Crossfades to a background. `parts` says what is on and how loud; it is asked again when the
   * files are here, so what the GM switched meanwhile counts.
   */
  async set(s: Soundscape | null, secs: number, parts: () => Part[] = () => (s?.elements ?? []).map((el) => ({ el, on: el.default_on, level: el.level }))) {
    const n = ++this.scapeSeq;
    this.coming = s;
    if (s) {
      // A file for each part that is on first (up to a limit): the old background goes on meanwhile.
      await within(Promise.all(parts().filter((p) => p.on).map((p) => this.sounds.anyOf(p.el.assets))), FETCH_WAIT_MS);
      if (n !== this.scapeSeq) return; // a newer change (or a hard stop) decides
    }
    this.coming = null;
    this.scape?.stop(secs);
    this.scape = null;
    if (!s) return;
    const p = new SoundscapePlayer(this.sounds, this.emit, this.out, s);
    this.scape = p;
    this.scapes.add(p);
    // Its sounds may go once it has faded out.
    p.gone = () => { this.scapes.delete(p); this.sounds.buffers.trim(); };
    const now = parts();
    await p.start(now, secs);
    // The other takes and the parts that are off, so they start at once when their turn comes.
    if (this.scape === p) void this.sounds.preload(now.flatMap((x) => x.el.assets));
  }

  /** Brings the background to what the scene says now: nothing restarts when it is the one that plays. */
  async sync(s: Soundscape | null, secs: number, parts: () => Part[]) {
    if (s && this.coming?.id === s.id) return; // on its way: it asks for its parts when it starts
    if (s && !this.coming && this.scape?.scape.id === s.id) { this.scape.update(parts()); return; }
    if (!s && !this.coming && !this.scape) return;
    await this.set(s, secs, parts);
  }

  /** Switches a part of background `scapeId`. While that one is still on its way nothing is done here: it asks for its parts when it starts. */
  async setElement(scapeId: string, el: AmbienceElement, on: boolean, level = el.level) {
    if (this.scape?.scape.id !== scapeId) return;
    await this.scape.add(el, level).setOn(on);
  }

  /** The part is on, but none of its files can be played. */
  partMissing(id: string): boolean { return this.scape?.elements.get(id)?.missing ?? false; }

  setElementLevel(id: string, v: number) { this.scape?.elements.get(id)?.setLevel(v); }

  spotNextAt(id: string): number { return this.scape?.elements.get(id)?.nextAt ?? 0; }

  /** Ends every background at once, and drops one that is still waiting for its files. */
  hardStop() {
    this.scapeSeq++;
    this.coming = null;
    for (const p of [...this.scapes]) p.dispose();
    this.scape = null;
  }
}
