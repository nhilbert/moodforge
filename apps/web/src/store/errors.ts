// Failures the app can say something useful about: a message for the GM and a code that says which
// way out to offer (ui/Problem.tsx) and whether trying again can help.

import type { ApiErrorCode } from "@moodforge/domain";

export type ErrorCode =
  // answered by the server
  | ApiErrorCode
  // found out in the browser
  /** No connection, or no answer in time. */
  | "offline"
  /** A sign-in page (or a redirect to one) came instead of the server's answer. */
  | "signin"
  /** An order went out and no answer came back: it may have arrived. */
  | "unclear"
  /** The same order had arrived although its answer got lost: nothing was ordered now. */
  | "repeated"
  /** This browser has no room left. */
  | "full"
  /** A download is not the file it should be. */
  | "damaged"
  /** Given up on purpose: the file was deleted meanwhile. */
  | "stopped";

/** A failed step: what happened, and a code that says which way out to offer. */
export class ApiError extends Error {
  constructor(message: string, readonly code: ErrorCode, readonly status = 0) {
    super(message);
  }
}

export const codeOf = (e: unknown): ErrorCode | undefined => (e instanceof ApiError ? e.code : undefined);

export const NO_ROOM = "This browser has no room for more sound files. Free disk space, or free space under Settings › This browser.";

/** Whether a write failed because the browser's storage is full. */
export const isFull = (e: unknown) => (e as { name?: string } | null)?.name === "QuotaExceededError" || codeOf(e) === "full";

export const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes > 100 * 1024 * 1024 ? 0 : 1)} MB`;
