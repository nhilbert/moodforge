// The model's answers as they came, in the data directory. An answer is paid for: when it cannot be
// used (cut off, not valid) or something goes wrong after it, it can still be looked at, or replayed
// without cost with PLANNER=recorded. Private like the adventure itself: it quotes the text.

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const KEEP = 20;

/** Returns a function that saves an answer and gives the place to name in a message, or undefined when that failed. */
export function answerFiles(dir: string, log: (m: string) => void = () => {}): (text: string) => string | undefined {
  return (text) => {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${Math.random().toString(36).slice(2, 6)}.txt`;
      writeFileSync(join(dir, name), text, { mode: 0o600 });
      const old = readdirSync(dir).filter((f) => f.endsWith(".txt")).sort().slice(0, -KEEP);
      for (const f of old) rmSync(join(dir, f), { force: true });
      return `${basename(dir)}/${name}`;
    } catch (e) {
      // The plan itself is worth more than its copy: go on without it.
      log(`the planner's answer could not be saved in ${dir}: ${(e as Error).message}`);
      return undefined;
    }
  };
}
