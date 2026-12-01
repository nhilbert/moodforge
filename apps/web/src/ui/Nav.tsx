// Top bar of every preparation screen: where you are, the server state and the way to play.
// The live screen keeps its own bar (scenes, silence) and links back here.

import type { ComponentChildren } from "preact";
import type { Health } from "../store/server";

export type Screen = "prep" | "setup" | "settings";

const TABS: [Screen, string][] = [["prep", "Adventure"], ["setup", "Scenes"], ["settings", "Settings"]];

export function Nav({ screen, title, srv, onNav, onLive, children }: {
  screen: Screen;
  /** What the live screen holds now. */
  title: string;
  /** undefined while checking; null when the server cannot be reached. */
  srv: Health | null | undefined;
  onNav: (s: Screen) => void;
  onLive: () => void;
  /** Screen-specific actions, shown before the server state. */
  children?: ComponentChildren;
}) {
  const state = srv === undefined ? ["s-warn", "Checking server…"] : srv === null ? ["s-bad", "Server offline"] : ["s-ok", "Server connected"];
  return (
    <nav class="nav">
      <div class="ttl"><b>moodforge</b>{title}</div>
      <div class="tabs" role="tablist">
        {TABS.map(([s, label]) => (
          <button key={s} role="tab" aria-selected={screen === s} class={screen === s ? "on" : ""} onClick={() => onNav(s)}>{label}</button>
        ))}
      </div>
      <div class="topright">
        {children}
        <button class={`pill btn ${state[0]}`} title="Server settings" onClick={() => onNav("settings")}><span class="dot" />{state[1]}</button>
        <button class="pill btn play" onClick={onLive}>Play ▸</button>
      </div>
    </nav>
  );
}
