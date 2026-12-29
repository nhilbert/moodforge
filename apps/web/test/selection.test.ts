// The choice of the next track on its own, without a session, an engine or a clock.
import { beforeEach, describe, expect, it } from "vitest";
import type { Asset, Scene } from "@moodforge/domain";
import type { LiveHost } from "../src/live/host";
import { TrackSelection } from "../src/live/selection";
import { loadSession } from "../src/live/session";
import type { Transient } from "../src/live/state";

const asset = (id: string, over: Partial<Asset> = {}): Asset => ({
  id, kind: "music", title: id, source: "test_tone", file: id, format: "wav", bytes: 1, status: "active", created_at: "2026-01-01", moods: ["Calm"], ...over,
});

let assets: Map<string, Asset>, scene: Scene, now: number, host: LiveHost, sel: TrackSelection;
beforeEach(() => {
  assets = new Map(["n1", "n2", "f1", "op"].map((id) => [id, asset(id)]));
  scene = {
    id: "tavern", name: "tavern", summary: "", default_mood: "Calm", soundscapes: [], pads: [],
    slots: [{ state: "normal", pins: ["n1", "n2"], mode: "sequence" }, { state: "fight", pins: ["f1"], mode: "sequence", opener: "op" }],
  };
  now = 0;
  const s = Object.assign(loadSession({ getItem: () => null, setItem: () => undefined }), { sceneId: "tavern", mood: "Calm" });
  host = { s, t: { nowPlaying: null } as Transient, lib: { get: (id: string) => assets.get(id) }, now: () => now, current: scene } as unknown as LiveHost;
  sel = new TrackSelection(host);
});

describe("what plays next", () => {
  it("a state without a playable track falls back to the normal music", () => {
    host.s.state = "fight";
    expect(sel.choose().next?.id).toBe("f1");
    sel.unplayable.set("f1", { at: 0, waiting: false });
    expect(sel.candidates()).toMatchObject({ state: "normal", ids: ["n1", "n2"] });
  });

  it("a track whose file was still coming gets another try after two minutes, a broken one does not", () => {
    sel.unplayable.set("n1", { at: 0, waiting: true });
    sel.unplayable.set("n2", { at: 0, waiting: false });
    expect(sel.candidates().ids).toEqual([]);
    now = 120_001;
    expect(sel.candidates().ids).toEqual(["n1"]);
  });

  it("a thumbs-down keeps a track out, and the playlist names it", () => {
    scene.slots[0].aside = ["n1"];
    expect(sel.choose().next?.id).toBe("n2");
    expect([...sel.playlist().skipped]).toEqual(["n1"]);
  });

  it("the fight opener and a track asked for play once; a new scene forgets both", () => {
    host.s.state = "fight";
    sel.pendingOpener = "op";
    expect(sel.choose()).toMatchObject({ next: { id: "op" }, opener: true });
    expect(sel.choose().next?.id).toBe("f1");
    sel.forcedNext = "n2";
    expect(sel.choose().next?.id).toBe("n2");
    expect(sel.choose().next?.id).toBe("f1");
    sel.pendingOpener = "op";
    sel.forcedNext = "n2";
    sel.clear();
    expect(sel.choose()).toMatchObject({ next: { id: "f1" } });
  });
});
