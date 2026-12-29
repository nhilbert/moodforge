// Writing one text-to-music prompt for a scene built by hand (Scenes tab, "✦ Describe what you need").
// The scene's name and summary describe a place; a music model needs genre, instruments, tempo and
// feeling instead. The table guidance (background level, crescendo for an opener, vocals) is added
// later by generationPrompt, so the prompt written here leaves it out.

import { isMusicMood, MUSIC_MOODS } from "@moodforge/domain";
import { jsonPart } from "./json";
import type { MoodItem, MusicPromptInput } from "./types";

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

// ---------- mood tags for tracks made before they were tagged ----------

export const MOOD_SYSTEM = `You tag background music for a tabletop role-playing game with its mood. For each track you get its generation prompt or title. Choose the one mood from this list that fits best: ${MUSIC_MOODS.join(", ")}.

Fight music usually is Danger (or Horror, Epic), success cues Triumphant. Judge by the music described (tempo, instruments, feeling), not by single words. If a text says nothing about how the music feels, leave that track out.

Answer with one JSON object only, mapping each track's key to its mood, e.g. {"1": "Calm", "2": "Danger"}.`;

/** The tracks numbered 1, 2, 3…: the library's long ids would be copied into the answer, which costs more and goes wrong more easily. */
export function moodMessage(items: MoodItem[]): string {
  return items.map((i, n) => `${n + 1}: ${i.text.replace(/\s+/g, " ").trim().slice(0, 400)}`).join("\n");
}

/** The valid pairs of an answer by the tracks' keys, anything else dropped; null when the answer cannot be read. */
export function readMoods(text: string, items: MoodItem[]): Record<string, string> | null {
  let raw: unknown;
  try { raw = JSON.parse(jsonPart(text)); } catch { return null; }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((raw ?? {}) as Record<string, unknown>)) { const i = items[Number(k) - 1]; if (i && isMusicMood(v)) out[i.key] = v; }
  return out;
}

const WORDS: [RegExp, string][] = [
  [/horror|dread|eerie|creep|haunt/i, "Horror"], [/fight|battle|combat|driving|percussion/i, "Danger"],
  [/triumph|victory|fanfare|success/i, "Triumphant"], [/tense|suspense|uneasy/i, "Tense"],
  [/sad|melanchol|lament|mourn/i, "Melancholy"], [/sacred|choir|temple|holy/i, "Sacred"],
  [/epic|heroic|grand/i, "Epic"], [/happy|merry|tavern|jolly|playful/i, "Light-hearted"],
  [/mystery|mysterious|dark ambient|drone/i, "Mystery"], [/calm|peaceful|gentle|quiet|soft/i, "Calm"],
];

/** Without a model (recorded planner, tests): a mood from key words, if any. */
export function guessMoods(items: MoodItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of items) { const hit = WORDS.find(([re]) => re.test(i.text)); if (hit) out[i.key] = hit[1]; }
  return out;
}
