// Runs the server with a fake generator (sine tones, no ElevenLabs calls, no credits), for
// trying the prep view end to end. The planner is configured as usual (.env), or set
// PLANNER=recorded PLANNER_RECORDING=path/to/raw-plan.json to replay a plan for free.
// Uses its own data directory (./data-dry-run) so test tones never enter the real library.
import { loadEnvFile, readConfig } from "../src/config";
import { createApp } from "../src/app";
import { FakeGenerator } from "../test/helpers";

loadEnvFile();
const cfg = readConfig({ ...process.env, DATA_DIR: process.env.DRY_RUN_DATA_DIR || "./data-dry-run", STORAGE: "local", LOCAL_STORAGE_DIR: "" });
const app = await createApp(cfg, { generator: new FakeGenerator(Number(process.env.DRY_RUN_DELAY_MS || 800)) });
app.server.listen(cfg.port, cfg.host, () => {
  console.log(`moodforge DRY RUN on http://${cfg.host}:${cfg.port} (fake generator, data in ${cfg.dataDir})`);
  console.log(`  planner: ${cfg.planner.kind}${cfg.planner.kind === "anthropic" ? ` ${cfg.planner.model}` : ""}`);
});
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void app.close().then(() => process.exit(0)));
