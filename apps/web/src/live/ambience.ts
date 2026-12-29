// The background in play: which one, its parts switched and changed for this session, and parts added to it.

import { T, newId, type AmbienceElement, type Asset, type Scene, type Soundscape } from "@moodforge/domain";
import type { Part } from "../audio/types";
import type { LiveHost } from "./host";
import type { SceneSaves } from "./sceneSaves";
import { STOPPED_HINT, targetOf, type LiveState, type PartChange, type Target } from "./state";

export class LiveAmbience {
  private readonly s: LiveState;

  constructor(private live: LiveHost, private saves: SceneSaves) {
    this.s = live.s;
  }

  /** Current soundscape definition including live-added parts. */
  soundscape(): Soundscape | null {
    const sc = this.live.scene(this.s.scapeSceneId) ?? this.live.current;
    const base = sc?.soundscapes.find((x) => x.id === this.s.soundscapeId) ?? sc?.soundscapes[0];
    if (!base) return null;
    return { ...base, elements: [...base.elements, ...this.s.extra] };
  }

  elementOn(el: AmbienceElement) { return this.s.parts[el.id]?.on ?? el.default_on; }
  elementLevel(el: AmbienceElement) { return this.s.parts[el.id]?.level ?? el.level; }

  /** Remembers a live change for this session; back at the scene's value there is nothing to remember. */
  private keepPart(el: AmbienceElement, to: { on?: boolean; level?: number }) {
    const p: PartChange = { ...this.s.parts[el.id], ...to, onFrom: el.default_on, levelFrom: el.level };
    if (p.on === el.default_on) delete p.on;
    if (p.level === el.level) delete p.level;
    if (p.on === undefined && p.level === undefined) delete this.s.parts[el.id];
    else this.s.parts[el.id] = p;
  }

  /** Parts of the running background play other than the scene says. */
  get partsChanged() { return !!this.soundscape()?.elements.some((e) => this.s.parts[e.id]); }
  /** Any part does, in any scene: kept from the session before a reload. */
  get sessionChanges() { return Object.keys(this.s.parts).length > 0; }
  /** The running background's parts back to the scene's values. */
  resetParts() {
    for (const e of this.soundscape()?.elements ?? []) delete this.s.parts[e.id];
    this.live.toast("Ambience as the scene has it");
    this.live.changed();
    void this.reload();
  }
  /** Ends the session kept from before the reload: every scene starts with its own values. */
  forgetSession() { this.s.parts = {}; this.live.changed(); }

  /** The scenes changed. */
  followEdits(scenes: Scene[]) {
    // A part whose own value was edited follows the scene again.
    for (const el of scenes.flatMap((s) => s.soundscapes.flatMap((x) => x.elements))) {
      const p = this.s.parts[el.id];
      if (!p) continue;
      if (p.onFrom !== el.default_on) delete p.on;
      if (p.levelFrom !== el.level) delete p.level;
      Object.assign(p, { onFrom: el.default_on, levelFrom: el.level });
      if (p.on === undefined && p.level === undefined) delete this.s.parts[el.id];
    }
  }

  /** `sync`: only what differs from what plays changes, else the background crossfades in. */
  async apply(secs: number, sync = false) {
    const sc = this.soundscape();
    if (!this.live.engine || this.live.stopped) return;
    if (sc) { this.s.soundscapeId = sc.id; this.s.scapeSceneId ??= this.s.sceneId; }
    // Asked when the files are here: a part switched while they were loading starts as it was switched.
    const parts = (): Part[] => {
      const now = this.soundscape();
      return ((now && now.id === sc?.id ? now : sc)?.elements ?? []).map((el) => ({ el, on: this.elementOn(el), level: this.elementLevel(el) }));
    };
    await this.live.engine[sync ? "syncSoundscape" : "setSoundscape"](sc, secs, parts);
  }

  async toggleElement(id: string) {
    const scape = this.soundscape();
    const el = scape?.elements.find((e) => e.id === id);
    if (!scape || !el) return;
    const on = !this.elementOn(el);
    this.keepPart(el, { on });
    this.live.toast(this.live.stopped ? `${el.label} ${on ? "on" : "off"}. ${STOPPED_HINT}` : `${el.label} ${on ? "fading in" : "fading out"}`);
    this.live.changed();
    await this.live.engine?.setElement(scape.id, el, on, this.elementLevel(el));
  }

  setElementLevel(id: string, v: number) {
    const el = this.soundscape()?.elements.find((e) => e.id === id);
    if (!el) return;
    this.keepPart(el, { level: v });
    this.live.engine?.setElementLevel(id, v);
    this.live.changed();
  }

  async switchTo(sceneId: string, scapeId: string) {
    if (scapeId === this.s.soundscapeId) return;
    const sc = this.live.scene(sceneId);
    const scape = sc?.soundscapes.find((x) => x.id === scapeId);
    if (!scape) return;
    this.s.soundscapeId = scapeId;
    this.s.scapeSceneId = sceneId;
    this.s.extra = [];
    this.live.log({ type: "soundscape", soundscape_id: scapeId });
    this.live.say(`Ambience crossfading to "${scape.name}"`);
    this.live.changed();
    await this.apply(T.soundscapeCrossfade);
  }

  async addElement(a: Asset) {
    await this.addPart({
      id: newId(), label: a.title, type: a.kind === "ambience_spot" ? "occasional" : "continuous",
      assets: [a.id], default_on: true, level: 0.6,
      interval_s: a.kind === "ambience_spot" ? [6, 20] : undefined, pan_range: 0.7,
    });
  }

  /**
   * Adds a part to the running background (from another background, the plan or a new file) and
   * fades it in. It stays until the background changes; a copy gets its own id, so the same part
   * can sit in two backgrounds.
   */
  async addPart(el: AmbienceElement, at?: Target) {
    const part: AmbienceElement = { ...el, id: newId(), default_on: true };
    // Asked for in a background that no longer plays (the place changed while it was generated or
    // fetched): saved there, heard when that background plays again.
    const now = targetOf(this.s); // compared in the form `at` was taken in (no background: "", not null)
    if (at && (at.soundscapeId !== now.soundscapeId || at.scapeSceneId !== now.scapeSceneId)) {
      // The scene whose background it was asked for; if that is not among the scenes, the scene it was asked in.
      const owner = this.live.scene(at.scapeSceneId) ?? this.live.scene(at.sceneId);
      const scape = owner?.soundscapes.find((x) => x.id === at.soundscapeId) ?? owner?.soundscapes[0];
      if (!owner || !scape) {
        // Generated and paid for: it must not vanish without a word.
        this.live.toast(`${part.label} is in your library, but the place it was made for is no longer loaded. Add it from the ambience finder.`);
        this.live.changed(false);
        return;
      }
      scape.elements = [...scape.elements, part];
      const saved = await this.saves.save(owner.id, (s) => {
        const sp = s.soundscapes.find((x) => x.id === scape.id) ?? s.soundscapes[0];
        if (sp && !sp.elements.some((e) => e.id === part.id)) sp.elements.push(part);
      });
      if (saved) this.live.toast(`${part.label} added to ${owner.name}; it plays there`);
      this.live.changed();
      return;
    }
    // It joins the running background in its scene and is saved there, so it stays and reaches the other devices.
    const owner = this.live.scene(this.s.scapeSceneId) ?? this.live.current;
    const scape = owner?.soundscapes.find((x) => x.id === this.s.soundscapeId) ?? owner?.soundscapes[0];
    if (owner && scape) {
      scape.elements = [...scape.elements, part];
      void this.saves.save(owner.id, (s) => {
        const sp = s.soundscapes.find((x) => x.id === scape.id) ?? s.soundscapes[0];
        if (sp && !sp.elements.some((e) => e.id === part.id)) sp.elements.push(part);
      });
    } else this.s.extra = [...this.s.extra, part];
    this.live.toast(this.live.stopped ? `${part.label} added. ${STOPPED_HINT}` : `${part.label} added, fading in`);
    this.live.changed();
    // A place without a background had none running: the new part starts one.
    const running = this.soundscape();
    if (this.live.engine && this.live.sounding && running && !this.live.engine.soundscape) await this.apply(T.elementFade, true);
    else await this.live.engine?.setElement(running?.id ?? "", part, true);
  }

  /** Assets the running background already uses (to leave them out of proposals). */
  partAssets(): Set<string> {
    return new Set((this.soundscape()?.elements ?? []).flatMap((e) => e.assets));
  }

  /** After edits in the scenes, and on the way back to the live screen: what plays goes on, only what was changed changes. */
  async reload() { if (this.live.sounding) await this.apply(1, true); }
}
