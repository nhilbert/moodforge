// The words and colours for what the domain names (docs/glossary.md).

import type { GameState, Vocals } from "@moodforge/domain";

export const STATE_LABEL: Record<GameState, string> = { normal: "Normal", fight: "Fight", success: "Success" };
export const VOCALS_LABEL: Record<Vocals, string> = { none: "Instrumental", wordless: "Wordless choir", lyrics: "Lyrics" };
/** The voices to choose from, in the order they are offered. */
export const VOCALS = Object.entries(VOCALS_LABEL) as [Vocals, string][];
export const LAYER_COLOR = { music: "var(--c-music)", ambience: "var(--c-atmo)", fx: "var(--c-fx)" } as const;
