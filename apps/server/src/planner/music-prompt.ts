// Writing one text-to-music prompt for a scene built by hand (Scenes tab, "✦ Describe what you need").
// The scene's name and summary describe a place; a music model needs genre, instruments, tempo and
// feeling instead. The table guidance (background level, crescendo for an opener, vocals) is added
// later by generationPrompt, so the prompt written here leaves it out.

import type { MusicPromptInput } from "./types";

export const MUSIC_PROMPT_SYSTEM = `You write prompts for a text-to-music model (ElevenLabs Music). The music plays quietly in the background of a tabletop role-playing game while people talk. The game master gives you a scene (a place or situation, often described in words about what is there, not how it sounds) and the game state the music is for. Turn it into music.

Write one prompt of one to three sentences, in English, that names:
- genre or style (e.g. dark ambient, medieval folk, orchestral, celtic, minimal drone),
- the lead instruments and textures,
- tempo (in BPM or words) and rhythm,
- the feeling, in musical terms (harmony, register, dynamics).

Rules:
- Describe sound, not the place: no place names, character names, plot or story events. "A ruined mill at night" becomes something like "sparse, cold strings and a low drone".
- No artist, composer, band or song names (the model refuses them).
- State "normal": steady background, no big climax. "fight": driving, tense, propulsive. "success": a short, resolving, uplifting cue.
- Leave out how the music is used at the table, vocals and length: those are added later.
- If the game master gave own wishes or a draft, keep what they asked for and improve the rest.

Answer with the prompt only: no quotes, no heading, no explanation.`;

const STATE_WORDS = { normal: "normal (background while exploring and talking)", fight: "fight", success: "success (a short cue when the group succeeds)" } as const;

export function musicPromptMessage(i: MusicPromptInput): string {
  return [
    `Scene: ${i.scene.trim() || "(no name)"}`,
    i.summary.trim() ? `About the scene: ${i.summary.trim()}` : "",
    `Game state: ${STATE_WORDS[i.state]}${i.kind === "stinger" ? ", as a short stinger" : ""}`,
    i.mood ? `Mood: ${i.mood}` : "",
    i.intensity ? `Intensity: ${i.intensity}` : "",
    i.draft?.trim() ? `The game master's wishes or draft: ${i.draft.trim()}` : "",
  ].filter(Boolean).join("\n");
}

/** The prompt line from an answer: drops quotes, a "Prompt:" label and anything after a blank line. */
export function cleanMusicPrompt(text: string): string {
  let t = text.trim().split(/\n\s*\n/)[0].trim();
  t = t.replace(/^(prompt|music prompt)\s*:\s*/i, "");
  t = t.replace(/^["“'](.*)["”']$/s, "$1").trim();
  return t.replace(/\s+/g, " ");
}

/** Without a model (recorded planner, tests): a plain prompt from mood and state. */
export function fallbackMusicPrompt(i: MusicPromptInput): string {
  const base = i.state === "fight" ? "Driving percussion and low strings, around 130 BPM, tense and propulsive"
    : i.state === "success" ? "Short brass and strings phrase that rises and resolves on a bright major chord"
    : "Slow ambient pads with a soft solo instrument, around 70 BPM, steady and unobtrusive";
  return [`${base}.`, i.mood ? `${i.mood} mood.` : "", i.draft?.trim() ? i.draft.trim() : ""].filter(Boolean).join(" ");
}
