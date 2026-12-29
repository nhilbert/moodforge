// In-app confirmation dialog in place of window.confirm: same look as the app, names the action on
// its button, and works with the keyboard (Esc, Back or a click outside cancels). One host is mounted next
// to the app (main.tsx); anywhere else, `if (!(await ask({...}))) return;`.

import { useEffect, useRef, useState } from "preact/hooks";
import { useBack } from "./back";
import { OverDialog, useModal, usePressBeside } from "./Sheet";

export interface Ask {
  title: string;
  /** Lines of explanation under the title. */
  body?: string[];
  /** Label of the confirming button, naming the action ("Generate", "Remove"). */
  ok: string;
  /** Destructive: red button, and Cancel has the focus so Enter does not delete by accident. */
  danger?: boolean;
  /** Label of the other button when "Cancel" would not say what happens instead. */
  cancel?: string;
}

type Pending = Ask & { resolve: (yes: boolean) => void };
let show: ((p: Pending) => void) | null = null;

/** Resolves true when the action is confirmed, false on Cancel, Esc or a click outside. */
export function ask(a: Ask): Promise<boolean> {
  return new Promise((resolve) => {
    if (show) show({ ...a, resolve });
    else resolve(window.confirm([a.title, ...(a.body ?? [])].join("\n"))); // host not mounted (tests)
  });
}

export function ConfirmHost() {
  const [cur, setCur] = useState<Pending | null>(null);
  const dlg = useRef<HTMLDialogElement>(null);
  const okBtn = useRef<HTMLButtonElement>(null);
  const noBtn = useRef<HTMLButtonElement>(null);
  /** When the dialog opened: a press in the first moment belongs to what opened it, not to this question. */
  const openedAt = useRef(0);

  useEffect(() => {
    show = (p) => setCur((old) => { old?.resolve(false); return p; });
    return () => { show = null; };
  }, []);

  useModal(dlg, !!cur, () => null);
  useEffect(() => {
    if (!cur) return;
    openedAt.current = Date.now();
    (cur.danger ? noBtn : okBtn).current?.focus();
  }, [cur]);

  const done = (yes: boolean) => {
    // A held Enter (or a double click on the button that asked) must not answer "yes" for the GM.
    if (yes && Date.now() - openedAt.current < 400) return;
    cur?.resolve(yes);
    setCur(null);
  };
  useBack(!!cur, () => done(false));
  const beside = usePressBeside(dlg, () => done(false));

  return (
    <dialog
      ref={dlg}
      class="ask"
      aria-labelledby="ask-title"
      onCancel={(e) => { e.preventDefault(); done(false); }}
      onKeyDown={(e) => { if (e.repeat) { e.preventDefault(); e.stopPropagation(); } }}
      {...beside}
    >
      {cur && (
        <div class="ask-box">
          <h2 id="ask-title">{cur.title}</h2>
          {cur.body?.map((line, i) => <p key={i}>{line}</p>)}
          <div class="ask-act">
            <button ref={noBtn} class="ask-b" onClick={() => done(false)}>{cur.cancel ?? "Cancel"}</button>
            <button ref={okBtn} class={`ask-b ${cur.danger ? "danger" : "pri"}`} onClick={() => done(true)}>{cur.ok}</button>
          </div>
        </div>
      )}
      {cur && <OverDialog />}
    </dialog>
  );
}
