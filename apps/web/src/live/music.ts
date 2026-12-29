// The music in play: changes of track with their crossfades, tracks that cannot play, and the states
// (Success returns to Normal by itself). What comes next is chosen in selection.ts.

import { T, type GameState, type Verdict } from "@moodforge/domain";
import type { Library } from "../store/library";
import type { LiveHost } from "./host";
import type { TrackSelection } from "./selection";
import { STOPPED_HINT, type LiveState, type Transient } from "./state";

/** After a few tracks in a row that could not play, the next try waits this long. */
const TRY_NEXT_MS = 400;

export class LiveMusic {
  private readonly s: LiveState;
  private readonly t: Transient;
  private readonly lib: Library;
  private errorStreak = 0;
  private playStart = 0;
  private playingOpener = false;
  /** The track plays from the success music: its end takes the scene back to Normal. */
  private playingStinger = false;
  /** When Success began (ms), for the return without a stinger. */
  private successAt = 0;

  constructor(private live: LiveHost, private selection: TrackSelection) {
    this.s = live.s;
    this.t = live.t;
    this.lib = live.lib;
  }

  /** Counts track changes: a try after a failed track is dropped when another change came first. */
  private playSeq = 0;

  async playNext(o: { fadeOut: number; fadeIn: number; delay?: number }, label?: string) {
    this.live.changed(); // what was chosen shows at once
    if (!this.live.engine || this.live.stopped) return;
    this.playSeq++;
    const { next, opener = false, stinger = false } = this.selection.choose();
    // Only when the file is here and the change happens: until then the music that plays goes on
    // and stays named, and a track that never came does not count as played.
    const commit = () => {
      this.logPlayed();
      const prev = this.lib.get(this.t.nowPlaying)?.title;
      this.t.nowPlaying = next?.id ?? null;
      this.playingOpener = opener;
      this.playingStinger = stinger;
      this.t.position = 0;
      this.t.duration = (next?.duration_ms ?? 0) / 1000;
      this.playStart = this.live.now();
      if (next) this.selection.history.played.push({ id: next.id, at: this.live.now() });
      if (prev && next) this.transition(label ?? `Music crossfading over the ambience from "${prev}"`, (o.delay ?? 0) + o.fadeIn);
      this.countDown();
      this.live.changed();
    };
    if (!next) { commit(); await this.live.engine.playMusic(null, o); return; }
    if (next.remote) {
      this.transition(`Fetching “${next.title}”; the music plays on`, 9);
      this.live.changed(false);
    }
    // The next track starts as long before this one's sound ends as the crossfade lasts, so they overlap fully.
    await this.live.engine.playMusic(next.id, { ...o, leadOut: opener ? T.openerHandover : this.live.fade("track"), onTaken: commit });
  }

  private logPlayed() {
    const id = this.t.nowPlaying;
    if (!id || !this.s.sceneId) return;
    const played_ms = this.live.now() - this.playStart;
    const st = this.selection.history.stats.get(id) ?? { ups: 0, downs: 0, skips: 0, plays: 0 };
    st.plays++;
    this.selection.history.stats.set(id, st);
    this.live.log({ type: "play", asset_id: id, scene_id: this.s.sceneId, layer: "music", played_ms });
  }

  private transition(text: string, secs: number) {
    this.t.transition = { text, until: this.live.now() + secs * 1000 };
  }

  async onTrackEnding(assetId: string, ended = false) {
    if (assetId !== this.t.nowPlaying || this.t.silenced === 2) return;
    this.errorStreak = 0;
    // The fight opener ends on a hit: the fight music crossfades in over its last seconds, counted
    // from where its sound ends (not the file, which may run on in silence). Without a measured
    // end the "ending" event comes the same time before the end of the file.
    if (this.playingOpener) return this.playNext({ fadeOut: T.openerHandover, fadeIn: T.openerHandover });
    // Success returns to Normal when the sound of its stinger has ended (tick), or here at the end of the file.
    if (this.s.state === "success" && !this.t.hold) { if (ended) await this.leaveSuccess(); return; }
    await this.playNext(ended ? { fadeOut: 0.2, fadeIn: 2 } : { fadeOut: this.live.fade("track"), fadeIn: this.live.fade("track") });
  }

  async onTrackError(assetId: string, reason: "missing" | "broken") {
    const a = this.lib.get(assetId);
    this.selection.unplayable.set(assetId, { at: this.live.now(), waiting: !!a?.remote });
    // It had taken the last track's place before it turned out broken: it was not played.
    if (this.t.nowPlaying === assetId) {
      this.t.nowPlaying = null;
      if (this.selection.history.played.at(-1)?.id === assetId) this.selection.history.played.pop();
    }
    if (!this.live.engine || this.live.stopped) return;
    // What still plays goes on until another track can take over; the search ends only when none is left.
    const playing = this.live.engine.nowPlaying?.assetId ?? null;
    const c = this.selection.candidates(), aside = this.selection.asideOf(c.state);
    if (!c.ids.some((id) => id !== playing && !aside.has(id))) {
      this.errorStreak = 0;
      this.t.nowPlaying = playing;
      const coming = [...this.selection.unplayable.values()].some((m) => m.waiting);
      this.live.toast(playing ? "No other track here can play right now: this one goes on"
        : coming ? "No music here is in this browser yet: it starts when the first file has arrived"
        : "No music here can play right now", "error");
      return;
    }
    const title = a?.title ?? assetId;
    if (a?.remote) this.live.toast(`“${title}” has not arrived yet; playing another`);
    else this.live.toast(`Cannot play “${title}” (${reason === "broken" ? "the file is damaged" : "the file is missing in this browser"}); playing another`, "error");
    const seq = this.playSeq;
    if (++this.errorStreak > 3) await new Promise((r) => setTimeout(r, TRY_NEXT_MS));
    if (seq === this.playSeq) await this.playNext({ fadeOut: 0.2, fadeIn: 2 });
  }

  /**
   * Success lasts as long as the sound of its stinger (T.successReturn seconds without one). Counted
   * from the playing position, so a jump or a pause by the device moves the return along.
   */
  countDown() {
    if (this.s.state !== "success" || this.t.hold || this.live.stopped) { this.t.returnAt = null; return; }
    const id = this.playingStinger ? this.t.nowPlaying : null;
    const file = this.t.duration, sound = this.lib.end(id ?? "");
    const end = sound && (!file || sound < file) ? sound : file;
    this.t.returnAt = id && end ? this.live.now() + (end - this.t.position) * 1000 : this.successAt + T.successReturn * 1000;
  }

  /** Jumps within the playing track: 0 is its start, 1 its end. */
  seek(fraction: number) {
    if (!this.live.engine || !this.t.started || !this.t.nowPlaying || !this.t.duration) return;
    const to = Math.max(0, Math.min(1, fraction)) * this.t.duration;
    this.live.engine.seekMusic(to);
    this.t.position = to;
    this.live.changed(false);
  }

  /** Plays one track of the current playlist now; starts the session if it has not started. */
  async playTrack(assetId: string) {
    if (!this.selection.candidates().ids.includes(assetId) || assetId === this.t.nowPlaying) return;
    this.selection.forcedNext = assetId;
    if (!this.t.started) { await this.live.start(); return; }
    if (this.live.stopped) { this.live.say(this.lib.get(assetId)?.title ?? "This track"); return; }
    await this.playNext({ fadeOut: this.live.fade("track"), fadeIn: this.live.fade("track") });
  }

  async setState(st: GameState) {
    if (st === this.s.state && st !== "success") return;
    const from = this.s.state;
    this.s.state = st;
    this.t.hold = false;
    this.selection.pendingOpener = null;
    this.playingStinger = false;
    this.successAt = this.live.now();
    this.countDown();
    this.live.log({ type: "state", state: st });
    if (this.live.stopped) this.live.say(st[0].toUpperCase() + st.slice(1));
    if (from === "success" && st === "normal") { await this.playNext({ fadeOut: this.live.fade("state"), fadeIn: this.live.fade("state") }); return; }
    const opener = st === "fight" ? this.live.current?.slots.find((x) => x.state === "fight")?.opener : null;
    if (opener && this.lib.get(opener)?.status === "active") {
      this.selection.pendingOpener = opener;
      await this.playNext({ fadeOut: this.live.fade("state"), fadeIn: 0.3 }, "Fight: opener, then fight music");
      return;
    }
    await this.playNext({ fadeOut: this.live.fade("state"), fadeIn: this.live.fade("state") }, `${st[0].toUpperCase() + st.slice(1)}: music crossfading`);
  }

  private async leaveSuccess() {
    if (this.s.state !== "success") return;
    this.t.returnAt = null;
    this.s.state = "normal";
    this.live.log({ type: "state", state: "normal" });
    this.live.toast("Back to Normal");
    await this.playNext({ fadeOut: this.live.fade("state"), fadeIn: this.live.fade("state") });
  }

  holdSuccess() { this.t.hold = true; this.t.returnAt = null; this.live.changed(false); }

  async setMood(m: string) {
    if (m === this.s.mood) return;
    this.s.mood = m;
    this.live.log({ type: "mood", mood: m });
    const c = this.selection.candidates();
    const skipped = this.selection.asideOf(c.state);
    const fits = c.ids.some((id) => !skipped.has(id) && this.lib.get(id)?.moods?.includes(m));
    this.t.moodGap = fits || !this.s.sceneId ? null : { sceneId: this.s.sceneId, state: c.state, mood: m };
    // A track that already fits the new mood plays on.
    const np = this.t.nowPlaying;
    if (fits && np && c.ids.includes(np) && this.lib.get(np)?.moods?.includes(m)) {
      this.live.toast(`${m}: this track fits, it plays on`);
      this.live.changed();
      return;
    }
    this.live.say(fits ? `${m} music next` : `No ${m} music here: the other music plays`);
    await this.playNext({ fadeOut: T.moodCrossfade, fadeIn: T.moodCrossfade });
  }

  feedback(verdict: Verdict) {
    const id = this.t.nowPlaying;
    if (!id || !this.s.sceneId) return;
    const st = this.selection.history.stats.get(id) ?? { ups: 0, downs: 0, skips: 0, plays: 0 };
    if (verdict === "up") st.ups++; else if (verdict === "down") st.downs++; else st.skips++;
    this.selection.history.stats.set(id, st);
    this.live.log({
      type: "feedback", asset_id: id, scene_id: this.s.sceneId, state: this.s.state, mood: this.s.mood,
      verdict, position_ms: Math.round(this.t.position * 1000),
    });
  }

  async skip(silent = false) {
    if (!this.live.engine || !this.t.started) return;
    if (this.live.stopped) { if (!silent) this.live.toast(STOPPED_HINT); return; }
    this.feedback("skip");
    if (this.s.state === "success") { this.s.state = "normal"; this.t.returnAt = null; }
    const gap = T.skipGap[0] + Math.random() * (T.skipGap[1] - T.skipGap[0]);
    this.live.engine.bridge(T.skipAmbienceBoostDb, T.skipFadeOut + gap + 0.5);
    if (!silent) this.live.toast("Skipped: ambience carries the gap");
    await this.playNext({ fadeOut: T.skipFadeOut, delay: T.skipFadeOut + gap, fadeIn: T.skipFadeIn }, "Skip: ambience bridges the gap");
  }

  /** A session starts, or goes on after a stop: Success counts from here. */
  began() { this.successAt = this.live.now(); }

  /** Follows the position, and takes Success back to Normal when its time is up. */
  tick() {
    const np = this.live.engine?.nowPlaying;
    if (np && np.assetId === this.t.nowPlaying) {
      this.t.position = np.position;
      if (np.duration) this.t.duration = np.duration;
    }
    this.countDown();
    if (this.t.returnAt && this.live.now() >= this.t.returnAt) void this.leaveSuccess();
  }

  /** A track that could not play because its file was not here becomes playable when the file has arrived. */
  filesChanged() {
    let arrived = false;
    for (const [id, m] of this.selection.unplayable) if (m.waiting && this.lib.get(id) && !this.lib.get(id)!.remote) { this.selection.unplayable.delete(id); arrived = true; }
    // The table sits without music because no file came in time (a second device on a slow
    // line): the first one that arrives starts it, without the GM having to press Skip.
    if (arrived && this.live.engine && this.t.started && this.t.silenced === 0 && !this.t.nowPlaying) void this.playNext({ fadeOut: 0.2, fadeIn: 2 });
  }
}
