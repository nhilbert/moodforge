// S3-compatible store (AWS S3 eu-central-1 planned; MinIO or Hetzner via S3_ENDPOINT).
// Credentials come from the standard AWS environment variables or an instance profile.
// Tested against an S3-compatible server (s3rver); keys need no delete permission.

import {
  S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { storageError, type ObjectStore } from "./types";

export class S3Store implements ObjectStore {
  readonly name = "s3";
  private readonly s3: S3Client;
  /**
   * `idleMs`: a call on which nothing moves for this long has failed (the SDK's own default is to
   * wait for ever). Silence is timed, not the whole call: a large file on a slow line may take minutes.
   */
  constructor(private readonly bucket: string, region: string, endpoint?: string, private readonly prefix = "", idleMs = 15_000) {
    this.s3 = new S3Client({
      region, endpoint, forcePathStyle: !!endpoint,
      requestHandler: { connectionTimeout: Math.min(5000, idleMs), socketTimeout: idleMs },
    });
  }

  /** Every S3 call: failures become StorageError with a message the GM can act on. */
  private async send<T, F = never>(call: () => Promise<T>, ok?: (e: { name?: string }) => F | undefined): Promise<T | F> {
    try {
      return await call();
    } catch (e) {
      const v = ok?.(e as { name?: string });
      if (v !== undefined) return v;
      throw storageError("s3", e);
    }
  }

  private k(key: string) {
    return this.prefix + key;
  }

  async put(key: string, body: Buffer, contentType: string) {
    await this.send(() => this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: this.k(key), Body: body, ContentType: contentType })));
  }

  async get(key: string) {
    const r = await this.send(
      () => this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.k(key) })),
      (e) => (e.name === "NoSuchKey" ? null : undefined),
    );
    if (!r?.Body) return undefined;
    try {
      return Buffer.from(await r.Body.transformToByteArray());
    } catch (e) {
      throw storageError("s3", e);
    }
  }

  async exists(key: string) {
    const r = await this.send<unknown, boolean>(
      () => this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: this.k(key) })),
      (e) => (e.name === "NotFound" ? false : undefined),
    );
    return r !== false;
  }

  async delete(key: string) {
    await this.send(() => this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.k(key) })));
  }

  async list(prefix: string) {
    const out: string[] = [];
    let token: string | undefined;
    do {
      const r = await this.send(() => this.s3.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: this.k(prefix), ContinuationToken: token })));
      for (const o of r.Contents ?? []) if (o.Key) out.push(o.Key.slice(this.prefix.length));
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out;
  }
}
