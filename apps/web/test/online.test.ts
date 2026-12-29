import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("location", { href: "http://gm/", origin: "http://gm" });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const wait = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);

const Reason = { DUPLICATE_IDENTITY: 2, PARTICIPANT_REMOVED: 4, ROOM_DELETED: 5, SIGNAL_CLOSE: 9 };

/** One LiveKit room: who is in it, and whether it can be reached. */
async function setup() {
  const { Online } = await import("../src/live/online");
  const net = { up: true, on: false, link: "/listen/aaa", gm: null as string | null, joins: 0, starts: 0, getDelay: 0, startDelay: 0 };
  const rooms: Room[] = [];
  class Room {
    handlers = new Map<string, (x?: number) => void>();
    remoteParticipants = new Map<string, { identity: string; sid: string; name: string }>();
    localParticipant = { sid: "", publishTrack: async () => ({}) };
    constructor() { rooms.push(this); }
    on(e: string, f: (x?: number) => void) { this.handlers.set(e, f); return this; }
    async connect(_url: string, token: string) {
      await new Promise((r) => setTimeout(r, 500));
      if (!net.up) throw new Error("unreachable");
      if (token === "gm") { net.joins++; net.gm = this.localParticipant.sid = `gm-${net.joins}`; }
      else if (net.gm) this.remoteParticipants.set("gm", { identity: "gm", sid: net.gm, name: "GM" });
    }
    async disconnect() {}
    drop(reason?: number) { this.handlers.get("Disconnected")?.(reason); }
  }
  const lk = { Room, DisconnectReason: Reason, RoomEvent: Object.fromEntries(["ParticipantConnected", "ParticipantDisconnected", "Reconnecting", "Reconnected", "Disconnected"].map((x) => [x, x])), Track: { Source: {} }, AudioPresets: {} };
  const need = () => { if (!net.up) throw new Error("offline"); };
  const o = new Online({
    live: {
      get: async () => { const on = net.on; await new Promise((r) => setTimeout(r, net.getDelay)); need(); return { available: true, on, link: net.link }; },
      start: async () => { await new Promise((r) => setTimeout(r, net.startDelay)); need(); net.starts++; net.on = true; return { available: true, on: true, link: net.link, pass: { url: "ws", token: "gm", room: "r", identity: "gm" } }; },
      stop: async () => { need(); net.on = false; return { available: true, on: false, link: net.link }; },
    },
    livekit: async () => lk as never,
    peek: async () => { need(); return net.on ? { url: "ws", token: "player" } : undefined; },
  });
  const online = async () => { const p = o.start(); await wait(1); await p; expect(o.state).toBe("on"); };
  return { o, net, rooms, online, last: () => rooms.at(-1)! };
}

describe("online play after a lost connection", () => {
  it("says so and sends again by itself once the network is back", async () => {
    const { o, net, online, last } = await setup();
    await online();
    net.up = false;
    last().drop(Reason.SIGNAL_CLOSE);
    expect(o.state).toBe("lost");
    expect(o.active).toBe(true);
    await wait(120);
    expect(o.state).toBe("lost");
    net.up = true; // LiveKit may still list this device's old connection: that is no other device
    o.networkBack();
    await wait(2);
    expect(o.state).toBe("on");
    expect(net.joins).toBe(2);
  });

  it("does not take the stream from another device", async () => {
    const { o, net, online, last } = await setup();
    await online();
    last().drop();
    net.gm = "gm-phone";
    await wait(10);
    expect(o.state).toBe("elsewhere");
    expect(net.joins).toBe(1);
  });

  it("stays off when the stream was ended meanwhile, or another device was let in", async () => {
    for (const [reason, state] of [[Reason.DUPLICATE_IDENTITY, "elsewhere"], [Reason.ROOM_DELETED, "off"]] as const) {
      const { o, net, online, last } = await setup();
      await online();
      last().drop(reason);
      await wait(300);
      expect(o.state).toBe(state);
      expect(net.joins).toBe(1);
    }
    const { o, net, online, last } = await setup();
    await online();
    last().drop();
    net.on = false;
    await wait(300);
    expect(o.state).toBe("off");
    expect(net.starts).toBe(1);
  });
});

describe("going online", () => {
  it("a late status answer changes nothing, and a second press starts nothing", async () => {
    const { o, net } = await setup();
    net.getDelay = 300;
    net.startDelay = 600;
    void o.refresh();
    void o.start();
    void o.start();
    await wait(0.4);
    expect(o.state).toBe("connecting");
    await wait(2);
    expect(o.state).toBe("on");
    expect(net.starts).toBe(1);
  });

  it("Go offline while connecting ends offline, on the server too", async () => {
    const { o, net } = await setup();
    void o.start();
    await wait(0.2);
    void o.stop();
    await wait(2);
    expect(o.state).toBe("off");
    expect(net.on).toBe(false);
  });

  it("an update of the app is named when online play cannot be loaded", async () => {
    const { Online } = await import("../src/live/online");
    const stop = vi.fn(), start = vi.fn();
    const o = new Online({ live: { get: vi.fn(), start, stop } as never, livekit: () => Promise.reject(new TypeError("Failed to fetch")), peek: vi.fn() });
    await o.start();
    expect(o.error).toContain("reload the page");
    expect(start).not.toHaveBeenCalled(); // no link goes live that nobody sends to
    expect(o.state).toBe("off");
  });
});
