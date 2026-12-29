// Audio engine (architecture.md, "Audio engine"): plain Web Audio, no Tone.js.
//
//   music voices ─┐
//                 ├─ musicBus ─┐
//   soundscapes ─ ambBoost ─ ambienceBus ─┼─ silence ─┬─ master ─ limiter ─ destination
//   fx voices ────── fxBus ─┘                         └─ stream ─ limiter ─ players (online play, live/online.ts)
//
// Music streams through <audio> elements (a 3 min track decoded to a buffer would take ~60 MB; the
// elements are used again, mediaPool.ts); ambience and fx are decoded buffers so they start instantly
// and loop cleanly (bufferCache.ts keeps them within a budget).
//
// This file puts the parts together and knows whether the device lets them sound:
// output.ts (buses, levels, Silence, stream), music.ts, ambience.ts with ambiencePart.ts, effects.ts, and
// sounds.ts (decoded files). Each player ends all of its own sounds in `hardStop`.

import type { AmbienceElement, Layer, Soundscape } from "@moodforge/domain";
import { AmbiencePlayer } from "./ambience";
import { decodedBudget } from "./bufferCache";
import { EffectPlayer } from "./effects";
import { MusicPlayer } from "./music";
import { Output } from "./output";
import { Sounds } from "./sounds";
import type { AssetSource, EngineEvent, Part } from "./types";
import { within } from "./wait";

export type { AssetSource, EngineEvent, Part } from "./types";
export { SoundscapePlayer } from "./ambience";

type Listener = (e: EngineEvent) => void;

export class AudioEngine {
  readonly ctx: AudioContext;
  private readonly out: Output;
  private readonly sounds: Sounds;
  private readonly tracks: MusicPlayer;
  private readonly ambience: AmbiencePlayer;
  private readonly effects: EffectPlayer;
  private listeners = new Set<Listener>();
  private tickTimer: ReturnType<typeof setInterval>;

  constructor(source: AssetSource, ctx = new AudioContext({ latencyHint: "playback" }), budget = decodedBudget()) {
    this.ctx = ctx;
    const emit = (e: EngineEvent) => this.emit(e);
    this.out = new Output(ctx);
    this.sounds = new Sounds(ctx, source, budget, (id) => this.ambience.uses(id));
    this.tracks = new MusicPlayer(ctx, this.out.bus.music, source, { emit, held: () => this.interrupted(), playing: () => this.checkRecovered() });
    this.ambience = new AmbiencePlayer(this.sounds, emit, this.out.ambBoost);
    this.effects = new EffectPlayer(this.sounds, this.out.bus.fx);
    this.tickTimer = setInterval(() => { this.tracks.tick(); this.emit({ type: "tick" }); }, 250);
    // Phone lock, a call, another app taking the audio: the context stops running. The browser may
    // also start it again by itself (the call ended).
    ctx.onstatechange = () => {
      if (!this.started || ctx.state === "closed") return;
      if (ctx.state !== "running") this.interrupted();
      else if (this.held) void this.tracks.playHeld().then(() => this.checkRecovered());
    };
  }

  /** Set once the context ran: from then on a stop of it is an interruption. */
  private started = false;
  /** The browser or device holds the sound. */
  private held = false;

  private interrupted() { this.held = true; this.emit({ type: "interrupted" }); }
  private get flowing() { return this.ctx.state === "running" && !this.tracks.held; }
  private checkRecovered() {
    if (!this.held || !this.flowing) return;
    this.held = false;
    this.emit({ type: "recovered" });
  }

  on(f: Listener) { this.listeners.add(f); return () => this.listeners.delete(f); }
  emit(e: EngineEvent) { for (const f of this.listeners) f(e); }

  /** Starts sound. From a tap or key press: the first part runs before anything is awaited, as Safari asks for. */
  async resume() {
    if (!this.started) this.tracks.unlock();
    if (this.ctx.state !== "running") await this.ctx.resume();
    this.started = true;
  }

  /**
   * Brings sound back after an interruption (call from a user gesture): the context runs again and
   * music the browser paused plays on. Returns whether sound runs.
   */
  async recover(): Promise<boolean> {
    // Without a gesture the browser may leave this open for good.
    if (this.ctx.state !== "running") await within(this.ctx.resume().catch(() => undefined), 2000);
    await this.tracks.playHeld();
    this.checkRecovered();
    return this.flowing;
  }

  // ---- nodes and running sounds, for the browser tests (e2e) and the stream

  get master() { return this.out.master; }
  get silence() { return this.out.silence; }
  get bus() { return this.out.bus; }
  get meter() { return this.out.meter; }
  get ambBoost() { return this.out.ambBoost; }
  get mainOut() { return this.out.mainOut; }
  get stream() { return this.out.stream; }
  get music() { return this.tracks.current; }
  get scapes() { return this.ambience.scapes; }
  get fxVoices() { return this.effects.voices; }

  // ---- buffers

  get buffers() { return this.sounds.buffers; }
  buffer(id: string) { return this.sounds.buffer(id); }
  inMemory(id: string) { return this.sounds.inMemory(id); }
  gainFor(id: string, buf: AudioBuffer) { return this.sounds.gainFor(id, buf); }
  preload(ids: string[]) { return this.sounds.preload(ids); }
  setPads(ids: string[]) { this.sounds.setPads(ids); }

  // ---- levels

  setLayerGains(gains: [number, number, number]) { this.out.setLayerGains(gains); }
  setMaster(v: number) { this.out.setMaster(v); }
  streamTrack(level: number) { return this.out.streamTrack(level); }
  setStreamLevel(v: number) { this.out.setStreamLevel(v); }
  bridge(db: number, secs: number) { this.out.bridge(db, secs); }
  rms(l: Layer): number { return this.out.rms(l); }

  // ---- music

  get nowPlaying() { return this.tracks.nowPlaying; }
  playMusic(assetId: string | null, o: Parameters<MusicPlayer["play"]>[1]) { return this.tracks.play(assetId, o); }
  stopMusic(secs: number) { this.tracks.stop(secs); }
  seekMusic(seconds: number) { this.tracks.seek(seconds); }

  // ---- ambience

  get soundscape() { return this.ambience.scape; }
  setSoundscape(s: Soundscape | null, secs: number, parts?: () => Part[]) { return this.ambience.set(s, secs, parts); }
  syncSoundscape(s: Soundscape | null, secs: number, parts: () => Part[]) { return this.ambience.sync(s, secs, parts); }
  setElement(scapeId: string, el: AmbienceElement, on: boolean, level?: number) { return this.ambience.setElement(scapeId, el, on, level); }
  partMissing(id: string) { return this.ambience.partMissing(id); }
  setElementLevel(id: string, v: number) { this.ambience.setElementLevel(id, v); }
  spotNextAt(id: string) { return this.ambience.spotNextAt(id); }

  // ---- fx

  playFx(assetId: string, here = false) { return this.effects.play(assetId, here); }

  // ---- silence (two-stage panic)

  /** Stage 1: fade everything out but keep it running underneath. */
  fadeAll(secs: number) { this.out.fadeAll(secs); }
  /** Undo stage 1. */
  unfade(secs: number) { this.out.unfade(secs); }

  /** Stage 2: hard stop. */
  hardStop() {
    this.out.cut();
    this.tracks.hardStop();
    this.ambience.hardStop();
    this.effects.hardStop();
  }

  dispose() {
    clearInterval(this.tickTimer);
    this.hardStop();
    void this.ctx.close();
  }
}
