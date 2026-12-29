// Changes made in play go into the stored scenes; what is stored comes back from there. While a change is
// on its way the scenes in memory are ahead, so older stored ones do not replace them.

import type { Scene } from "@moodforge/domain";
import { setupStore } from "../store/setupStore";

export class SceneSaves {
  /** `use`: plays on with these scenes. */
  constructor(private use: (scenes: Scene[]) => void, private toast: (text: string) => void) {}

  /** Saves of its own that are still on their way: until they are through, the scenes here are ahead of the stored ones. */
  private saving = 0;
  private stored: Scene[] | null = null;
  /** The stored scenes changed (a screen, a sync, another tab, or this controller): plays on with them. */
  take(scenes: Scene[]) {
    this.stored = scenes;
    if (!this.saving) this.takeStored();
  }
  private takeStored() {
    const s = this.stored;
    this.stored = null;
    // A copy: changes made here show at once and are stored by `save`, never through a shared object.
    if (s) this.use(structuredClone(s));
  }

  /** Changes one scene in the stored scenes the same way as in memory. False (and a word to the GM) when it could not be stored. */
  async save(sceneId: string, change: (s: Scene) => void): Promise<boolean> {
    this.saving++;
    try {
      await setupStore.update((x) => { const s = x.scenes.find((y) => y.id === sceneId); if (!s) return false; change(s); });
      return true;
    } catch (e) {
      this.toast(`Not saved, it holds until the app is reloaded: ${(e as Error).message}`);
      return false;
    } finally {
      this.saving--;
      if (!this.saving) this.takeStored();
    }
  }
}
