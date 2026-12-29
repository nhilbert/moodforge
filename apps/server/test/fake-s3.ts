// A minimal S3 server in this process (one bucket, path style, in memory), so the S3 backend is tested on
// every run without an installed or downloaded server. It knows only what store/s3.ts asks for.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";

export interface FakeS3 {
  endpoint: string;
  objects: Map<string, Buffer>;
  /** Answers 403 to the requests it says yes to. */
  refuse?: (method: string, key: string) => boolean;
  close(): Promise<void>;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** The SDK may send a body in signed chunks ("<hex size>;chunk-signature=...\r\n<data>\r\n"). */
function dechunk(b: Buffer): Buffer {
  const out: Buffer[] = [];
  for (let at = 0; at < b.length; ) {
    const nl = b.indexOf("\r\n", at);
    const size = parseInt(b.subarray(at, nl).toString(), 16);
    if (!size) break;
    out.push(b.subarray(nl + 2, nl + 2 + size));
    at = nl + 2 + size + 2;
  }
  return Buffer.concat(out);
}

export async function fakeS3(bucket: string): Promise<FakeS3> {
  const objects = new Map<string, Buffer>();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://s3");
      const key = decodeURIComponent(url.pathname).slice(bucket.length + 2);
      const missing = (code: string) => {
        res.writeHead(404, { "content-type": "application/xml" });
        res.end(req.method === "HEAD" ? undefined : `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
      };
      if (!decodeURIComponent(url.pathname).startsWith(`/${bucket}`)) return missing("NoSuchBucket");
      if (fake.refuse?.(req.method ?? "", key)) {
        res.writeHead(403, { "content-type": "application/xml" });
        return res.end(`<?xml version="1.0"?><Error><Code>AccessDenied</Code><Message>AccessDenied</Message></Error>`);
      }
      if (!key) {
        const prefix = url.searchParams.get("prefix") ?? "";
        const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${xml(k)}</Key></Contents>`).join("")}</ListBucketResult>`);
        return;
      }
      if (req.method === "PUT") {
        const raw = Buffer.concat(chunks);
        const body = String(req.headers["content-encoding"] ?? "").includes("aws-chunked") ? dechunk(raw) : raw;
        objects.set(key, body);
        res.writeHead(200, { etag: `"${createHash("md5").update(body).digest("hex")}"` });
        return res.end();
      }
      if (req.method === "DELETE") { objects.delete(key); res.writeHead(204); return res.end(); }
      const o = objects.get(key);
      if (!o) return missing("NoSuchKey");
      res.writeHead(200, { "content-length": o.length });
      res.end(req.method === "HEAD" ? undefined : o);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const fake: FakeS3 = {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    objects,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
  return fake;
}
