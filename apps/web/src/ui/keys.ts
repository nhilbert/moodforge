// Guards for the live keys (1–8, N F S, K, A, Space, Esc). A key that the game master holds, types
// into a field, or presses while a sheet, menu or dialog is open must not reach the table.

/** A sheet, menu or dialog is open: it takes the keys (Esc closes it, and does not silence the table). */
export function overlayOpen(): boolean {
  return !!document.querySelector('dialog[open], [role="dialog"], [role="menu"], [data-overlay]');
}

/** The key goes into a text field, not to the table. Sliders, switches and buttons are not text fields. */
export function typingIn(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el?.closest) return false;
  if (el.closest('textarea, select, [contenteditable=""], [contenteditable="true"]')) return true;
  const input = el.closest("input") as HTMLInputElement | null;
  return !!input && !["range", "checkbox", "radio", "button", "submit", "reset", "color", "file"].includes(input.type);
}
