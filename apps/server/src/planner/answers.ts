// The model's answers as they came, in the data directory. An answer is paid for: when it cannot be
// used (cut off, not valid) or something goes wrong after it, it can still be looked at, or replayed
// without cost with PLANNER=recorded. Private like the adventure itself: it quotes the text.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { quoteFinder } from "@moodforge/domain";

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

/** Deletes the answers about an adventure that is deleted: those that quote its text. */
export function forgetAnswers(dir: string, pages: string[]) {
  if (!existsSync(dir)) return;
  const find = quoteFinder(pages);
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".txt"))) {
    const quotes = [...readFileSync(join(dir, f), "utf8").matchAll(/"quote"\s*:\s*("(?:[^"\\]|\\.)*")/g)].map((m) => { try { return JSON.parse(m[1]) as string; } catch { return ""; } });
    if (quotes.some((q) => q.length >= 12 && find(q, 1))) rmSync(join(dir, f), { force: true });
  }
}
