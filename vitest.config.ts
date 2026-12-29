import { defineConfig } from "vitest/config";

// A test waits for real queues and timers; on a busy machine that takes longer than the 5 s vitest gives.
export default defineConfig({ test: { testTimeout: 20_000, exclude: ["**/node_modules/**", "**/dist/**"] } });
