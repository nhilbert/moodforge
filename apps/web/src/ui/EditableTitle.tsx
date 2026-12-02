// A title that can be renamed in place: the text with a small pencil; click turns it into a field.
// Enter or leaving the field saves, Escape cancels. An empty name is not saved.

import { useEffect, useRef, useState } from "preact/hooks";
import { Pencil } from "lucide-preact";

export function EditableTitle({ value, onSave, as: Tag = "b", label = "Rename" }: {
  value: string;
  onSave: (title: string) => Promise<void> | void;
  as?: "b" | "h4";
  label?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  /** Set once Enter, Escape or leaving the field decided: the blur that follows (the field goes away) changes nothing. */
  const finished = useRef(false);
  useEffect(() => { if (!editing) setText(value); }, [value, editing]);
  useEffect(() => { if (editing) { finished.current = false; ref.current?.focus(); ref.current?.select(); } }, [editing]);

  const done = async (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const t = text.trim();
    setEditing(false);
    if (save && t && t !== value) await onSave(t);
    else setText(value);
  };

  if (editing) {
    return (
      <input ref={ref} class={`retitle ${Tag}`} type="text" value={text} maxLength={200} aria-label={label}
        onInput={(e) => setText((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void done(true);
          // Escape stays here: it cancels the rename and must not also silence the table or close a panel.
          if (e.key === "Escape") { e.stopPropagation(); void done(false); }
        }}
        onBlur={() => void done(true)} />
    );
  }
  return (
    <span class={`etitle ${Tag}`}>
      <Tag title={value}>{value}</Tag>
      <button class="ren" type="button" aria-label={`${label}: ${value}`} title={label} onClick={() => setEditing(true)}>
        <Pencil size={14} aria-hidden />
      </button>
    </span>
  );
}
