// Time-limited download links served by this server under /files/<key>?exp=..&sig=.. (HMAC).
// Used for every storage backend: the browser always downloads from its own origin, so an
// S3 bucket needs no CORS rules and stays private.

import { createHmac, timingSafeEqual } from "node:crypto";

export class UrlSigner {
  constructor(private readonly secret: string) {}

  private sign(key: string, exp: number): string {
    return createHmac("sha256", this.secret).update(`${key}\n${exp}`).digest("base64url");
  }

  url(key: string, expiresInS: number): string {
    const exp = Math.floor(Date.now() / 1000) + expiresInS;
    return `/files/${key}?exp=${exp}&sig=${this.sign(key, exp)}`;
  }

  verify(key: string, exp: string | null, sig: string | null): boolean {
    const e = Number(exp);
    if (!sig || !Number.isFinite(e) || e < Date.now() / 1000) return false;
    const want = Buffer.from(this.sign(key, e));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  }
}
