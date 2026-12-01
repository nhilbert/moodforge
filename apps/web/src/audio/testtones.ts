// Synthesised test material, rendered in the browser with OfflineAudioContext.
// It exists so the engine can be tried without any audio file in the repository
// (generated audio must never be committed). It is deliberately plain: chords, noise
// beds and simple hits. It shows whether transitions, layers and timing feel right,
// not what the real library will sound like.

const RATE = 22050;

export type ToneRecipe = (ctx: OfflineAudioContext) => void;

export async function render(seconds: number, recipe: ToneRecipe, channels = 1): Promise<Blob> {
  const ctx = new OfflineAudioContext(channels, Math.ceil(seconds * RATE), RATE);
  recipe(ctx);
  const buf = await ctx.startRendering();
  return encodeWav(buf);
}

export function encodeWav(buf: AudioBuffer): Blob {
  const ch = buf.numberOfChannels;
  const n = buf.length;
  const data = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); data.setUint32(4, 36 + n * ch * 2, true); w(8, "WAVE");
  w(12, "fmt "); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
  data.setUint32(24, buf.sampleRate, true); data.setUint32(28, buf.sampleRate * ch * 2, true);
  data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true);
  w(36, "data"); data.setUint32(40, n * ch * 2, true);
  const chans = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, chans[c][i]));
      data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  return new Blob([data.buffer], { type: "audio/wav" });
}

// ---------------------------------------------------------------- building blocks

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

function noise(ctx: BaseAudioContext, seconds: number, color: "white" | "brown" = "white"): AudioBufferSourceNode {
  const b = ctx.createBuffer(1, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate);
  const d = b.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    const w = Math.random() * 2 - 1;
    if (color === "brown") { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
  }
  const s = ctx.createBufferSource();
  s.buffer = b;
  return s;
}

function tone(ctx: BaseAudioContext, out: AudioNode, f: number, t0: number, dur: number, peak: number,
  type: OscillatorType = "triangle", attack = 0.02, release = 0.3) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = f;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(peak, t0 + attack);
  g.gain.setValueAtTime(peak, t0 + Math.max(attack, dur - release));
  g.gain.linearRampToValueAtTime(0, t0 + dur);
  o.connect(g).connect(out);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}

/** Overall envelope: fade in/out so tracks do not click at their edges. */
function edges(ctx: BaseAudioContext, seconds: number, fadeIn = 1, fadeOut = 2): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, 0);
  g.gain.linearRampToValueAtTime(1, fadeIn);
  g.gain.setValueAtTime(1, Math.max(fadeIn, seconds - fadeOut));
  g.gain.linearRampToValueAtTime(0, seconds);
  g.connect(ctx.destination);
  return g;
}

// ---------------------------------------------------------------- music

export interface MusicSpec {
  root: number; // midi note
  minor: boolean;
  bpm: number;
  /** Chord degrees (0-based scale steps). */
  prog: number[];
  pulse: boolean; // driving eighth-note pulse (fight)
  seconds: number;
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

export function music(spec: MusicSpec): ToneRecipe {
  return (ctx) => {
    const out = edges(ctx, spec.seconds, 1.5, 3);
    const bus = ctx.createGain();
    bus.gain.value = 0.22;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = spec.pulse ? 3200 : 1800;
    bus.connect(lp).connect(out);
    const scale = spec.minor ? MINOR : MAJOR;
    const note = (deg: number, oct = 0) => spec.root + scale[((deg % 7) + 7) % 7] + 12 * (oct + Math.floor(deg / 7));
    const bar = (60 / spec.bpm) * 4;
    let t = 0, i = 0;
    while (t < spec.seconds - 0.5) {
      const d = spec.prog[i % spec.prog.length];
      const len = Math.min(bar, spec.seconds - t);
      // pad chord
      for (const k of [0, 2, 4]) tone(ctx, bus, hz(note(d + k)), t, len, 0.18, "triangle", 0.4, 0.6);
      // bass
      tone(ctx, bus, hz(note(d, -1)), t, len, 0.3, "sine", 0.05, 0.4);
      // melody: a few chord tones, varying per bar
      const beat = 60 / spec.bpm;
      const steps = spec.pulse ? 8 : 4;
      for (let s = 0; s < steps; s++) {
        const tt = t + (s * bar) / steps;
        if (tt >= spec.seconds - 0.5) break;
        if (spec.pulse) tone(ctx, bus, hz(note(d, -1)), tt, beat / 2.2, 0.22, "sawtooth", 0.005, 0.08);
        else if ((s + i) % 2 === 0) tone(ctx, bus, hz(note(d + [4, 2, 7, 5][(s + i) % 4], 1)), tt, beat * 0.9, 0.12, "sine", 0.02, 0.3);
      }
      if (spec.pulse) {
        // drum-ish thump on every beat
        for (let s = 0; s < 4; s++) {
          const tt = t + s * beat;
          const o = ctx.createOscillator();
          o.frequency.setValueAtTime(120, tt);
          o.frequency.exponentialRampToValueAtTime(40, tt + 0.15);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.7, tt);
          g.gain.exponentialRampToValueAtTime(0.001, tt + 0.2);
          o.connect(g).connect(bus);
          o.start(tt);
          o.stop(tt + 0.25);
        }
      }
      t += bar;
      i++;
    }
  };
}

/** Short rising arpeggio, used as a success stinger. */
export function fanfare(root: number, seconds = 8): ToneRecipe {
  return (ctx) => {
    const out = edges(ctx, seconds, 0.05, 2.5);
    const bus = ctx.createGain();
    bus.gain.value = 0.25;
    bus.connect(out);
    [0, 4, 7, 12, 16, 19, 24].forEach((s, i) => tone(ctx, bus, hz(root + s), i * 0.18, seconds - i * 0.18, 0.16, "sawtooth", 0.01, 2));
  };
}

// ---------------------------------------------------------------- ambience

export function wind(seconds: number, cutoff = 500): ToneRecipe {
  return (ctx) => {
    const out = edges(ctx, seconds, 0.5, 0.5);
    const n = noise(ctx, seconds, "white");
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 1.2;
    bp.frequency.value = cutoff;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.11;
    const lg = ctx.createGain();
    lg.gain.value = cutoff * 0.6;
    lfo.connect(lg).connect(bp.frequency);
    const g = ctx.createGain();
    g.gain.value = 0.5;
    n.connect(bp).connect(g).connect(out);
    n.start(); lfo.start();
  };
}

export function rain(seconds: number): ToneRecipe {
  return (ctx) => {
    const out = edges(ctx, seconds, 0.5, 0.5);
    const n = noise(ctx, seconds, "white");
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 1500;
    const g = ctx.createGain();
    g.gain.value = 0.18;
    n.connect(hp).connect(g).connect(out);
    n.start();
    for (let t = 0; t < seconds; t += 0.01 + Math.random() * 0.05) {
      tone(ctx, out, 2000 + Math.random() * 3000, t, 0.012, 0.05 * Math.random(), "sine", 0.001, 0.01);
    }
  };
}

export function murmur(seconds: number): ToneRecipe {
  return (ctx) => {
    const out = edges(ctx, seconds, 0.5, 0.5);
    for (let v = 0; v < 6; v++) {
      const n = noise(ctx, seconds, "brown");
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 300 + v * 90;
      bp.Q.value = 4;
      const g = ctx.createGain();
      g.gain.value = 0;
      for (let t = 0; t < seconds; t += 0.25) g.gain.setValueAtTime(Math.random() < 0.55 ? 0.5 * Math.random() : 0, t);
      n.connect(bp).connect(g).connect(out);
      n.start();
    }
  };
}

export function hum(seconds: number, f = 55): ToneRecipe {
  return (ctx) => {
    const out = edges(ctx, seconds, 0.5, 0.5);
    [1, 2, 3, 5].forEach((k, i) => tone(ctx, out, f * k * (1 + i * 0.002), 0, seconds, 0.12 / k, "sine", 0.5, 0.5));
  };
}

export function fireCrackle(seconds: number): ToneRecipe {
  return (ctx) => {
    const out = edges(ctx, seconds, 0.3, 0.3);
    const n = noise(ctx, seconds, "brown");
    const g = ctx.createGain();
    g.gain.value = 0.25;
    n.connect(g).connect(out);
    n.start();
    for (let t = 0; t < seconds; t += 0.05 + Math.random() * 0.4) {
      const c = noise(ctx, 0.03);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1200 + Math.random() * 2000;
      const cg = ctx.createGain();
      cg.gain.value = Math.random() * 0.5;
      c.connect(hp).connect(cg).connect(out);
      c.start(t);
    }
  };
}

// ---------------------------------------------------------------- spots and fx

export function drip(): ToneRecipe {
  return (ctx) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(1800, 0);
    o.frequency.exponentialRampToValueAtTime(600, 0.08);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, 0);
    g.gain.exponentialRampToValueAtTime(0.001, 0.25);
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(0.3);
  };
}

export function chirp(): ToneRecipe {
  return (ctx) => {
    for (let k = 0; k < 3; k++) {
      const t = k * 0.14;
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(2600, t);
      o.frequency.exponentialRampToValueAtTime(4200, t + 0.08);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.25, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      o.connect(g).connect(ctx.destination);
      o.start(t); o.stop(t + 0.12);
    }
  };
}

export function creak(): ToneRecipe {
  return (ctx) => {
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(90, 0);
    o.frequency.linearRampToValueAtTime(140, 0.6);
    o.frequency.linearRampToValueAtTime(70, 1.1);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass"; bp.frequency.value = 900; bp.Q.value = 3;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, 0);
    g.gain.linearRampToValueAtTime(0.4, 0.1);
    g.gain.linearRampToValueAtTime(0, 1.2);
    o.connect(bp).connect(g).connect(ctx.destination);
    o.start(); o.stop(1.3);
  };
}

export function clink(): ToneRecipe {
  return (ctx) => [2400, 3700, 5100].forEach((f) => tone(ctx, ctx.destination, f, 0, 0.6, 0.12, "sine", 0.002, 0.58));
}

export function bell(f = 220, seconds = 5): ToneRecipe {
  return (ctx) => [1, 2.0, 2.4, 3.0, 4.5, 5.3].forEach((k, i) => {
    const o = ctx.createOscillator();
    o.frequency.value = f * k;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.25 / (i + 1), 0);
    g.gain.exponentialRampToValueAtTime(0.0005, seconds / (1 + i * 0.4));
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(seconds);
  });
}

export function thud(seconds = 0.6, f = 70): ToneRecipe {
  return (ctx) => {
    const n = noise(ctx, seconds, "brown");
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(1, 0);
    g.gain.exponentialRampToValueAtTime(0.001, seconds);
    n.connect(lp).connect(g).connect(ctx.destination);
    n.start();
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(f * 2, 0);
    o.frequency.exponentialRampToValueAtTime(f / 2, seconds * 0.5);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.6, 0);
    og.gain.exponentialRampToValueAtTime(0.001, seconds * 0.6);
    o.connect(og).connect(ctx.destination);
    o.start(); o.stop(seconds);
  };
}

export function thunder(seconds = 4): ToneRecipe {
  return (ctx) => {
    const n = noise(ctx, seconds, "brown");
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 300;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, 0);
    g.gain.linearRampToValueAtTime(1, 0.05);
    for (let t = 0.2; t < seconds - 0.5; t += 0.2) g.gain.setValueAtTime(0.4 + Math.random() * 0.6, t);
    g.gain.linearRampToValueAtTime(0, seconds);
    n.connect(lp).connect(g).connect(ctx.destination);
    n.start();
  };
}

export function whoosh(seconds = 1.2): ToneRecipe {
  return (ctx) => {
    const n = noise(ctx, seconds);
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass"; bp.Q.value = 2;
    bp.frequency.setValueAtTime(300, 0);
    bp.frequency.exponentialRampToValueAtTime(3000, seconds * 0.6);
    bp.frequency.exponentialRampToValueAtTime(800, seconds);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, 0);
    g.gain.linearRampToValueAtTime(0.7, seconds * 0.6);
    g.gain.linearRampToValueAtTime(0, seconds);
    n.connect(bp).connect(g).connect(ctx.destination);
    n.start();
  };
}

export function zap(): ToneRecipe {
  return (ctx) => {
    const o = ctx.createOscillator();
    o.type = "square";
    o.frequency.setValueAtTime(1500, 0);
    o.frequency.exponentialRampToValueAtTime(80, 0.4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.2, 0);
    g.gain.exponentialRampToValueAtTime(0.001, 0.45);
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(0.5);
  };
}

export function coins(): ToneRecipe {
  return (ctx) => {
    for (let k = 0; k < 7; k++) {
      const t = k * 0.07 + Math.random() * 0.04;
      [3000, 4400].forEach((f) => tone(ctx, ctx.destination, f * (0.9 + Math.random() * 0.2), t, 0.25, 0.08, "sine", 0.002, 0.24));
    }
  };
}
