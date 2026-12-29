// Copy the local library files to S3 and back up the index there.
// Set STORAGE=s3 and the S3/AWS values in .env first, then:
//   npm run migrate-to-s3 -w @moodforge/server
// Safe to run more than once; local files are kept.

import { join } from "node:path";
import { createStore, dbPath } from "../src/app";
import { Backup } from "../src/backup";
import { loadEnvFile, readConfig } from "../src/config";
import { Db } from "../src/db";
import { copyObjects } from "../src/migrate";
import { LocalStore } from "../src/store/local";

loadEnvFile();
const cfg = readConfig();
if (cfg.storage.kind !== "s3") {
  console.error("Set STORAGE=s3 (and S3_BUCKET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY) in .env first.");
  process.exit(1);
}
const localDir = process.env.LOCAL_STORAGE_DIR || join(cfg.dataDir, "objects");
const db = new Db(dbPath(cfg));
const s3 = createStore(cfg);
console.log(`copying ${localDir} -> s3://${cfg.storage.bucket}/${cfg.storage.prefix}`);
const r = await copyObjects(db, new LocalStore(localDir), s3, (m) => console.log(`  ${m}`));
const saved = await new Backup(db, s3, cfg.dataDir, { log: (m) => console.log(`  ${m}`) }).run();
db.close();
console.log(`done: ${r.copied} copied, ${r.already} already there, ${r.failed.length} failed, ${r.missing.length} assets without a file`);
for (const m of r.missing) console.log(`  missing: ${m}`);
process.exit(r.failed.length || !saved ? 1 : 0);
