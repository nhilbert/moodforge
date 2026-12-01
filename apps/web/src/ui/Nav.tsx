// The app bar on every screen: what is loaded, the four places to go (Play, Adventure, Scenes,
// Settings), the server state and the screen's own actions (on the live screen: Silence). On a
// phone the tabs and the server state fold into a menu (☰); the actions stay visible.

import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { Health } from "../store/server";

export type Screen = "live" | "prep" | "setup" | "settings";

const TABS: [Screen, string][] = [["live", "Play"], ["prep", "Adventure"], ["setup", "Scenes"], ["settings", "Settings"]];

export function Nav({ screen, title, sub, srv, onNav, children }: {
  screen: Screen;
  /** What the live screen holds (adventure or setup name). */
  title: string;
  /** Second line: the session time while playing, otherwise how many scenes are loaded. */
  sub: string;
  /** undefined while checking; null when the server cannot be reached. */
  srv: Health | null | undefined;
  onNav: (s: Screen) => void;
  /** Screen-specific actions, always visible at the right. */
  children?: ComponentChildren;
}) {
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setMenu(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    setTimeout(() => document.addEventListener("click", h));
    document.addEventListener("keydown", k);
    return () => { document.removeEventListener("click", h); document.removeEventListener("keydown", k); };
  }, [menu]);

  const state = srv === undefined ? ["s-warn", "Checking server…"] : srv === null ? ["s-bad", "Server offline"] : ["s-ok", "Server connected"];
  const go = (s: Screen) => { setMenu(false); onNav(s); };
  const tabs = (
    <div class="tabs" role="tablist">
      {TABS.map(([s, label]) => (
        <button key={s} role="tab" aria-selected={screen === s} class={`${screen === s ? "on" : ""} ${s === "live" ? "play" : ""}`} onClick={() => go(s)}>
          {s === "live" ? "▸ " : ""}{label}
        </button>
      ))}
    </div>
  );
  return (
    <nav class="nav" ref={ref}>
      <button class="menu-btn" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>☰</button>
      <div class="ttl"><b>{title}</b>{sub}</div>
      <div class="nav-tabs">{tabs}</div>
      <div class="topright">
        {children}
        <button class={`pill btn srv ${state[0]}`} title={`${state[1]}: server settings`} onClick={() => go("settings")}><span class="dot" /><span class="lbl">{state[1]}</span></button>
      </div>
      {menu && (
        <div class="nav-menu" role="menu">
          {tabs}
          <button class={`pill btn ${state[0]}`} onClick={() => go("settings")}><span class="dot" />{state[1]}</button>
        </div>
      )}
    </nav>
  );
}
