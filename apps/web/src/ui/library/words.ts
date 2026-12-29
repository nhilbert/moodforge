// The names of kinds on the Library page, and its two questions before a file leaves scenes.

import type { AssetKind } from "@moodforge/domain";
import { groupOf, type Entry, type Group } from "../../store/libraryView";
import { ask } from "../Confirm";

export const GROUP_LABEL: Record<Group, string> = { all: "Everything", music: "Music", ambience: "Ambience", fx: "Sounds" };
export const KIND_LABEL: Record<AssetKind, string> = { music: "music", stinger: "stinger", ambience_bed: "ambience background", ambience_spot: "ambience spot", fx: "sound" };

export const askDelete = (e: Entry, scenes: string[], onKey: boolean, online: boolean) => ask({
  title: `Delete “${e.a.title}”?`,
  body: [
    scenes.length ? `It is taken out of ${scenes.length === 1 ? "the scene" : `${scenes.length} scenes`}: ${scenes.join(", ")}.${onKey ? " Sound keys it was on stay empty." : ""}` : "No scene uses it.",
    e.local && e.server ? "It is removed from this browser and hidden in the server library and its matches. You can restore it under Where → deleted."
      : e.server ? "It is hidden in the server library and its matches. You can restore it under Where → deleted."
      : e.a.sha256 && !online ? "It is removed from this browser. The server cannot be reached: a copy in the server library stays there."
      : "It is removed from this browser. There is no copy in the server library, so this cannot be undone.",
  ],
  ok: "Delete", danger: true,
});

export const askRefile = ({ a }: Entry, kind: AssetKind, scenes: string[]) => ask({
  title: `File “${a.title}” as ${KIND_LABEL[kind]}?`,
  body: [`It is taken out of ${scenes.length === 1 ? "the scene" : `${scenes.length} scenes`} that use${scenes.length === 1 ? "s" : ""} it as ${GROUP_LABEL[groupOf(a.kind)].toLowerCase()}: ${scenes.join(", ")}. Add it again where it fits now.`],
  ok: "File it",
});
