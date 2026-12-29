// Transition defaults from docs/domain-model.md ("Transitions"). All values are
// starting points to tune by ear; no source gives preferred crossfade lengths.

export const T = {
  nextTrackCrossfade: 4,
  skipFadeOut: 2,
  skipGap: [1, 3] as [number, number],
  skipFadeIn: 3,
  skipAmbienceBoostDb: 3,
  stateCrossfade: 2,
  sceneMusicFadeOut: 3,
  sceneMusicFadeIn: 4,
  sceneAmbienceCrossfade: 6,
  elementFade: 2,
  soundscapeCrossfade: 4,
  moodCrossfade: 4,
  silenceFade: 2,
  /**
   * Success lasts until the sound of its stinger ends. Only without one (no success music in the
   * scene) does it return to normal after this many seconds. "Hold" keeps it either way.
   */
  successReturn: 12,
  /** Continuous ambience takes overlap by this much when one take hands over to the next. */
  bedCrossfade: 3,
  /** Start the next music track this many seconds before the current one ends. */
  trackLeadOut: 4,
  /** The fight opener hands over to the fight music this many seconds before its sound ends. */
  openerHandover: 2,
} as const;

export const dbToGain = (db: number) => Math.pow(10, db / 20);
