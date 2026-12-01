// Object storage port (docs/architecture.md, "Object storage"). Keys look like
// audio/<sha256>.<ext>. Adapters: local filesystem (laptop) and S3-compatible (AWS, MinIO, Hetzner).

export interface ObjectStore {
  readonly name: string;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | undefined>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
  /** Time-limited URL the browser downloads from. */
  presignGet(key: string, expiresInS: number): Promise<string>;
}

export const contentTypeOf = (ext: string): string =>
  ({ mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4", aac: "audio/aac", webm: "audio/webm" })[ext] ??
  "application/octet-stream";
