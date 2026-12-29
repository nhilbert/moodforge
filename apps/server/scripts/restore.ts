// Puts a backup of the library index from storage in place of the one on this machine. Stop the
// server first. The index that is there is moved aside, not deleted.
//   npm run restore -w @moodforge/server -- --list                  which backups there are
//   npm run restore -w @moodforge/server                            the latest
//   npm run restore -w @moodforge/server -- --day=2026-12-24        the copy of a day
//   npm run restore -w @moodforge/server -- --drill [--day=...]     into the folder drill/ in DATA_DIR, to practise: touches nothing else
// What a restore means for other servers on the same storage: docs/s3-setup.md, "Restoring the index".

import { mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { createStore, dbPath, lockDataDir } from "../src/app";
import { dailyBackups, LATEST, restoreIndex } from "../src/backup";
import { loadEnvFile, readConfig } from "../src/config";

const fail = (m: string): never => { console.error(m); process.exit(1); };
loadEnvFile();
const { day, list, drill, key: givenKey } = (() => {
  try {
    return parseArgs({ options: { day: { type: "string" }, list: { type: "boolean" }, drill: { type: "boolean" }, key: { type: "string" } } }).values;
  } catch (e) { return fail((e as Error).message); }
})();
if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) fail("--day must look like 2026-12-24");

try {
  const cfg = readConfig();
  const store = createStore(cfg);
  const days = list || day ? await dailyBackups(store) : [];
  if (list) {
    console.log(`${await store.exists(LATEST) ? "  latest      " : "  no latest: "}${LATEST}`);
    for (const d of days) console.log(`  ${d.day}  ${d.key}`);
    process.exit(0);
  }
  const key = givenKey ?? (day ? days.find((d) => d.day === day)?.key ?? fail(`No backup of ${day}. See --list.`) : LATEST);
  const target = drill ? { ...cfg, dataDir: resolve(join(cfg.dataDir, "drill")) } : cfg;
  mkdirSync(target.dataDir, { recursive: true });
  const lock = lockDataDir(target.dataDir); // a running server would go on writing the old file
  const r = await restoreIndex(dbPath(target), store, key, { tryOut: drill });
  lock.close();
  console.log(`restored ${key} (${Math.round(r.bytes / 1024)} KB): ${r.assets} files, ${r.adventures} adventures`);
  console.log(`  index: ${dbPath(target)}`);
  if (r.moved) console.log(`  the index from before: ${r.moved}`);
  if (drill) {
    const files = cfg.storage.kind === "local" ? `LOCAL_STORAGE_DIR=${resolve(cfg.storage.dir)} ` : "";
    console.log(`Look at it with: DATA_DIR=${target.dataDir} ${files}PORT=8899 npm run server\nIt is never backed up. Do not generate in it; delete the folder ${target.dataDir} when done.`);
  } else {
    console.log("Start the server. Takes that waited in the queue are not made by themselves; ask again for those that are missing.");
    console.log("From now on this server writes the shared backup. If the server it came from still runs, stop it.");
  }
} catch (e) {
  fail((e as Error).message);
}
