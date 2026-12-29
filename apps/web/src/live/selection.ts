// Which track plays next: the scene's music for the state, without what was set aside or cannot play, by
// mood, order and what was heard lately. Nothing here touches the sound.

import {
  emptyHistory, moodFit, nextInSequence, openingMood, pickNext, type Asset, type GameState, type History, type Scene,
} from "@moodforge/domain";
import type { Library } from "../store/library";
import type { LiveHost } from "./host";
import type { LiveState, Transient } from "./state";

export class TrackSelection {
  private readonly s: LiveState;
  private readonly t: Transient;
  private readonly lib: Library;
  /** What played and how it was liked, for the choice. */
  readonly history: History = emptyHistory();
  /** Fight opener waiting to play as the first track of the fight. */
  pendingOpener: string | null = null;

  constructor(private live: LiveHost) {
    this.s = live.s;
    this.t = live.t;
    this.lib = live.lib;
  }

  /**
   * Tracks that failed to play, with when. This is not a thumbs-down. One whose file was not in
   * this browser yet (`waiting`) comes back when the file arrives, or after two minutes for
   * another try. One that failed although its file should be here (missing from storage, broken)
   * stays out for the session: drawn again every round, it would cut the playing track each time.
   */
  readonly unplayable = new Map<string, { at: number; waiting: boolean }>();
  private playable(id: string) {
    const m = this.unplayable.get(id);
    if (!m) return true;
    if (m.waiting && this.live.now() - m.at > 120_000) { this.unplayable.delete(id); return true; }
    return false;
  }

  /**
   * Tracks set aside with a thumbs-down in this scene's music for a state. Kept with the scene
   * (MusicSlot.aside), so they stay out after a reload and on the other devices, until brought back.
   * Until 2026-12 they were only remembered while the page stayed open.
   */
  asideOf(state: GameState = this.s.state): Set<string> {
    return new Set(this.live.current?.slots.find((x) => x.state === state)?.aside ?? []);
  }

  /** The mood a scene opens on: its own, unless none of its normal music carries it (domain openingMood). */
  openMood(sc: Scene): string {
    const slot = sc.slots.find((x) => x.state === "normal");
    const out = new Set(slot?.aside ?? []);
    return openingMood(sc.default_mood, (slot?.pins ?? []).filter((id) => !out.has(id)).map((id) => this.lib.get(id)?.moods));
  }

  /** Slot resolution, reduced to what exists in this step: scene slot, else the scene's normal slot. */
  candidates(): { state: GameState; ids: string[]; mode: "sequence" | "shuffle" } {
    const sc = this.live.current;
    const slot = sc?.slots.find((x) => x.state === this.s.state);
    // Tracks that cannot play right now are left out: a slot left with none falls back to the normal music.
    const ok = (ids: string[]) => ids.filter((id) => this.lib.get(id)?.status === "active" && this.playable(id));
    if (slot && ok(slot.pins).length) return { state: this.s.state, ids: ok(slot.pins), mode: slot.mode };
    const normal = sc?.slots.find((x) => x.state === "normal");
    return { state: "normal", ids: ok(normal?.pins ?? []), mode: normal?.mode ?? "shuffle" };
  }

  /** A track to play next regardless of the slot's order (a new take that just arrived, or one picked from the playlist). */
  forcedNext: string | null = null;

  /** What can play now: this scene's music for the current state (or the normal music it falls back to), and what was set aside with 👎. */
  playlist(): { state: GameState; ids: string[]; mode: "sequence" | "shuffle"; skipped: Set<string> } {
    const c = this.candidates();
    return { ...c, skipped: this.asideOf(c.state) };
  }

  choose(): { next?: Asset; opener?: boolean; stinger?: boolean } {
    const c = this.candidates();
    const stinger = this.s.state === "success" && c.state === "success";
    if (this.forcedNext) {
      const f = this.lib.get(this.forcedNext);
      this.forcedNext = null;
      if (f?.status === "active") return { next: f, stinger };
    }
    const op = this.pendingOpener;
    this.pendingOpener = null;
    if (op && this.s.state === "fight" && this.lib.get(op)?.status === "active" && this.playable(op)) return { next: this.lib.get(op), opener: true };
    const h: History = { ...this.history, excluded: this.asideOf(c.state) };
    const cur = this.t.nowPlaying ?? undefined;
    // Strict: only the tracks tagged with the mood, while there are any (Norman, 2026-12-04).
    // Before, the mood was one term in the score: a fitting track heard in the last half hour, or one
    // that had waited less, lost to untagged and other tracks.
    const fit = moodFit(c.ids, (id) => this.lib.get(id)?.moods, this.s.mood, h.excluded);
    // Files in this browser first: one still downloading would make the table wait. Only among the
    // fitting ones: a fitting track still on its way beats one that does not fit.
    const here = fit.filter((id) => !this.lib.get(id)?.remote);
    const ids = here.length ? here : fit;
    const id = c.mode === "sequence"
      ? nextInSequence(c.ids, h, cur, new Set(ids))
      : pickNext(ids.map((id) => ({ id, moods: this.lib.get(id)?.moods })), this.s.mood, h, this.live.now(), cur)?.id;
    return { next: this.lib.get(id), stinger };
  }

  /** Another scene: what was waiting to play belonged to the last one. */
  clear() {
    this.pendingOpener = null;
    this.forcedNext = null;
  }
}
