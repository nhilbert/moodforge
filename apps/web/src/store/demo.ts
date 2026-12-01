// Demo setup built from synthesised test tones (no audio files involved). Three scenes
// with music for every state, a two-bed soundscape per scene with continuous and spot
// parts, and eight pads each.

import { newId, type AmbienceElement, type Asset, type FxPad, type GameState, type Scene, type Soundscape } from "@moodforge/domain";
import * as tt from "../audio/testtones";
import type { Library } from "./library";
import type { Setup } from "./db";

type Progress = (done: number, total: number) => void;

export async function buildDemo(lib: Library, progress: Progress = () => {}, trackSeconds = 50): Promise<Setup> {
  const jobs: (() => Promise<void>)[] = [];
  const cache = new Map<string, Asset>();
  const make = (key: string, kind: Asset["kind"], title: string, secs: number, r: tt.ToneRecipe, moods?: string[]) => {
    jobs.push(async () => {
      const blob = await tt.render(secs, r);
      cache.set(key, await lib.add(blob, kind, title, "test_tone", { format: "wav", duration_ms: secs * 1000, moods }));
    });
    return key;
  };

  // ---- shared ambience and fx material
  const A = {
    wind: make("wind", "ambience_bed", "Wind, low (tone)", 24, tt.wind(24, 450)),
    wind2: make("wind2", "ambience_bed", "Wind, low, take 2 (tone)", 21, tt.wind(21, 380)),
    gusts: make("gusts", "ambience_bed", "Gusts (tone)", 20, tt.wind(20, 900)),
    rain: make("rain", "ambience_bed", "Rain (tone)", 20, tt.rain(20)),
    murmur: make("murmur", "ambience_bed", "Crowd murmur (tone)", 22, tt.murmur(22)),
    fire: make("fire", "ambience_bed", "Fire crackle (tone)", 18, tt.fireCrackle(18)),
    hum: make("hum", "ambience_bed", "Low hum (tone)", 20, tt.hum(20, 55)),
    hum2: make("hum2", "ambience_bed", "Bell hum (tone)", 20, tt.hum(20, 82)),
    drip: make("drip", "ambience_spot", "Drip (tone)", 0.4, tt.drip()),
    chirp: make("chirp", "ambience_spot", "Bird chirp (tone)", 0.5, tt.chirp()),
    creak: make("creak", "ambience_spot", "Creaking beam (tone)", 1.4, tt.creak()),
    clink: make("clink", "ambience_spot", "Mugs clink (tone)", 0.7, tt.clink()),
  };
  const F = {
    bell: make("fx-bell", "fx", "Bell toll", 5, tt.bell(220, 5)),
    bellHi: make("fx-bell2", "fx", "Small bell", 3, tt.bell(660, 3)),
    door: make("fx-door", "fx", "Door slam", 0.8, tt.thud(0.8, 60)),
    thunder: make("fx-thunder", "fx", "Thunder", 4, tt.thunder(4)),
    whoosh: make("fx-whoosh", "fx", "Whoosh", 1.2, tt.whoosh()),
    zap: make("fx-zap", "fx", "Magic zap", 0.5, tt.zap()),
    coins: make("fx-coins", "fx", "Coins", 0.8, tt.coins()),
    hit: make("fx-hit", "fx", "Heavy hit", 0.6, tt.thud(0.6, 90)),
    drip: make("fx-drip", "fx", "Splash", 0.4, tt.drip()),
    creak: make("fx-creak", "fx", "Door creak", 1.4, tt.creak()),
  };

  // ---- scenes
  interface SceneSpec {
    name: string; sub: string; mood: string; root: number; minor: boolean;
    beds: { name: string; parts: [label: string, type: "c" | "o", assets: string[], level: number, iv?: [number, number], on?: boolean][] }[];
    pads: string[];
  }
  const specs: SceneSpec[] = [
    {
      name: "The Drowned Anchor", sub: "Harbour tavern, evening", mood: "Light-hearted", root: 60, minor: false,
      beds: [
        { name: "Tavern, busy evening", parts: [["Crowd murmur", "c", [A.murmur], 0.8], ["Fire crackle", "c", [A.fire], 0.65], ["Mugs and cutlery", "o", [A.clink], 0.6, [3, 10]], ["Rain on shutters", "c", [A.rain], 0.5, undefined, false]] },
        { name: "Tavern, late", parts: [["Fire crackle", "c", [A.fire], 0.75], ["Creaking floor", "o", [A.creak], 0.55, [8, 20]], ["Rain on shutters", "c", [A.rain], 0.55]] },
      ],
      pads: [F.door, F.coins, F.bellHi, F.hit, F.creak, F.whoosh, F.thunder, F.zap],
    },
    {
      name: "Flooded crypt", sub: "Under the abbey", mood: "Horror", root: 50, minor: true,
      beds: [
        { name: "Flooded crypt", parts: [["Low hum", "c", [A.hum], 0.6], ["Dripping", "o", [A.drip], 0.7, [2, 7]], ["Draught", "c", [A.wind, A.wind2], 0.45]] },
        { name: "Crypt, water rising", parts: [["Low hum", "c", [A.hum], 0.7], ["Rushing water", "c", [A.rain], 0.6], ["Dripping", "o", [A.drip], 0.6, [1, 4]]] },
      ],
      pads: [F.drip, F.door, F.creak, F.hit, F.whoosh, F.zap, F.bell, F.thunder],
    },
    {
      name: "Bell tower", sub: "Storm, finale", mood: "Epic", root: 55, minor: true,
      beds: [
        { name: "Bell tower in storm", parts: [["Gusts", "c", [A.gusts, A.wind], 0.75], ["Heavy rain", "c", [A.rain], 0.7], ["Creaking beams", "o", [A.creak], 0.6, [5, 15]], ["Bell hum", "c", [A.hum2], 0.4]] },
        { name: "Storm easing", parts: [["Wind, low", "c", [A.wind, A.wind2], 0.55], ["Birds return", "o", [A.chirp], 0.5, [4, 12]]] },
      ],
      pads: [F.bell, F.thunder, F.hit, F.whoosh, F.creak, F.door, F.zap, F.coins],
    },
  ];

  const music: Record<string, Record<GameState, string[]>> = {};
  for (const s of specs) {
    const k = s.name;
    const prog = s.minor ? [[0, 5, 3, 4], [0, 3, 6, 4], [5, 3, 0, 4]] : [[0, 4, 5, 3], [0, 3, 4, 0], [5, 3, 0, 4]];
    music[k] = {
      normal: [0, 1, 2].map((i) => make(`${k}-n${i}`, "music", `${s.name} · theme ${i + 1}`, trackSeconds,
        tt.music({ root: s.root + [0, 5, -2][i], minor: s.minor, bpm: [72, 84, 66][i], prog: prog[i], pulse: false, seconds: trackSeconds }), [s.mood])),
      fight: [0, 1].map((i) => make(`${k}-f${i}`, "music", `${s.name} · fight ${i + 1}`, trackSeconds,
        tt.music({ root: s.root - 3 + i * 2, minor: true, bpm: 140 + i * 12, prog: [0, 5, 6, 4], pulse: true, seconds: trackSeconds }), ["Danger"])),
      success: [make(`${k}-s`, "stinger", `${s.name} · success`, 8, tt.fanfare(s.root + 12), ["Epic"])],
    };
  }

  let done = 0;
  const total = jobs.length;
  progress(0, total);
  // A few at a time keeps the UI responsive.
  for (let i = 0; i < jobs.length; i += 4) {
    await Promise.all(jobs.slice(i, i + 4).map((j) => j().then(() => progress(++done, total))));
  }
  const id = (key: string) => cache.get(key)!.id;

  const scenes: Scene[] = specs.map((s) => {
    const soundscapes: Soundscape[] = s.beds.map((b) => ({
      id: newId(),
      name: b.name,
      elements: b.parts.map(([label, type, assets, level, iv, on]): AmbienceElement => ({
        id: newId(), label, type: type === "c" ? "continuous" : "occasional",
        assets: assets.map(id), default_on: on ?? true, level,
        interval_s: iv, pan_range: type === "o" ? 0.7 : undefined,
      })),
    }));
    const pads: FxPad[] = s.pads.map((key, i) => ({ key: i + 1, label: cache.get(key)!.title, asset_id: id(key) }));
    const m = music[s.name];
    return {
      id: newId(), name: s.name, summary: s.sub, default_mood: s.mood,
      slots: (["normal", "fight", "success"] as GameState[]).map((st) => ({ state: st, pins: m[st].map(id), mode: "shuffle" as const })),
      soundscapes, pads,
    };
  });
  return { id: "current", name: "Demo · test tones", scenes };
}
