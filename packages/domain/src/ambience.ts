// Scheduling helpers for ambience elements (docs/domain-model.md, AmbienceElement).

export type Rng = () => number;

/** Seconds until the next spot sound, uniform in [min, max]. */
export const nextSpotDelay = ([min, max]: [number, number], rng: Rng = Math.random) =>
  min + rng() * Math.max(0, max - min);

/** Random stereo position in [-range, range]. */
export const spotPan = (range = 0.7, rng: Rng = Math.random) => (rng() * 2 - 1) * range;

/** Random gain variation for spot sounds: -6..0 dB as a linear factor. */
export const spotGainJitter = (rng: Rng = Math.random) => Math.pow(10, (-6 * rng()) / 20);

/**
 * The takes of a continuous element in the order to try them for the next turn: random, but the one
 * that just played last (an audible repeat), and those that are `ready` before those still to be
 * loaded. When one cannot be played the next in the order takes its place, so the element goes on.
 */
export function takeOrder(pool: string[], previous: string | undefined, ready: (id: string) => boolean = () => true, rng: Rng = Math.random): string[] {
  const place = (id: string) => (id === previous ? 2 : ready(id) ? 0 : 1);
  return [...new Set(pool)].map((id) => ({ id, k: place(id) + rng() })).sort((a, b) => a.k - b.k).map((x) => x.id);
}

/** Human text for an interval, as on the live screen. */
export function everyText([min, max]: [number, number]): string {
  if (max >= 60) {
    const r = (s: number) => Math.round((s / 60) * 10) / 10;
    return `every ${r(min)}–${r(max)} min`;
  }
  return `every ${Math.round(min)}–${Math.round(max)} s`;
}
