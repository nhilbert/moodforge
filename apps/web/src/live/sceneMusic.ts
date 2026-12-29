// Changes to a scene's music from the live screen, saved with the scene: thumbs, the order of the
// playlist, new takes, and moods of a track.

import type { Asset, GameState, Scene } from "@moodforge/domain";
import type { Library } from "../store/library";
import type { LiveHost } from "./host";
import type { LiveMusic } from "./music";
import type { SceneSaves } from "./sceneSaves";
import type { TrackSelection } from "./selection";
import type { LiveState, Target, Transient } from "./state";

export class SceneMusic {
  private readonly s: LiveState;
  private readonly t: Transient;
  private readonly lib: Library;

  constructor(private live: LiveHost, private saves: SceneSaves, private selection: TrackSelection, private music: LiveMusic) {
    this.s = live.s;
    this.t = live.t;
    this.lib = live.lib;
  }

  async rate(v: 1 | -1) {
    const id = this.t.nowPlaying;
    if (!id) return;
    // 👎 on a track that is set aside (played again from the playlist) brings it back.
    if (v === -1 && this.isAside(id)) { await this.bringBack(id); return; }
    if (this.s.rated[id] === v) { delete this.s.rated[id]; this.live.changed(); return; }
    this.s.rated[id] = v;
    if (v === 1) { this.music.feedback("up"); this.live.toast("Noted: more like this"); this.live.changed(); return; }
    this.music.feedback("down");
    const sc = this.live.current;
    const st = this.selection.candidates().state;
    if (sc) {
      const put = (x: Scene) => { const slot = x.slots.find((y) => y.state === st); if (slot && !slot.aside?.includes(id)) slot.aside = [...(slot.aside ?? []), id]; };
      put(sc);
      if (await this.saves.save(sc.id, put)) this.live.toast("Not in this scene again. The playlist brings it back.");
    }
    await this.music.skip(true);
  }

  /** The track is set aside with a thumbs-down in the music that plays now. */
  isAside(assetId: string): boolean { return this.selection.asideOf(this.selection.candidates().state).has(assetId); }

  /** Takes a thumbs-down back: the track plays in this scene again. */
  async bringBack(assetId: string) {
    const sc = this.live.current;
    const st = this.selection.candidates().state;
    if (!sc) return;
    const put = (x: Scene) => { const slot = x.slots.find((y) => y.state === st); if (slot?.aside) slot.aside = slot.aside.filter((y) => y !== assetId); };
    put(sc);
    if (this.s.rated[assetId] === -1) delete this.s.rated[assetId];
    if (await this.saves.save(sc.id, put)) this.live.toast(`${this.lib.get(assetId)?.title ?? "The track"} plays here again`);
  }

  /**
   * The playlist in a new order (the whole list of the slot that plays now). Order counts only when
   * it plays in order, so a playlist that shuffled now plays in order. Returns the slot's state.
   */
  async reorder(pins: string[]): Promise<GameState | null> {
    const sc = this.live.current;
    const st = this.selection.candidates().state;
    const slot = sc?.slots.find((x) => x.state === st);
    if (!sc || !slot) return null;
    const wasShuffle = slot.mode !== "sequence";
    const put = (s: Scene) => { const x = s.slots.find((y) => y.state === st); if (x) { x.pins = [...pins]; x.mode = "sequence"; } };
    put(sc);
    if ((await this.saves.save(sc.id, put)) && wasShuffle) this.live.toast("The playlist now plays in this order");
    this.live.changed();
    return st;
  }

  /**
   * Tags a track with a mood or takes the tag off (dragged across the playlist's divider): the
   * track's own label in the library, so it holds in every scene. What plays now plays on.
   */
  async tagMood(assetId: string, mood: string, on: boolean): Promise<Asset | null> {
    const a = this.lib.get(assetId);
    if (!a) return null;
    const moods = (a.moods ?? []).filter((m) => m !== mood);
    if (on) moods.push(mood);
    const next = { ...a, moods };
    await this.lib.update(next);
    if (on && this.t.moodGap?.mood === mood) this.t.moodGap = null;
    this.live.toast(on ? `${a.title}: now ${mood} music` : `${a.title}: no longer ${mood} music`);
    return next;
  }

  /**
   * A new take for the music that plays now: joins the current state's slot of this scene (saved,
   * so it stays) and crossfades in at once.
   */
  async addTake(assetId: string, at?: Target) {
    // Saved where it was asked for; it crossfades in only if that scene and state still play.
    const sc = at ? this.live.scene(at.sceneId) : this.live.current;
    if (!sc) return;
    const state = at?.state ?? this.s.state;
    const put = (s: Scene) => {
      let slot = s.slots.find((x) => x.state === state);
      if (!slot) { slot = { state, pins: [], mode: "shuffle" }; s.slots.push(slot); }
      if (!slot.pins.includes(assetId)) slot.pins = [...slot.pins, assetId];
    };
    put(sc);
    const saved = await this.saves.save(sc.id, put);
    if (sc.id !== this.s.sceneId || state !== this.s.state) {
      if (saved) this.live.toast(`New take added to ${sc.name} · ${state}; it plays when that comes up`);
      this.live.changed();
      return;
    }
    if (this.lib.get(assetId)?.moods?.includes(this.t.moodGap?.mood ?? "")) this.t.moodGap = null;
    this.selection.forcedNext = assetId;
    await this.music.playNext({ fadeOut: this.live.fade("track"), fadeIn: this.live.fade("track") }, "New take crossfading in");
  }
}
