// Reading requests and writing answers.

import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "./errors";

/** `T`: the answer's type in packages/domain/src/api.ts, which the browser app reads it as. */
export function json<T>(res: ServerResponse, status: number, body: T) {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(s), "cache-control": "no-store" });
  res.end(s);
}

export function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (c: Buffer) => {
      n += c.length;
      if (n > limit) {
        rej(new HttpError(413, `The file is too large (limit ${Math.round(limit / 1024 / 1024)} MB).`));
        req.destroy();
        return;
      }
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
