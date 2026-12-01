// Selection and anti-repetition (docs/domain-model.md, "Selection and anti-repetition").
// score = tag_match + 0.3*rating - recency_penalty - family_penalty; pick by weighted random
// among the top few, never strictly the best.

export interface Candidate {
  id: string;
  moods?: string[];
  family_id?: string;
}

export interface Stats {
  ups: number;
  downs: number;
  skips: number;
  plays: number;
}

export interface History {
  /** Asset ids in play order, oldest first, with epoch-ms start times. */
  played: { id: string; at: number }[];
  /** Assets thumbed down in this slot: excluded. */
  excluded: Set<string>;
  stats: Map<string, Stats>;
}

export const emptyHistory = (): History => ({ played: [], excluded: new Set(), stats: new Map() });

export function rating(s: Stats | undefined): number {
  if (!s) return 0;
  const r = (s.ups - 2 * s.downs - 0.5 * s.skips) / (s.plays + 3);
  return Math.max(-1, Math.min(1, r));
}

export function score(c: Candidate, mood: string, h: History, now: number, prevFamily?: string): number {
  // Without tags, mood is the only facet: a match counts fully, untagged is neutral.
  const tag = c.moods && c.moods.length ? (c.moods.includes(mood) ? 1 : 0) : 0.5;
  let recency = 0;
  const last = [...h.played].reverse().find((p) => p.id === c.id);
  if (last && now - last.at < 30 * 60 * 1000) recency = 1;
  else if (h.played.slice(-3).some((p) => p.id === c.id)) recency = 0.5;
  const fam = prevFamily && c.family_id === prevFamily ? 0.5 : 0;
  return tag + 0.3 * rating(h.stats.get(c.id)) - recency - fam;
}

/**
 * Pick the next track. Never returns `currentId` when another candidate exists.
 * `rng` is injectable for tests.
 */
export function pickNext(
  cands: Candidate[],
  mood: string,
  h: History,
  now: number,
  currentId?: string,
  rng: () => number = Math.random,
  topN = 3,
): Candidate | undefined {
  let pool = cands.filter((c) => !h.excluded.has(c.id));
  if (pool.length > 1 && currentId) pool = pool.filter((c) => c.id !== currentId);
  if (!pool.length) return undefined;
  const prevFamily = cands.find((c) => c.id === currentId)?.family_id;
  const ranked = pool
    .map((c) => ({ c, s: score(c, mood, h, now, prevFamily) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, topN);
  // Weighted random: shift scores to positive weights, keep the gap between them.
  const min = Math.min(...ranked.map((r) => r.s));
  const weights = ranked.map((r) => r.s - min + 0.25);
  const total = weights.reduce((a, b) => a + b, 0);
  let x = rng() * total;
  for (let i = 0; i < ranked.length; i++) {
    x -= weights[i];
    if (x <= 0) return ranked[i].c;
  }
  return ranked[ranked.length - 1].c;
}

/** Next pinned track in sequence mode, skipping excluded ones. */
export function nextInSequence(pins: string[], h: History, currentId?: string): string | undefined {
  const pool = pins.filter((p) => !h.excluded.has(p));
  if (!pool.length) return undefined;
  const i = currentId ? pool.indexOf(currentId) : -1;
  return pool[(i + 1) % pool.length];
}
