// Help (the ? in the top bar, or the ? key): the pages in help/pages.tsx with their contents on the left.
// Opened from a tab it starts on that tab's page; "Back to …" returns there. A running session plays on.

import { useEffect, useRef } from "preact/hooks";
import { Compass } from "lucide-preact";
import { HELP_PAGES, helpPage } from "../help/pages";
import { startTour } from "./Tour";
import type { Screen } from "./Nav";
import type { NavSlot } from "../main";

const TAB_NAMES: Record<Screen, string> = { live: "Play", prep: "Adventure", setup: "Scenes", library: "Library", settings: "Settings", help: "Help" };

export function HelpScreen({ nav, page, setPage, from, onBack }: {
  nav: NavSlot;
  page: string;
  setPage: (id: string) => void;
  /** The tab Help was opened from. */
  from: Screen;
  onBack: () => void;
}) {
  const p = helpPage(page);
  const idx = HELP_PAGES.indexOf(p);
  const prev = HELP_PAGES[idx - 1], next = HELP_PAGES[idx + 1];
  const top = useRef<HTMLElement>(null);
  useEffect(() => { top.current?.scrollTo({ top: 0 }); window.scrollTo({ top: 0 }); }, [page]);
  // Links inside a page (<HelpLink>) open another page.
  useEffect(() => {
    const go = (e: Event) => setPage((e as CustomEvent<string>).detail);
    window.addEventListener("moodforge:help", go);
    return () => window.removeEventListener("moodforge:help", go);
  }, []);

  const groups = [...new Set(HELP_PAGES.map((x) => x.group))];
  return (
    <>
      {nav(undefined, "Help")}
      <div class="help-view">
        <aside class="help-toc" aria-label="Help pages">
          {from !== "help" && <button class="btn help-back" onClick={onBack}>← Back to {TAB_NAMES[from]}</button>}
          <button class="btn help-tour" onClick={startTour}><Compass size={16} strokeWidth={1.8} aria-hidden /> Take the tour</button>
          {groups.map((g) => (
            <nav key={g}>
              <h6>{g}</h6>
              {HELP_PAGES.filter((x) => x.group === g).map((x) => (
                <button key={x.id} class={x.id === p.id ? "on" : ""} aria-current={x.id === p.id ? "page" : undefined} onClick={() => setPage(x.id)}>{x.title}</button>
              ))}
            </nav>
          ))}
          <label class="help-pick">Page
            <select value={p.id} onChange={(e) => setPage((e.target as HTMLSelectElement).value)}>
              {groups.map((g) => (
                <optgroup key={g} label={g}>{HELP_PAGES.filter((x) => x.group === g).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</optgroup>
              ))}
            </select>
          </label>
        </aside>
        <article class="help-page" ref={top}>
          <h2>{p.title}</h2>
          {p.lead && <p class="help-lead">{p.lead}</p>}
          <p.Body />
          <div class="help-foot">
            {prev ? <button class="btn" onClick={() => setPage(prev.id)}>← {prev.title}</button> : <span />}
            {next ? <button class="btn" onClick={() => setPage(next.id)}>{next.title} →</button> : <span />}
          </div>
        </article>
      </div>
    </>
  );
}
