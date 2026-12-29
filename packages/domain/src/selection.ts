// Selection and anti-repetition (docs/domain-model.md, "Selection and anti-repetition").
// score = tag_match - recency_penalty - family_penalty; pick by weighted random among the top few.
//
// What makes it a shuffle when tracks score the same (one playlist, the same mood or none):
// - Equals are ranked "not heard for longest first", a track not heard yet in this session before
//   any that was; a draw decides among those equal in that too. The place of a track in its list
//   plays no part.
// - "The top few" are at most three and at most half of what there is to choose from, so a track
//   comes back only after most of the others. While the best one has not been heard yet, only
//   tracks not heard yet are in the draw: every track comes round before one repeats.
// - In the draw, a track counts more the longer it has waited. In a long list the few have waited
//   about equally long and the draw is even; in a list of three it keeps two tracks from taking
//   turns while the third waits, without fixing the order for the evening.
//
// Feedback is not part of the score, neither what counts against a track (a skip, a thumbs-down in
// another scene) nor what counts for it: it makes the track's wait count for less or for more, so
// it comes round later or sooner than its equals, and the others still come round. In the score,
// the smallest minus put a track behind all its equals for good (in a long list a track skipped
// once was not played again that evening), and a dozen liked tracks kept the rest from playing.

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

/**
 * How much of a track's wait counts: 1 without feedback, about 0.7 after one skip (it waits 1.4
 * times as long as its equals), at least 1/16; about 1.7 after a thumbs-up, at most 8.
 * Never 0: whatever was skipped comes round again.
 */
export const waitCounts = (s: Stats | undefined): number => { const r = rating(s); return 2 ** ((r < 0 ? 4 : 3) * r); };

/** How well a track fits right now; what the GM thinks of it is in `waitCounts`. */
export function score(c: Candidate, mood: string, h: History, now: number, prevFamily?: string): number {
  // Without tags, mood is the only facet: a match counts fully, untagged is neutral.
  const tag = c.moods && c.moods.length ? (c.moods.includes(mood) ? 1 : 0) : 0.5;
  let recency = 0;
  const last = [...h.played].reverse().find((p) => p.id === c.id);
  if (last && now - last.at < 30 * 60 * 1000) recency = 1;
  else if (h.played.slice(-3).some((p) => p.id === c.id)) recency = 0.5;
  const fam = prevFamily && c.family_id === prevFamily ? 0.5 : 0;
  return tag - recency - fam;
}

/**
 * Pick the next track: by weighted random among the few best (the note at the top says which those
 * are among equals). Never returns `currentId` when another candidate exists.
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
  // How many tracks were heard since each one last played in this session.
  const since = new Map<string, number>();
  h.played.forEach((p, i) => since.set(p.id, h.played.length - 1 - i));
  const NOT_YET = h.played.length + 1; // longer than any track that was heard
  const ranked = pool
    .map((c) => {
      const waited = since.get(c.id) ?? NOT_YET;
      // `turn`: the wait as it counts, less for a track that was skipped, more for one that is liked.
      return { c, s: score(c, mood, h, now, prevFamily), waited, turn: waited * waitCounts(h.stats.get(c.id)), draw: rng() };
    })
    // Best score first; among equals the one whose turn it is most; then the draw. Before, equals
    // kept their list order: a playlist ran from its top and, once the first tracks counted as
    // fresh again (30 minutes), never reached its end.
    .sort((a, b) => b.s - a.s || b.turn - a.turn || a.draw - b.draw);
  // The few to draw from: at most half of the pool, or in a short list the track before this one
  // would come straight back (A B A) while another waits. Two to choose from are both kept.
  let few = ranked.length === 2 ? 2 : Math.min(topN, Math.ceil(ranked.length / 2));
  // While the best has not been heard yet, no track that was heard is in the draw.
  if (ranked[0].waited === NOT_YET) {
    const firstHeard = ranked.findIndex((r) => r.waited !== NOT_YET);
    if (firstHeard > 0) few = Math.min(few, firstHeard);
  }
  ranked.length = few;
  // Weighted random: shift scores to positive weights, keep the gap between them; the longer a
  // track has waited, the more it counts.
  const min = Math.min(...ranked.map((r) => r.s));
  const weights = ranked.map((r) => (r.s - min + 0.25) * r.turn ** 2);
  const total = weights.reduce((a, b) => a + b, 0);
  let x = rng() * total;
  for (let i = 0; i < ranked.length; i++) {
    x -= weights[i];
    if (x <= 0) return ranked[i].c;
  }
  return ranked[ranked.length - 1].c;
}

/**
 * The tracks a mood leaves to choose from (strict): those tagged with the mood that are not set
 * aside; when none is, all of them, so the music never stops. An untagged track does not fit a mood.
 */
export function moodFit(ids: string[], moodsOf: (id: string) => string[] | undefined, mood: string, excluded: Set<string>): string[] {
  const fit = ids.filter((id) => !excluded.has(id) && !!moodsOf(id)?.includes(mood));
  return fit.length ? fit : ids;
}

/**
 * The moods the live screen shows in its one row when not all of them fit: the chosen one, then
 * those with the most tracks (the earlier in `moods` among equals), as long as they fit. The others
 * go behind "More", whose width is kept free whenever there is something behind it (`alwaysMore`:
 * there are moods without music, which are behind it anyway). Returned in the order of `moods`.
 */
export function moodsInRow(
  moods: { mood: string; count: number; width: number }[], chosen: string,
  room: number, gap: number, moreWidth: number, alwaysMore: boolean,
): string[] {
  const all = moods.reduce((w, m, i) => w + m.width + (i ? gap : 0), 0);
  if (all + (alwaysMore ? moreWidth : 0) <= room) return moods.map((m) => m.mood);
  const ranked = moods.map((m, i) => ({ ...m, i })).sort((a, b) => Number(b.mood === chosen) - Number(a.mood === chosen) || b.count - a.count || a.i - b.i);
  const shown = new Set<string>();
  let used = moreWidth;
  for (const m of ranked) {
    const w = m.width + (shown.size ? gap : 0);
    // The chosen mood always shows, whatever the room.
    if (used + w > room && shown.size) break;
    shown.add(m.mood);
    used += w;
  }
  return moods.filter((m) => shown.has(m.mood)).map((m) => m.mood);
}

/**
 * The mood a scene opens on: the one set for it when some of its music carries it (or none of its
 * music is tagged at all), else the mood most of its music carries, the first of equals. So the
 * live screen never opens on a mood that has no music while another has.
 */
export function openingMood(wanted: string, moodsOfTracks: (string[] | undefined)[]): string {
  const count = new Map<string, number>();
  for (const ms of moodsOfTracks) for (const m of ms ?? []) count.set(m, (count.get(m) ?? 0) + 1);
  if (!count.size || count.has(wanted)) return wanted;
  return [...count].sort((a, b) => b[1] - a[1])[0][0];
}

/**
 * Next pinned track in sequence mode, skipping excluded ones and, with `allowed`, those not in it
 * (the tracks the mood leaves). Counts on from the current track's place in the whole list, so a
 * mood change keeps the order: the next fitting track after the one playing.
 */
export function nextInSequence(pins: string[], h: History, currentId?: string, allowed?: Set<string>): string | undefined {
  const n = pins.length;
  const i = currentId ? pins.indexOf(currentId) : -1;
  for (let k = 1; k <= n; k++) {
    const p = pins[(i + k + n) % n];
    if (!h.excluded.has(p) && (!allowed || allowed.has(p))) return p;
  }
  return undefined;
}

/**
 * The whole list after a track was dragged within a part of it (the playlist shows the tracks that
 * fit the mood, then the others): `part` in its new order. The track lands right before the one
 * that now follows it in the part, or right after the one before it when it is last there.
 */
export function placeWithin(all: string[], part: string[], id: string): string[] {
  const k = part.indexOf(id);
  if (k < 0 || !all.includes(id)) return all;
  const rest = all.filter((x) => x !== id);
  const after = part[k + 1], before = part[k - 1];
  const at = after !== undefined && rest.includes(after) ? rest.indexOf(after)
    : before !== undefined && rest.includes(before) ? rest.indexOf(before) + 1 : rest.length;
  rest.splice(at, 0, id);
  return rest;
}

/** Moves one entry of a list from one place to another. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
