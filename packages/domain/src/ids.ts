// Minimal ULID-like id: 10 chars time (base32) + 16 chars random. Sortable by creation time.
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function newId(now = Date.now(), rng: () => number = Math.random): string {
  let t = "";
  let n = now;
  for (let i = 0; i < 10; i++) {
    t = B32[n % 32] + t;
    n = Math.floor(n / 32);
  }
  let r = "";
  for (let i = 0; i < 16; i++) r += B32[Math.floor(rng() * 32)];
  return t + r;
}
