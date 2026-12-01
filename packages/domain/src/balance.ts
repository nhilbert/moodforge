// Balance triangle: a point inside the music/ambience/fx triangle, stored as
// barycentric weights summing to 1 (domain model, LiveState.balance).

export type Weights = [number, number, number]; // music, ambience, fx
export type Point = [number, number];
export type Triangle = [Point, Point, Point];

/** Vertex layout used by the live screen (viewBox 320x300): music top, ambience left, fx right. */
export const TRIANGLE: Triangle = [
  [160, 30],
  [24, 262],
  [296, 262],
];

export function toPoint(w: Weights, t: Triangle = TRIANGLE): Point {
  return [
    w[0] * t[0][0] + w[1] * t[1][0] + w[2] * t[2][0],
    w[0] * t[0][1] + w[1] * t[1][1] + w[2] * t[2][1],
  ];
}

/** Barycentric weights of a point, clamped into the triangle. */
export function toWeights(x: number, y: number, t: Triangle = TRIANGLE): Weights {
  const [[x1, y1], [x2, y2], [x3, y3]] = t;
  const d = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3);
  let a = ((y2 - y3) * (x - x3) + (x3 - x2) * (y - y3)) / d;
  let b = ((y3 - y1) * (x - x3) + (x1 - x3) * (y - y3)) / d;
  let c = 1 - a - b;
  a = Math.max(0, a);
  b = Math.max(0, b);
  c = Math.max(0, c);
  const s = a + b + c || 1;
  return [a / s, b / s, c / s];
}

/**
 * Relative layer levels 0..1. The loudest layer sits at full level; the others are
 * scaled by their weight relative to it, so the centre means "all equal".
 */
export function levels(w: Weights): Weights {
  const m = Math.max(...w) || 1;
  return [w[0] / m, w[1] / m, w[2] / m];
}

/**
 * Layer gain from a relative level (0..1, loudest layer = 1). Gentle on purpose: the
 * first test at the table (2026-12-01) showed that a fader taper here made a layer vanish
 * as soon as the puck left the centre. Now a layer loses at most RANGE_DB across most of
 * the triangle and fades to silence only in the band next to the opposite edge
 * (relative level below EDGE). Both values are starting points to tune by ear.
 */
export const LAYER_RANGE_DB = 18;
export const LAYER_EDGE = 0.15;

export function layerGain(rel: number): number {
  const r = Math.max(0, Math.min(1, rel));
  if (r <= 0) return 0;
  const db = -LAYER_RANGE_DB * (1 - r);
  return Math.pow(10, db / 20) * Math.min(1, r / LAYER_EDGE);
}

/** Display value 0..100 on a 40 dB scale, so the numbers follow what is heard. */
export function gainToDisplay(g: number): number {
  if (g <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(100 * (1 + (20 * Math.log10(g)) / 40))));
}

/**
 * Fader position (0..1) to linear gain. A 0..1 slider maps to -48..0 dB with a
 * hard zero at the bottom; this is closer to how loudness is heard than a linear fader.
 * The range is a starting value to tune by ear.
 */
export function faderToGain(v: number, rangeDb = 48): number {
  if (v <= 0.001) return 0;
  const db = (Math.min(1, v) - 1) * rangeDb;
  return Math.pow(10, db / 20);
}

export const PRESETS: Record<string, Weights> = {
  music: [0.8, 0.15, 0.05],
  ambience: [0.15, 0.75, 0.1],
  sounds: [0.2, 0.3, 0.5],
  equal: [1 / 3, 1 / 3, 1 / 3],
};
