// The app bar on every screen: what is loaded, the places to go (Play, Adventure, Scenes, Library,
// Settings), the server state and the screen's own actions (on the live screen: Silence). On a
// phone the tabs and the server state fold into a menu (☰); the actions stay visible.

import { useEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { CircleQuestionMark, Library as LibraryIcon, Map as MapIcon, Play, ScrollText, Settings } from "lucide-preact";
import { serverState, type Health } from "../store/server";
import type { SyncStatus } from "../store/sceneSync";
import { useBack } from "./back";

export type Screen = "live" | "prep" | "setup" | "library" | "settings" | "help";

// Icons only; the label shows on hover or focus (and beside the icon in the phone menu).
const TABS: [Screen, string, typeof Play][] = [["live", "Play", Play], ["prep", "Adventure", ScrollText], ["setup", "Scenes", MapIcon], ["library", "Library", LibraryIcon], ["settings", "Settings", Settings]];

export function Nav({ screen, title, sub, srv, sync, onNav, children }: {
  /** Scenes kept in step across devices: shown while it works, waits for the server or failed. */
  sync?: SyncStatus;
  screen: Screen;
  /** What the live screen holds (adventure or setup name). */
  title: string;
  /** Second line: the session time while playing, otherwise how many scenes are loaded. */
  sub: ComponentChildren;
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

  useBack(menu, () => setMenu(false));

  const state = srv === undefined ? ["s-warn", "Checking server…"] : srv === null ? serverState() === "auth" ? ["s-bad", "Server refuses the token"] : serverState() === "signin" ? ["s-bad", "Sign-in expired: reload the page"] : ["s-bad", "Server offline"] : ["s-ok", "Server connected"];
  const go = (s: Screen) => { setMenu(false); onNav(s); };
  const tabs = (
    <div class="tabs">
      {TABS.map(([s, label, Ico]) => (
        <button key={s} data-tour={`tab-${s}`} aria-current={screen === s ? "page" : undefined} aria-label={label} class={`ic ${screen === s ? "on" : ""}`} onClick={() => go(s)}>
          <Ico size={19} strokeWidth={1.6} aria-hidden /><span class="tip" aria-hidden="true">{label}</span>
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
        {sync && sync.state !== "off" && sync.state !== "idle" && (
          <span class={`syncst ${sync.state}`} role="status" title={sync.text}>
            {sync.state === "syncing" || sync.state === "fetching" ? <span class="spin" aria-hidden="true" /> : <span aria-hidden="true">⚠</span>}
            <span class="lbl">{sync.state === "syncing" ? "" : sync.text}</span>
          </span>
        )}
        {children}
        {/* Help: opens on the page about the screen it was pressed on (ui/HelpScreen.tsx). Stays in the bar on a phone. */}
        <button class={`ic help ${screen === "help" ? "on" : ""}`} data-tour="help" aria-label="Help" aria-current={screen === "help" ? "page" : undefined} onClick={() => go("help")}>
          <CircleQuestionMark size={19} strokeWidth={1.6} aria-hidden /><span class="tip" aria-hidden="true">Help · ?</span>
        </button>
        <button class={`ic srv ${state[0]}`} aria-label={`${state[1]}: server settings`} onClick={() => go("settings")}><span class="dot" /><span class="tip" aria-hidden="true">{state[1]}</span></button>
      </div>
      {menu && (
        <div class="nav-menu" data-overlay>
          {tabs}
          <button class={`pill btn ${state[0]}`} onClick={() => go("settings")}><span class="dot" />{state[1]}</button>
        </div>
      )}
    </nav>
  );
}
