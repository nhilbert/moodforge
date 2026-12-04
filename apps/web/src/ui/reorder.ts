// Drag to reorder, for the playlists (live screen and Scenes). Pointer events, so it works with a
// mouse, a finger and a pen alike (HTML drag and drop does not work on touch screens). The handle
// starts the drag; the rows are the elements marked data-row inside the element marked data-rows.
// While dragging, the list shows the new order (`shown`), and on release `onMove(from, to)` saves it.
// With the handle focused, the arrow keys move the row by one. The rows may stand below each other
// or side by side with line breaks (the scene list on a narrow screen). A drag near the edge of a
// list that scrolls moves the list along.

import { useRef, useState } from "preact/hooks";
import { moveItem } from "@moodforge/domain";

export function useReorder<T>(items: T[], onMove: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const live = useRef<{ from: number; to: number; el: HTMLElement; x: number; y: number } | null>(null);

  const target = (el: HTMLElement, x: number, y: number) => {
    const box = el.closest<HTMLElement>("[data-rows]");
    const rows = [...(box?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const me = el.closest<HTMLElement>("[data-row]");
    const cs = box ? getComputedStyle(box) : null;
    const across = !!cs && cs.display.includes("flex") && cs.flexDirection.startsWith("row");
    // The place among the other rows: how many of them come before the pointer. Below each other,
    // those with their middle above it; side by side, those on a line above it and, on its own
    // line, those with their middle to its left.
    return rows.filter((r) => r !== me).filter((r) => {
      const b = r.getBoundingClientRect();
      if (!across) return b.top + b.height / 2 < y;
      return y > b.bottom || (y >= b.top && b.left + b.width / 2 < x);
    }).length;
  };
  const retarget = () => {
    const d = live.current;
    if (!d) return;
    const to = target(d.el, d.x, d.y);
    if (to !== d.to) { d.to = to; setDrag({ from: d.from, to }); }
  };
  /** The nearest thing around the rows that scrolls. */
  const scroller = (el: HTMLElement) => {
    for (let n = el.closest<HTMLElement>("[data-rows]"); n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if ((/auto|scroll/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) || (/auto|scroll/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1)) return n;
    }
    return null;
  };
  const EDGE = 36, STEP = 9;
  const follow = () => {
    const d = live.current;
    if (!d) return;
    const sc = scroller(d.el);
    if (sc) {
      const b = sc.getBoundingClientRect();
      const dx = d.x < b.left + EDGE ? -STEP : d.x > b.right - EDGE ? STEP : 0;
      const dy = d.y < b.top + EDGE ? -STEP : d.y > b.bottom - EDGE ? STEP : 0;
      if (dx || dy) { sc.scrollBy(dx, dy); retarget(); }
    }
    requestAnimationFrame(follow);
  };

  const handle = (i: number, name: string) => ({
    "aria-label": `Move ${name}: drag, or use the arrow keys`,
    title: "Drag to change the order",
    style: { touchAction: "none" },
    onClick: (e: MouseEvent) => e.stopPropagation(),
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget as HTMLElement;
      el.setPointerCapture(e.pointerId);
      live.current = { from: i, to: i, el, x: e.clientX, y: e.clientY };
      setDrag({ from: i, to: i });
      requestAnimationFrame(follow);
    },
    onPointerMove: (e: PointerEvent) => {
      const d = live.current;
      if (!d) return;
      d.x = e.clientX; d.y = e.clientY;
      retarget();
    },
    onPointerUp: () => {
      const d = live.current;
      live.current = null;
      setDrag(null);
      if (d && d.to !== d.from) onMove(d.from, d.to);
    },
    onPointerCancel: () => { live.current = null; setDrag(null); },
    onKeyDown: (e: KeyboardEvent) => {
      const to = e.key === "ArrowUp" || e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowDown" || e.key === "ArrowRight" ? i + 1 : -1;
      if (to < 0 || to >= items.length) return;
      e.preventDefault();
      e.stopPropagation();
      onMove(i, to);
    },
  });

  return {
    /** The items in the order to show: while dragging, with the dragged one at its new place. */
    shown: drag ? moveItem(items, drag.from, drag.to) : items,
    /** Index in `shown` of the row being dragged, or -1. */
    dragging: drag ? drag.to : -1,
    handle,
  };
}

export const GRIP = "⠿";
