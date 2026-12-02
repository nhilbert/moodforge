// Text fields that keep what is typed. A plain controlled field (`value` from saved data, saved on
// change) is reset by every re-render while the game master types: a scene sync, a progress poll
// or a library change re-applies the stored value, and leaving the field then saves a mix of old and
// new text. These fields hold the typed text until they are left (or Enter), then save it once.

import { useState } from "preact/hooks";

/** The plain attributes these fields pass through. */
interface Common { id?: string; class?: string; placeholder?: string; "aria-label"?: string; disabled?: boolean }
type InputProps = Common & { type?: "text" | "number" | "search"; min?: string | number; max?: string | number; step?: string | number };
type AreaProps = Common & { rows?: number };

function useDraft(value: string | number | undefined, onCommit: (v: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (value === undefined ? "" : String(value));
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== String(value ?? "")) onCommit(draft);
  };
  return { shown, type: (v: string) => setDraft(v), commit };
}

export function DraftInput({ value, onCommit, ...rest }: InputProps & { value: string | number | undefined; onCommit: (v: string) => void }) {
  const d = useDraft(value, onCommit);
  // Spread untyped: Preact types an <input> as a union by its `type`, which a pass-through cannot narrow.
  return <input {...(rest as Record<string, unknown>)} value={d.shown} onInput={(e) => d.type((e.target as HTMLInputElement).value)} onChange={d.commit} onBlur={d.commit} />;
}

export function DraftTextarea({ value, onCommit, ...rest }: AreaProps & { value: string | undefined; onCommit: (v: string) => void }) {
  const d = useDraft(value, onCommit);
  return <textarea {...rest} value={d.shown} onInput={(e) => d.type((e.target as HTMLTextAreaElement).value)} onChange={d.commit} onBlur={d.commit} />;
}
