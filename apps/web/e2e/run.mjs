// The browser tests that need no Docker, side by side. Each prints when it is done; the exit
// code is 1 if any failed. One alone: node apps/web/e2e/smoke.mjs
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const run = (name) => new Promise((done) => {
  const p = spawn(process.execPath, [fileURLToPath(new URL(`./${name}.mjs`, import.meta.url))]);
  let out = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
  p.on("close", (code) => { console.log(`\n== ${name}\n${out.trimEnd()}`); done(code === 0); });
});
// The two long ones each on their own, the short ones after each other: suites that measure sound need the processor.
const lanes = [["smoke"], ["live"], ["offline", "prepare", "served", "ui"]];
const ok = await Promise.all(lanes.map(async (names) => { let all = true; for (const n of names) all = (await run(n)) && all; return all; }));
process.exit(ok.every(Boolean) ? 0 : 1);
