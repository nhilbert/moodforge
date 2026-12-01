// Live output level as a vertical bar: -60…0 dBFS, redrawn every frame without re-rendering the
// screen. `read` returns the current level in dBFS (-Infinity when silent).

import { useEffect, useRef } from "preact/hooks";

export function Meter({ read }: { read: () => number }) {
  const bar = useRef<HTMLElement>(null);
  const src = useRef(read);
  src.current = read;
  useEffect(() => {
    let shown = 0;
    let raf = 0;
    const draw = () => {
      const db = src.current();
      const v = Number.isFinite(db) ? Math.min(1, Math.max(0, (db + 60) / 60)) : 0;
      shown = v > shown ? v : Math.max(v, shown - 0.02); // fast attack, slow fall
      if (bar.current) bar.current.style.height = `${(shown * 100).toFixed(1)}%`;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <div class="meter" aria-hidden><i ref={bar} /></div>;
}
