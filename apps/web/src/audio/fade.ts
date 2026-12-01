// Gain automation helpers. Equal-power curves keep the summed loudness steady while two
// uncorrelated sources cross (a linear crossfade dips by about 3 dB in the middle).

const STEPS = 64;

/** Ramp an AudioParam from its current value to `to` over `secs`, starting `delay` seconds from now. */
export function fade(ctx: BaseAudioContext, p: AudioParam, to: number, secs: number, delay = 0): void {
  const now = ctx.currentTime;
  // Start a few ms ahead so the curve never collides with the hold event at `now`.
  const t0 = now + 0.005 + delay;
  const from = p.value;
  p.cancelScheduledValues(now);
  p.setValueAtTime(from, now);
  if (secs <= 0.01) {
    p.setValueAtTime(to, t0);
    return;
  }
  const curve = new Float32Array(STEPS);
  for (let i = 0; i < STEPS; i++) {
    const x = i / (STEPS - 1);
    // Rising: sin; falling: cos. Both are equal-power halves.
    const w = to >= from ? Math.sin((x * Math.PI) / 2) : 1 - Math.cos((x * Math.PI) / 2);
    curve[i] = from + (to - from) * w;
  }
  p.setValueCurveAtTime(curve, t0, secs);
}

/** Short linear move for fader drags (avoids zipper noise). */
export function glide(ctx: BaseAudioContext, p: AudioParam, to: number, secs = 0.06): void {
  const now = ctx.currentTime;
  p.cancelScheduledValues(now);
  p.setValueAtTime(p.value, now);
  p.linearRampToValueAtTime(to, now + secs);
}
