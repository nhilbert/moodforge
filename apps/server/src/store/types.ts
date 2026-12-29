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

export const contentTypeOf = (ext: string): string =>
  ({ mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4", aac: "audio/aac", webm: "audio/webm" })[ext] ??
  "application/octet-stream";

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
