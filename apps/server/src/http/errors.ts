// Errors on their way to the caller: every one becomes a status, a code the app can act on and a message for the GM.

import type { ApiErrorBody, ApiErrorCode } from "@moodforge/domain";
import { KeyReused } from "../db";
import { Conflict, Deleted, NotFound } from "../errors";
import { InvalidUpload } from "../extract";
import { BudgetError } from "../generation";
import { LiveOff, NotLive } from "../live";
import { PlannerBudgetError } from "../planner/budget";
import { PlannerError } from "../planner/types";
import { SettingsError } from "../settings";
import { StorageError } from "../store/types";

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code?: ApiErrorCode) {
    super(message);
  }
}

const CODE_BY_STATUS: Record<number, ApiErrorCode> = { 400: "bad_request", 401: "auth", 402: "budget", 403: "auth", 404: "not_found", 409: "conflict", 413: "too_large", 422: "invalid_file", 503: "generator_off" };

/** Status, code and message for any error thrown while handling a request. */
export function describeError(e: unknown): { status: number; body: ApiErrorBody } {
  if (e instanceof HttpError) return { status: e.status, body: { error: e.message, code: e.code ?? CODE_BY_STATUS[e.status] ?? "bad_request" } };
  if (e instanceof SettingsError) return { status: 400, body: { error: e.message, code: "bad_request" } };
  if (e instanceof BudgetError) return { status: 402, body: { error: e.message, code: "budget", needed: e.needed, left: Math.max(0, e.left) } };
  if (e instanceof PlannerBudgetError) return { status: 402, body: { error: e.message, code: "budget" } };
  if (e instanceof NotFound) return { status: 404, body: { error: e.message, code: "not_found" } };
  if (e instanceof Deleted) return { status: 410, body: { error: e.message, code: "deleted" } };
  if (e instanceof InvalidUpload) return { status: 422, body: { error: e.message, code: "invalid_file" } };
  if (e instanceof PlannerError) return { status: 502, body: { error: e.message, code: "planner" } };
  if (e instanceof KeyReused) return { status: 409, body: { error: e.message, code: "conflict" } };
  if (e instanceof Conflict) return { status: 409, body: { error: e.message, code: "conflict" } };
  if (e instanceof NotLive) return { status: 404, body: { error: e.message, code: "not_found" } };
  if (e instanceof LiveOff) return { status: 503, body: { error: e.message, code: "live_off" } };
  if (e instanceof StorageError) return { status: 503, body: { error: e.message, code: "storage" } };
  return { status: 500, body: { error: "The server hit an unexpected error. The details are in the server log.", code: "internal" } };
}

export function need<T>(v: T | undefined): T {
  if (v === undefined) throw new HttpError(404, "not found");
  return v;
}
