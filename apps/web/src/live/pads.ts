// The scene's sounds: played by key or click, and their order.

import type { FxPad, Scene } from "@moodforge/domain";
import type { Library } from "../store/library";
import type { LiveHost } from "./host";
import type { SceneSaves } from "./sceneSaves";
import { PAD_KEYS, STOPPED_HINT, type LiveState, type Target, type Transient } from "./state";

export class Pads {
  private readonly s: LiveState;
  private readonly t: Transient;
  private readonly lib: Library;

  constructor(private live: LiveHost, private saves: SceneSaves) {
    this.s = live.s;
    this.t = live.t;
    this.lib = live.lib;
  }

  /**
   * The scene's sounds are an ordered list: positions 1 to 8 are the keys 1 to 8, the rest are
   * played by click. Every change renumbers the list and saves it with the scene, so it is there
   * next session too.
   */
  private async edit(change: (pads: FxPad[]) => FxPad[], sc = this.live.current): Promise<boolean> {
    if (!sc) return false;
    const put = (s: Scene) => {
      const next = change([...s.pads].sort((a, b) => a.key - b.key)).map((p, i) => ({ ...p, key: i + 1 }));
      // Empty places after the eighth hold no key and no sound: drop them.
      while (next.length > PAD_KEYS && !next[next.length - 1].asset_id) next.pop();
      s.pads = next;
    };
    put(sc);
    const ok = await this.saves.save(sc.id, put);
    this.live.changed();
    return ok;
  }

  /**
   * Adds a sound to the current scene: into `at` (a position, replacing what is there), else onto the
   * first empty key, else at the end of the list. Returns its position, or 0 when it is there already.
   */
  async assign(assetId: string, label: string, at?: number, target?: Target): Promise<number> {
    // A sound asked for in another scene (the place changed while it was made) goes to that scene.
    const sc = target ? this.live.scene(target.sceneId) : this.live.current;
    if (!sc) return 0;
    const elsewhere = sc.id !== this.s.sceneId;
    const already = sc.pads.find((p) => p.asset_id === assetId);
    if (already && already.key !== at) return 0;
    let pos = 0;
    const saved = await this.edit((pads) => {
      const pad: FxPad = { key: 0, label, asset_id: assetId };
      const free = pads.findIndex((p, i) => i < PAD_KEYS && !p.asset_id);
      const i = at ? at - 1 : free;
      if (i >= 0 && i < pads.length) pads[i] = pad; else pads.push(pad);
      pos = (i >= 0 && i < pads.length ? i : pads.length - 1) + 1;
      return pads;
    }, sc);
    if (!saved) return pos;
    if (elsewhere) { this.live.toast(`${label} added to the sounds of ${sc.name}`); return pos; }
    this.preload(sc);
    this.live.toast(pos <= PAD_KEYS ? `${label} on key ${pos}` : `${label} added (no key: click to play)`);
    return pos;
  }

  /** Takes a sound off the scene. On keys 1 to 8 the place stays empty; further down the list closes up. */
  async remove(key: number) {
    await this.edit((pads) => {
      const i = key - 1;
      if (i < PAD_KEYS) pads[i] = { key: 0, label: "", asset_id: null };
      else pads.splice(i, 1);
      return pads;
    });
  }

  /** Moves a sound to another position: into it when it is empty, else the sounds in between shift by one. */
  async move(key: number, to: number) {
    if (to < 1 || to === key) return;
    await this.edit((pads) => {
      const dest = pads[to - 1];
      if (dest && !dest.asset_id && pads[key - 1]) { pads[to - 1] = pads[key - 1]; pads[key - 1] = dest; return pads; }
      const [p] = pads.splice(key - 1, 1);
      if (!p) return pads;
      while (pads.length < to - 1) pads.push({ key: 0, label: "", asset_id: null });
      pads.splice(to - 1, 0, p);
      return pads;
    });
  }

  async play(assetId: string | null, key?: number) {
    if (!assetId) return;
    if (!this.t.started) await this.live.start();
    // Silence holds until Resume, for a single sound too.
    if (this.t.silenced) { this.live.toast(this.live.stopped ? STOPPED_HINT : "Silence is on: Resume to hear"); return; }
    if (key) { this.t.flash = { key, at: this.live.now() }; this.live.changed(false); }
    // A file that is here only has to be read and decoded the first time, which takes a moment, not
    // a download: it gets that moment. One still on its way from the server does not hold the key.
    const here = !!this.lib.get(assetId) && !this.lib.get(assetId)!.remote;
    const r = await this.live.engine?.playFx(assetId, here);
    if (r === "loading") this.live.toast(here ? "This sound is still being prepared; press again in a moment" : "This sound is still downloading; press again in a moment");
    else if (r === "missing") this.live.toast("Sound not available here (not downloaded yet, and no connection?)", "error");
    else if (r === "held") this.live.toast("The device holds the sound: press Continue, then the sound again");
  }

  async press(key: number) {
    const p = this.live.current?.pads.find((x) => x.key === key);
    if (p) await this.play(p.asset_id, key);
  }

  preload(sc: Scene) {
    this.live.engine?.setPads(sc.pads.map((p) => p.asset_id).filter((x): x is string => !!x));
  }
}
