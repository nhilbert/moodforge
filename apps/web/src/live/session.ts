// The live state from one page to the next: stored in this browser, so a reload goes on where it was.
// What was switched for one evening ends with it (SESSION_GAP_MS).

import { SESSION_GAP_MS, type LiveState } from "./state";

export type LiveStorage = Pick<Storage, "getItem" | "setItem">;

const LS_KEY = "moodforge.live.v1";

const DEFAULT: LiveState = {
  sceneId: null, state: "normal", mood: "Mystery",
  weights: [0.36, 0.44, 0.2], mode: "tri", xf: 0.45, fxFixed: 0.8, main: 0.7,
  soundscapeId: null, scapeSceneId: null, parts: {}, extra: [], rated: {},
};

export function loadSession(storage: LiveStorage): LiveState {
  let saved: Partial<LiveState> & { elOn?: unknown; elLevel?: unknown } = {};
  try { saved = JSON.parse(storage.getItem(LS_KEY) || "{}"); } catch { /* fresh start */ }
  // Until 2026-12 live switches were kept here for good, without the session they belonged to.
  delete saved.elOn;
  delete saved.elLevel;
  return { ...DEFAULT, ...saved, parts: { ...saved.parts } };
}

export function saveSession(storage: LiveStorage, s: LiveState) {
  try { storage.setItem(LS_KEY, JSON.stringify(s)); } catch { /* storage full or blocked */ }
}

/** A session that ended long ago leaves no switches behind for the next one. */
export function endOldSession(s: LiveState, now: number) {
  if (now - (s.activeAt ?? 0) <= SESSION_GAP_MS) return;
  s.parts = {};
  s.activeAt = now;
}
