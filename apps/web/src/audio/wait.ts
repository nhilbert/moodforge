// Waiting with a limit: a change must not hang on a file that does not come.

/** Resolves with the value, or undefined once `ms` passed (the work goes on in the background). */
export function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]);
}

/**
 * How long a change waits for a file this browser does not have yet (a second device, files still
 * coming). Until then what plays goes on; after it the change gives up on that file.
 */
export const FETCH_WAIT_MS = 8000;
