// What the parts of the scenes tab share: the scene being edited with the ways to change it (Ctx),
// and what is selected in the middle column and so open on the right (Sel). Types only.

import type { Asset, AssetKind, GameState, Scene } from "@moodforge/domain";
import type { Library } from "../../store/library";
import type { Setup } from "../../store/db";
import type { Health } from "../../store/server";
import type { PlaylistEdit } from "../../store/planMusic";

export type Sel =
  | { k: "track"; state: GameState; id: string }
  | { k: "opener" }
  | { k: "part"; bed: string; el: string }
  | { k: "pad"; key: number }
  | { k: "add-music"; state: GameState }
  | { k: "add-part"; bed: string }
  | null;

export interface Ctx {
  lib: Library;
  srv: Health | null;
  sc: Scene;
  edit: (f: (s: Scene, all: Setup) => void) => Promise<void>;
  /** Takes something out of the scene and offers it back ("Undo" calls `put`, then `after`). */
  takeOut: (what: string, take: (s: Scene) => void, put: (s: Scene) => void | boolean, after?: () => void | Promise<void>) => Promise<void>;
  /** Writes a change to this scene's music into the adventure plan too (nothing happens for scenes built by hand). */
  plan: (state: GameState, edit: PlaylistEdit) => void;
  /**
   * Brings own files in and says what happened; `into` names the place they are for and lists what
   * it holds. `only`: the kinds that place takes, when a copy the library has as another kind cannot go there.
   */
  files: (f: File[], kind: AssetKind, into: { name: string; has: string[]; only?: AssetKind[] }) => Promise<Asset[]>;
  /** Files from the computer are being dragged over the window. */
  dragging: boolean;
  listen: (id: string) => Promise<void>;
  playing: string | null;
  sel: Sel;
  setSel: (s: Sel) => void;
}
