// Step 2, right: the text of the guide for the chosen place or part, with the passages the lines of
// the plan come from marked.

import { useEffect, useRef } from "preact/hooks";
import { activeItems, locateQuote, paragraphs, type PlanItem, type PlanPlace, type PlanSection } from "@moodforge/domain";
import type { AdventureView } from "../../store/server";
import { LAYER_COLOR } from "../labels";

export function SourceColumn({ adv, place, section, sel, onMark }: { adv: AdventureView; place: PlanPlace | null; section: PlanSection | null; sel: string | null; onMark: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const pages = adv.source.pages;
  const from = section ? section.page_from : place?.page_from ?? 0;
  const to = section ? section.page_to : place?.page_to ?? 0;
  const items = section || !place ? [] : activeItems(place).filter((i) => i.source?.verified && i.source.quote);

  useEffect(() => {
    const el = ref.current?.querySelector("mark.act");
    if (el && ref.current) {
      const c = ref.current.getBoundingClientRect(), r = el.getBoundingClientRect();
      if (r.top < c.top + 40 || r.bottom > c.bottom - 20) ref.current.scrollTop += r.top - c.top - 90;
    }
  }, [sel]);
  useEffect(() => { if (ref.current) ref.current.scrollTop = 0; }, [place?.id, section?.id]);

  if (!from) return <div class="col src"><div class="hd5"><span>From your guide</span></div><p class="muted">{place
    ? place.summary || "The planner gave no page for this place."
    : section ? "The planner gave no page for this part." : "The fallback music belongs to no single passage: it plays wherever a place has no fight or success music of its own."}</p></div>;

  const blocks: { page: number; para: string; marks: { a: number; b: number; item: PlanItem }[] }[] = [];
  for (let pg = from; pg <= to && pg <= pages.length; pg++) {
    for (const para of paragraphs(pages[pg - 1])) {
      const marks: { a: number; b: number; item: PlanItem }[] = [];
      for (const it of items) {
        if (Math.abs(it.source!.page - pg) > 0 && it.source!.page) continue;
        const hit = locateQuote(para, it.source!.quote);
        if (hit && !marks.some((m) => hit[0] < m.b && hit[1] > m.a)) marks.push({ a: hit[0], b: hit[1], item: it });
      }
      blocks.push({ page: pg, para, marks: marks.sort((x, y) => x.a - y.a) });
    }
  }
  const linked = new Set(blocks.flatMap((b) => b.marks.map((m) => m.item.id))).size;

  return (
    <div class="col src" ref={ref}>
      <div class="hd5"><span>{section ? section.title : "From your guide"} · p. {from}{to > from ? `–${to}` : ""}</span>{!section && <span>{linked} lines linked</span>}</div>
      {blocks.map((b, k) => {
        const parts: preact.ComponentChildren[] = [];
        let pos = 0;
        for (const m of b.marks) {
          if (m.a > pos) parts.push(b.para.slice(pos, m.a));
          parts.push(<mark key={m.item.id} style={{ "--mk": LAYER_COLOR[m.item.layer] }} class={sel === m.item.id ? "act" : ""} title={m.item.label} role="button" tabIndex={0} aria-pressed={sel === m.item.id} onClick={() => onMark(m.item.id)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onMark(m.item.id); } }}>{b.para.slice(m.a, m.b)}</mark>);
          pos = m.b;
        }
        parts.push(b.para.slice(pos));
        const firstOnPage = k === 0 || blocks[k - 1].page !== b.page;
        return <>{firstOnPage && from !== to && <div class="pgno">p. {b.page}</div>}<p key={k}>{parts}</p></>;
      })}
      <div class="lang">Text stays in {adv.plan?.language || "its language"}. Descriptions for generation are written in English.</div>
    </div>
  );
}
