/** An audio element for a file; its address is given back when it stops, so listening does not fill the memory. */
export function playBlob(b: Blob): HTMLAudioElement {
  const url = URL.createObjectURL(b);
  const el = new Audio(url);
  for (const e of ["ended", "pause", "error"]) el.addEventListener(e, () => URL.revokeObjectURL(url), { once: true });
  return el;
}
