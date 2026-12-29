// Reading requests and writing answers.

import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "./errors";

/** `T`: the answer's type in packages/domain/src/api.ts, which the browser app reads it as. */
export function json<T>(res: ServerResponse, status: number, body: T) {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
  res.end(s);
}

/**
 * Reads the request's body, at most `limit` bytes. One that is too large is refused at once, from the
 * length it announces, or when it passes the limit. The connection stays open and the rest is read and
 * dropped (Node does that for a request nobody listens to any more): cut off in the middle of sending,
 * a browser never sees the answer and takes the server to be away.
 */
export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const tooLarge = () => new HttpError(413, `The file is too large (limit ${Math.round(limit / 1024 / 1024)} MB).`);
  if (Number(req.headers["content-length"]) > limit) return Promise.reject(tooLarge());
  return new Promise((res, rej) => {
    let chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > limit) { chunks = []; return rej(tooLarge()); }
      chunks.push(c);
    });
    req.on("end", () => res(Buffer.concat(chunks)));
    req.on("error", rej);
  });
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const b = await readBody(req, 1024 * 1024);
  try {
    return JSON.parse(b.toString("utf8") || "null");
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}
