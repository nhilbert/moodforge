// The <audio> elements music plays through, used again and again. Safari on the iPhone lets an element
// play without a tap only once that same element was started by a tap: with a new element per track, the
// next track could be refused at every track change. Start session (a tap) starts all of these silently.

export interface Deck { el: HTMLAudioElement; src: MediaElementAudioSourceNode }

/** Two for a crossfade, two more for quick skips while earlier tracks still fade out. */
const DECKS = 4;

export class MediaPool {
  private free: Deck[] = [];
  private made = 0;

  constructor(private ctx: AudioContext) {}

  private make(): Deck {
    this.made++;
    const el = new Audio();
    el.preload = "auto";
    return { el, src: this.ctx.createMediaElementSource(el) };
  }

  /** Must run inside a tap or key press, before anything is awaited. */
  unlock() {
    while (this.made < DECKS) this.free.push(this.make());
    const url = URL.createObjectURL(silentWav());
    void Promise.all(this.free.map(async (d) => {
      d.el.src = url;
      try { await d.el.play(); } catch { return; /* refused, or taken for a track meanwhile */ }
      if (this.free.includes(d)) empty(d.el);
    })).then(() => URL.revokeObjectURL(url));
  }

  /** A free element; when more tracks fade out at once than there are elements, a new one. */
  take(): Deck { return this.free.shift() ?? this.make(); }

  give(d: Deck) {
    empty(d.el);
    this.free.push(d);
  }
}

function empty(el: HTMLAudioElement) {
  el.onpause = el.onended = el.onerror = el.onplaying = null;
  el.pause();
  el.removeAttribute("src");
  el.load();
}

/** 50 ms of silence, mono, 8 kHz, 8 bit. */
function silentWav(): Blob {
  const n = 400;
  const b = new Uint8Array(44 + n).fill(128, 44);
  const v = new DataView(b.buffer);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) b[at + i] = s.charCodeAt(i); };
  text(0, "RIFF"); v.setUint32(4, 36 + n, true); text(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  text(36, "data"); v.setUint32(40, n, true);
  return new Blob([b], { type: "audio/wav" });
}
