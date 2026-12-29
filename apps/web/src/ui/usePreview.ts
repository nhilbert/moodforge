import { useEffect, useRef, useState } from "preact/hooks";

/** An audio element for a file; its address is given back when it stops, so listening does not fill the memory. */
function playBlob(b: Blob): HTMLAudioElement {
  const url = URL.createObjectURL(b);
  const el = new Audio(url);
  for (const e of ["ended", "pause", "error"]) el.addEventListener(e, () => URL.revokeObjectURL(url), { once: true });
  return el;
}

/**
 * ▶ to listen outside a session: one file at a time, silent when the screen is left. `playing` is
 * the key of the one that sounds; `play` with that key again stops it. `source` gives the file, or
 * an address to stream it from.
 */
export function usePreview() {
  const [playing, setPlaying] = useState<string | null>(null);
  const el = useRef<HTMLAudioElement | null>(null);
  /** Counts the presses: a file still being fetched when another is asked for does not start then. */
  const turn = useRef(0);
  const stop = () => { turn.current++; el.current?.pause(); el.current = null; setPlaying(null); };
  useEffect(() => () => { turn.current++; el.current?.pause(); }, []);

  /** Rejects when the file is missing or cannot be played. */
  const play = async (key: string, source: () => Promise<Blob | string>) => {
    const again = playing === key;
    stop();
    if (again) return;
    const mine = turn.current;
    setPlaying(key);
    const over = () => { if (mine === turn.current) setPlaying(null); };
    try {
      const from = await source();
      if (mine !== turn.current) return;
      const a = typeof from === "string" ? new Audio(from) : playBlob(from);
      a.addEventListener("ended", over);
      el.current = a;
      await a.play();
    } catch (e) {
      if (mine !== turn.current) return; // stopped meanwhile: nothing to report
      over();
      throw e;
    }
  };
  return { playing, play, stop };
}
