// Music: streams through <audio> elements (mediaPool.ts). One voice per track; a change of track crossfades
// two of them, and a voice that fades out is kept until it is gone, so a hard stop ends it too.

import { T } from "@moodforge/domain";
import { fade } from "./fade";
import { MediaPool, type Deck } from "./mediaPool";
import type { AssetSource, EngineEvent } from "./types";
import { FETCH_WAIT_MS, within } from "./wait";

class MusicVoice {
  readonly el: HTMLAudioElement;
  readonly gain: GainNode;
  private deck: Deck;
  private url: string;
  endingSent = false;
  stopped = false;
  /** play() was called: before that (a gap, a delayed fade) a paused element is as it should be. */
  begun = false;
  private disposed = false;
  /** Audible end in seconds (trailing silence after it), if measured. */
  endAt?: number;
  /** Seconds before the end at which "track-ending" is sent. */
  leadOut: number = T.trackLeadOut;
  /** Called once when the voice is gone (the engine keeps every voice until then, fading ones too). */
  gone?: () => void;

  constructor(private ctx: AudioContext, out: AudioNode, private pool: MediaPool, readonly assetId: string, blob: Blob, private trim = 1) {
    this.url = URL.createObjectURL(blob);
    this.deck = pool.take();
    this.el = this.deck.el;
    this.el.src = this.url;
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.deck.src.connect(this.gain).connect(out);
  }

  get position() { return this.el.currentTime || 0; }
  get duration() { return Number.isFinite(this.el.duration) ? this.el.duration : 0; }
  /** Should be sounding, but the browser or device holds it. */
  get held() { return this.begun && !this.stopped && this.el.paused && !this.el.ended; }

  async start(fadeIn: number, delay = 0) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay * 1000));
    if (this.stopped) return;
    fade(this.ctx, this.gain.gain, this.trim, fadeIn);
    this.begun = true;
    await this.el.play();
  }

  stop(fadeOut: number) {
    if (this.stopped) return;
    this.stopped = true;
    // Still in its gap: nothing sounds, so its element is free for the next track at once.
    if (!this.begun) { this.dispose(); return; }
    fade(this.ctx, this.gain.gain, 0, fadeOut);
    setTimeout(() => this.dispose(), fadeOut * 1000 + 100);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopped = true;
    this.gone?.();
    this.deck.src.disconnect();
    this.gain.disconnect();
    this.pool.give(this.deck);
    URL.revokeObjectURL(this.url);
  }
}

/** What the player tells the engine. */
export interface MusicReport {
  emit(e: EngineEvent): void;
  /** The browser or device holds a voice that should sound. */
  held(): void;
  /** A voice sounds (again). */
  playing(): void;
}

export class MusicPlayer {
  /** The voices of the current track; those that fade out are only in `voices`. */
  current: MusicVoice[] = [];
  /** Every music voice until it is disposed, including those still fading out (a hard stop ends them too). */
  private voices = new Set<MusicVoice>();
  /** Counts music transitions: one that waited for its file and is no longer the latest is dropped. */
  private musicSeq = 0;
  private pool: MediaPool;

  constructor(private ctx: AudioContext, private out: AudioNode, private source: AssetSource, private report: MusicReport) {
    this.pool = new MediaPool(ctx);
  }

  /** Must run inside a tap or key press, before anything is awaited. */
  unlock() { this.pool.unlock(); }

  /** The browser or device holds a voice that should sound. */
  get held() { return this.current.some((v) => v.held); }
  async playHeld() {
    for (const v of this.current) if (v.held) await v.el.play().catch((e) => this.refused(v, e));
  }

  get nowPlaying(): { assetId: string; position: number; duration: number } | null {
    const v = this.current.filter((m) => !m.stopped).at(-1);
    return v ? { assetId: v.assetId, position: v.position, duration: v.duration } : null;
  }

  /**
   * Play a track. Running voices fade out over `fadeOut`; the new one starts `delay`
   * seconds from now and fades in over `fadeIn`. A crossfade is delay = 0; a gap after
   * the fade-out is delay = fadeOut + gap. `onTaken` is called when the file is here and the change
   * happens; until then what played before goes on.
   */
  async play(assetId: string | null, o: { fadeOut: number; fadeIn: number; delay?: number; leadOut?: number; onTaken?: () => void }) {
    const n = ++this.musicSeq;
    const stopOld = () => { for (const v of this.current) v.stop(o.fadeOut); this.current = this.current.filter((v) => !v.stopped); };
    if (!assetId) { stopOld(); return; }
    // The file first: what plays goes on until the next track is here (a file still downloading
    // must not leave the table in silence). A file that does not come in time is given up.
    const blob = await within(this.source.blob(assetId).catch(() => undefined), FETCH_WAIT_MS);
    // Another transition (or a hard stop) came while this file was loading: it decides what plays.
    if (n !== this.musicSeq) return;
    if (!blob) { this.report.emit({ type: "track-error", assetId, reason: "missing" }); return; }
    stopOld();
    const v = new MusicVoice(this.ctx, this.out, this.pool, assetId, blob, this.source.trim(assetId));
    this.voices.add(v);
    v.gone = () => this.voices.delete(v);
    // The element served other tracks before: a late event of theirs must not count for this one.
    // Paused by the browser or device, not by the engine (media key, lock screen, audio device change).
    v.el.onpause = () => { if (v.held) this.report.held(); };
    v.el.onplaying = () => this.report.playing();
    v.endAt = this.source.end?.(assetId);
    if (o.leadOut !== undefined) v.leadOut = o.leadOut;
    v.el.onended = () => { if (!v.stopped && v.el.ended) this.report.emit({ type: "track-ended", assetId }); };
    v.el.onerror = () => { if (v.el.error) this.broken(v); };
    this.current.push(v);
    o.onTaken?.();
    try {
      await v.start(o.fadeIn, o.delay ?? 0);
    } catch (e) {
      this.refused(v, e);
    }
  }

  /** play() was refused. Only a file that cannot be played counts against the track. */
  private refused(v: MusicVoice, e: unknown) {
    if (v.stopped) return; // stopped while it was starting
    const name = (e as DOMException)?.name;
    // No tap yet, or paused before it began: the track is fine and plays on with "Continue".
    if (!v.el.error && (name === "NotAllowedError" || name === "AbortError")) { if (v.held) this.report.held(); return; }
    this.broken(v);
  }

  private broken(v: MusicVoice) {
    if (v.stopped) return;
    v.dispose();
    this.current = this.current.filter((x) => x !== v);
    this.report.emit({ type: "track-error", assetId: v.assetId, reason: "broken" });
  }

  stop(secs: number) { for (const v of this.current) v.stop(secs); this.current = []; }

  /** Jumps within the playing track, to `seconds` from its start. Near the end the usual handover to the next track follows. */
  seek(seconds: number) {
    const v = this.current.filter((m) => !m.stopped).at(-1);
    if (!v || !v.duration) return;
    v.el.currentTime = Math.max(0, Math.min(seconds, v.duration - 0.5));
  }

  /** Tells once per track that its sound is about to end. */
  tick() {
    for (const v of this.current) {
      if (v.stopped || v.endingSent || !v.duration) continue;
      // Count from where the sound ends, not the file: generated music often ends in silence.
      const end = v.endAt && v.endAt < v.duration ? v.endAt : v.duration;
      // A track shorter than the lead-out would hand over the moment it starts: play half of it first.
      if (end - v.position <= v.leadOut && v.position >= Math.min(v.leadOut, end / 2)) {
        v.endingSent = true;
        this.report.emit({ type: "track-ending", assetId: v.assetId });
      }
    }
  }

  /** Ends every voice at once, and drops a track that is still waiting for its file. */
  hardStop() {
    this.musicSeq++;
    for (const v of [...this.voices, ...this.current]) v.dispose();
    this.current = [];
  }
}
