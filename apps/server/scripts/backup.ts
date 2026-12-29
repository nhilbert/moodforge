// Backs up the library index now; may run beside the server.
//   npm run backup -w @moodforge/server
//   npm run backup -w @moodforge/server -- --take-over    this server is the right one: it writes the
//                                                         shared backup from now on, whoever wrote it last
import { existsSync } from "node:fs";
import { createStore, dbPath } from "../src/app";
import { Backup } from "../src/backup";
import { loadEnvFile, readConfig } from "../src/config";
import { Db } from "../src/db";

loadEnvFile();
const cfg = readConfig();
if (!existsSync(dbPath(cfg))) {
  console.error(`There is no library index at ${dbPath(cfg)}.`);
  process.exit(1);
}
const db = new Db(dbPath(cfg));
const backup = new Backup(db, createStore(cfg), cfg.dataDir, { log: (m) => console.log(m) });
const ok = await backup.run({ takeOver: process.argv.includes("--take-over") });
const s = backup.status();
if (s.off) console.log("This index was restored to try it out: it is not backed up.");
db.close();
process.exit(ok && !s.last_error ? 0 : 1);
