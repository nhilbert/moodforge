// A sheet over the screen (places, playlist, online play, …), as a browser dialog: the page behind it
// takes neither clicks nor the Tab key, the focus goes in and afterwards back to what opened it. Esc,
// Back, ✕ and a press beside it close it, and only that: Esc in a sheet never silences the table.
// So that the GM can still silence while the page is out of reach, the sheet brings Silence along, at
// the very place where it is in the app bar; the messages of the session are brought along too.

import type { ComponentChildren, CSSProperties } from "preact";
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useBack } from "./back";
import { LiveToast } from "./LiveToast";
import { Session } from "./session";
import { SilenceControl } from "./Silence";

export function Sheet({ label, title, class: cls = "", style, onClose, children }: {
  /** What the sheet is, for screen readers. */
  label: string;
  title: ComponentChildren;
  class?: string;
  style?: CSSProperties;
  onClose: () => void;
  children: ComponentChildren;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const x = useRef<HTMLButtonElement>(null);
  const beside = usePressBeside(ref, onClose);
  useModal(ref, true, () => ref.current?.querySelector<HTMLElement>("[data-first]") ?? x.current);
  useBack(true, onClose);
  return (
    <dialog ref={ref} class={`sheet ${cls}`} style={style} aria-label={label} {...beside}
      onCancel={(e) => { if (e.target !== ref.current) return; e.preventDefault(); onClose(); }}>
      <div class="sheet-box">
        <div class="sheet-h"><b>{title}</b><button ref={x} aria-label="Close" onClick={onClose}>✕</button></div>
        {children}
      </div>
      <OverDialog />
    </dialog>
  );
}

/** Opens the dialog above everything, moves the focus into it, and back to where it was at the end. */
export function useModal(ref: { current: HTMLDialogElement | null }, open: boolean, first: () => HTMLElement | null | undefined) {
  useLayoutEffect(() => {
    const d = ref.current;
    if (!open || !d) return;
    const from = document.activeElement as HTMLElement | null;
    d.showModal();
    first()?.focus();
    return () => {
      if (d.open) d.close();
      if (from?.isConnected && from !== document.body) from.focus({ preventScroll: true });
    };
  }, [open]);
}

/** A press beside the dialog's box. It has to begin and end there: marking text out of a field is none. */
export function usePressBeside(ref: { current: HTMLDialogElement | null }, close: () => void) {
  const down = useRef(false);
  return {
    onPointerDown: (e: PointerEvent) => { down.current = e.target === ref.current; },
    onClick: (e: MouseEvent) => { if (down.current && e.target === ref.current) close(); },
  };
}

/** What stays within reach and in sight while a dialog covers the page: Silence and what the session has to say. */
export function OverDialog() {
  const c = useContext(Session);
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  useLayoutEffect(() => {
    const look = () => {
      const r = [...document.querySelectorAll(".nav .silence-st, .nav .silence")].filter((e) => !e.closest("dialog")).map((e) => e.getBoundingClientRect()).find((b) => b.width);
      setAt(r ? { top: Math.max(4, r.top), right: document.documentElement.clientWidth - r.right } : { top: 12, right: 12 });
    };
    look();
    window.addEventListener("resize", look);
    return () => window.removeEventListener("resize", look);
  }, []);
  if (!c) return null;
  return (
    <>
      <div class="over-silence" style={at ? { top: `${at.top}px`, right: `${at.right}px` } : undefined}><SilenceControl c={c} onlyWhenStarted /></div>
      <LiveToast c={c} live />
    </>
  );
}
