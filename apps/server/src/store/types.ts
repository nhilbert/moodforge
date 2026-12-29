// Object storage port (docs/architecture.md, "Object storage"). Keys look like
// audio/<sha256>.<ext>. Adapters: local filesystem (laptop) and S3-compatible (AWS, MinIO, Hetzner).

/** A small object written to find out whether storage works again. */
export const PROBE_KEY = "check/moodforge-write-probe.txt";

export interface ObjectStore {
  readonly name: string;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | undefined>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

const AUDIO: Record<string, string> = {
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4", aac: "audio/aac", webm: "audio/webm",
  aiff: "audio/aiff",
};
/** Other names of the same formats: file endings, and what browsers and systems call them in a content type. */
const SAME: Record<string, string> = {
  mpeg: "mp3", mpga: "mp3", "x-mpeg": "mp3", "x-mp3": "mp3", "x-wav": "wav", wave: "wav", "vnd.wave": "wav", "x-flac": "flac",
  mp4: "m4a", "x-m4a": "m4a", m4b: "m4a", "x-aac": "aac", aif: "aiff", "x-aiff": "aiff",
};

export const contentTypeOf = (ext: string): string => AUDIO[ext] ?? "application/octet-stream";

/** The library's name for an audio format, from a file ending or the second half of a content type; undefined when it is none. */
export function audioFormat(name: string): string | undefined {
  const n = name.toLowerCase().replace(/^\./, "").replace(/;.*$/, "").trim();
  const f = Object.hasOwn(SAME, n) ? SAME[n] : n;
  return Object.hasOwn(AUDIO, f) ? f : undefined;
}

/** Storage failed (S3 unreachable, access denied, disk full). Message says what to check. */
export class StorageError extends Error {}

export function storageError(store: "s3" | "local", e: unknown): StorageError {
  const err = e as { name?: string; code?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const what = err.name ?? err.code ?? "error";
  if (store === "local") {
    if (err.code === "ENOSPC") return new StorageError("The server's disk is full: no new sounds can be stored.");
    if (err.code === "EACCES" || err.code === "EPERM") return new StorageError("The server may not write to its storage folder (LOCAL_STORAGE_DIR).");
    return new StorageError(`The server's file storage failed (${what}).`);
  }
  const status = err.$metadata?.httpStatusCode;
  if (what === "AccessDenied" || what === "InvalidAccessKeyId" || what === "SignatureDoesNotMatch" || status === 403)
    return new StorageError("Amazon S3 refused access. Check the AWS keys and the bucket policy on the server.");
  if (what === "NoSuchBucket") return new StorageError("The S3 bucket does not exist. Check S3_BUCKET and S3_REGION on the server.");
  if (status === undefined) return new StorageError(`Amazon S3 cannot be reached from the server (${what}). Check the network and S3_REGION.`);
  return new StorageError(`Amazon S3 answered with an error (${what}${status ? ` ${status}` : ""}).`);
}
