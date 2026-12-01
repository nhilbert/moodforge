// Checks the S3 settings in .env: writes, reads, lists and checks a small test object.
// It cannot delete it (the recommended key has no delete right); it stays under check/.
//   npm run s3-check -w @moodforge/server

import { createStore } from "../src/app";
import { loadEnvFile, readConfig } from "../src/config";

loadEnvFile();
const cfg = readConfig();
if (cfg.storage.kind !== "s3") {
  console.error("STORAGE is not s3 in .env");
  process.exit(1);
}
const s3 = createStore(cfg);
const key = "check/moodforge-s3-check.txt";
const body = Buffer.from(`moodforge s3 check ${new Date().toISOString()}\n`);
const step = async (name: string, f: () => Promise<unknown>) => {
  try {
    const v = await f();
    console.log(`ok    ${name}${v === undefined ? "" : `: ${v}`}`);
  } catch (e) {
    console.log(`FAIL  ${name}: ${(e as Error).name} ${(e as Error).message}`);
    process.exit(1);
  }
};
console.log(`bucket ${cfg.storage.bucket} in ${cfg.storage.region}`);
await step("write", () => s3.put(key, body, "text/plain"));
await step("read", async () => ((await s3.get(key))?.equals(body) ? "matches" : Promise.reject(new Error("content differs"))));
await step("exists", async () => String(await s3.exists(key)));
await step("missing key reported as missing", async () => ((await s3.exists("check/does-not-exist")) ? Promise.reject(new Error("said it exists")) : "yes"));
await step("list", async () => `${(await s3.list("audio/")).length} audio files`);
console.log("S3 settings work.");
