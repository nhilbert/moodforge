// Drag to reorder, for the playlists (live screen and Scenes). Pointer events, so it works with a
// mouse, a finger and a pen alike (HTML drag and drop does not work on touch screens). The handle
// starts the drag; the rows are the elements marked data-row inside the element marked data-rows.
// While dragging, the list shows the new order (`shown`), and on release `onMove(from, to)` saves it.
// With the handle focused, ↑ and ↓ move the row by one.

import { useRef, useState } from "preact/hooks";
import { moveItem } from "@moodforge/domain";

export function useReorder<T>(items: T[], onMove: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const live = useRef<{ from: number; to: number; el: HTMLElement } | null>(null);

  const target = (el: HTMLElement, y: number) => {
    const rows = [...(el.closest("[data-rows]")?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
    const me = el.closest<HTMLElement>("[data-row]");
    // The place among the other rows: how many of them have their middle above the pointer.
    return rows.filter((r) => r !== me).filter((r) => { const b = r.getBoundingClientRect(); return b.top + b.height / 2 < y; }).length;
  };

  const handle = (i: number, name: string) => ({
    "aria-label": `Move ${name}: drag, or ↑ ↓`,
    title: "Drag to change the order",
    style: { touchAction: "none" },
    onClick: (e: MouseEvent) => e.stopPropagation(),
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget as HTMLElement;
      el.setPointerCapture(e.pointerId);
      live.current = { from: i, to: i, el };
      setDrag({ from: i, to: i });
    },
    onPointerMove: (e: PointerEvent) => {
      const d = live.current;
      if (!d) return;
      const to = target(d.el, e.clientY);
      if (to !== d.to) { d.to = to; setDrag({ from: d.from, to }); }
    },
    onPointerUp: () => {
      const d = live.current;
      live.current = null;
      setDrag(null);
      if (d && d.to !== d.from) onMove(d.from, d.to);
    },
    onPointerCancel: () => { live.current = null; setDrag(null); },
    onKeyDown: (e: KeyboardEvent) => {
      const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : -1;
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
