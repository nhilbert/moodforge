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
 * Pick the next take of a continuous element. Avoids repeating the take that just
 * played when the pool has more than one.
 */
export function nextTake(pool: string[], previous: string | undefined, rng: Rng = Math.random): string | undefined {
  if (!pool.length) return undefined;
  const others = pool.length > 1 ? pool.filter((p) => p !== previous) : pool;
  return others[Math.floor(rng() * others.length) % others.length];
}

/** Human text for an interval, as on the live screen. */
export function everyText([min, max]: [number, number]): string {
  if (max >= 60) {
    const r = (s: number) => Math.round((s / 60) * 10) / 10;
    return `every ${r(min)}–${r(max)} min`;
  }
  return `every ${Math.round(min)}–${Math.round(max)} s`;
}
