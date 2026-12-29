// Online play (docs/architecture.md, "Online play"): the GM's mix goes to the LiveKit server next to the
// library server, which passes it on to every player who opened the link. One instance for the whole
// app, so the stream keeps running while the GM looks at another tab.
//
// The stream starts when the GM switches Online on and the session's sound runs (the engine exists
// from Start session). Going online on a second device takes the stream over: LiveKit lets one "gm" in.

import type { LocalTrackPublication, Room } from "livekit-client";
import type { AudioEngine } from "../audio/engine";
import { ApiError, at, live, type LivePass } from "../store/server";

/** The link as players get it: always a full address, also when the app runs on the server's own origin. */
const fullLink = (path: string | undefined) => (path ? new URL(at(path), location.href).href : undefined);

export type OnlineState =
  /** Not online, and the server does not say otherwise. */
  | "off"
  /** Online according to the server, but this device does not send (another device does, or the page was reloaded). */
  | "elsewhere"
  | "connecting"
  | "on"
  /** The connection dropped; LiveKit is getting it back. */
  | "reconnecting"
  /** The connection is gone for good and players hear nothing; this page tries again by itself. */
  | "lost";

export interface Player { id: string; name: string }

const LEVEL_KEY = "moodforge.online.level";

/** Pauses between tries after a lost connection; the last one repeats. The network coming back tries at once. */
const RETRY_MS = [2000, 5000, 10_000, 20_000, 30_000, 60_000];

/** The code for online play cannot be loaded: usually this page is older than the app on the server. */
class OldPage extends Error {}

/** What online play takes from outside: replaced in tests. */
export interface OnlineDeps {
  live: Pick<typeof live, "get" | "start" | "stop">;
  livekit: () => Promise<typeof import("livekit-client")>;
  /** A listen-only pass for the players' link; undefined when the link is not live. */
  peek: (link: string) => Promise<Pick<LivePass, "url" | "token"> | undefined>;
}
const real: OnlineDeps = {
  live,
  livekit: () => import("livekit-client"),
  peek: async (link) => {
    const r = await fetch(at(`/api${link}?name=${encodeURIComponent("(connection check)")}`), { cache: "no-store" });
    if (r.status === 404) return undefined;
    if (!r.ok) throw new Error(`The server answered ${r.status}`);
    return r.json();
  },
};

export class Online {
  state: OnlineState = "off";
  /** undefined: not asked yet; false: the server has no LiveKit. */
  available: boolean | undefined = undefined;
  /** Full address of the players' page. */
  link: string | undefined;
  players: Player[] = [];
  /** The session's sound runs, so there is something to send. */
  sending = false;
  error: string | undefined;
  level = readLevel();

  private room: Room | null = null;
  private lk: typeof import("livekit-client") | null = null;
  private engine: Pick<AudioEngine, "streamTrack" | "setStreamLevel"> | null = null;
  private pub: LocalTrackPublication | null = null;
  private subs = new Set<() => void>();
  private leaving = false;
  /** Going online is under way. */
  private starting: Promise<void> | null = null;
  /** Counts what the GM asked for: an older attempt that comes through late is dropped. */
  private attempt = 0;
  private tries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** LiveKit's id of this device's last connection. */
  private sid: string | undefined;

  constructor(private deps: OnlineDeps = real) {}

  /** Players are meant to hear this page: leaving it would end that. */
  get active() { return this.state === "on" || this.state === "reconnecting" || this.state === "lost" || this.state === "connecting"; }

  subscribe(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f); }; }
  private changed() { for (const f of this.subs) f(); }

  /** What the server knows: is online play set up, is a link live. Never takes over a stream by itself. */
  async refresh() {
    try {
      const v = await this.deps.live.get();
      this.available = v.available;
      this.link = fullLink(v.link);
      // An answer that comes while this page goes online or tries to come back says nothing about that.
      if (!this.room && !this.starting && this.state !== "lost") this.state = v.on ? "elsewhere" : "off";
      this.loadAhead();
    } catch {
      // Server unreachable: keep what is known. A running stream does not need the library server.
    }
    this.changed();
  }

  /** The live screen's engine: from now on there is sound to send. */
  attach(engine: Pick<AudioEngine, "streamTrack" | "setStreamLevel">) {
    if (this.engine === engine) return;
    this.engine = engine;
    this.loadAhead();
    void this.publish();
  }

  /**
   * With a session running and online play set up, LiveKit's client is loaded before it is asked for:
   * after an update of the app this page could not load its version any more.
   */
  private loadAhead() { if (this.engine && this.available) void this.load().catch(() => undefined); }

  /** Goes online, takes the stream over from another device, or sends again after a lost connection. */
  start(newLink = false): Promise<void> {
    // One at a time: a second press while the first is on its way would take the stream from itself.
    this.starting ??= this.goOnline(newLink).finally(() => { this.starting = null; });
    return this.starting;
  }

  /** `again`: tried by itself after the connection was lost; when that fails it stays lost. */
  private async goOnline(newLink: boolean, again = false) {
    const before = this.state;
    const n = ++this.attempt;
    clearTimeout(this.retryTimer);
    let told = false;
    this.error = undefined;
    if (!again) this.state = "connecting";
    this.changed();
    try {
      // LiveKit's client loads only for online play: the app starts without it.
      const lk = await this.load();
      const r = await this.deps.live.start(newLink);
      told = true;
      if (n !== this.attempt) return;
      this.available = r.available;
      this.link = fullLink(r.link);
      await this.leave();
      const room = new lk.Room({ adaptiveStream: false, dynacast: false, disconnectOnPageLeave: true });
      this.room = room;
      const mine = (f: () => void) => () => { if (room === this.room) { f(); this.changed(); } };
      const players = () => { this.players = [...room.remoteParticipants.values()].map((p) => ({ id: p.identity, name: p.name || "Player" })); };
      const { RoomEvent } = lk;
      room
        .on(RoomEvent.ParticipantConnected, mine(players))
        .on(RoomEvent.ParticipantDisconnected, mine(players))
        .on(RoomEvent.Reconnecting, mine(() => { if (this.state === "on") this.state = "reconnecting"; }))
        .on(RoomEvent.Reconnected, mine(() => { if (this.state === "reconnecting") this.state = "on"; }))
        .on(RoomEvent.Disconnected, (reason) => { if (room === this.room) this.dropped(reason); });
      await room.connect(r.pass.url, r.pass.token, { autoSubscribe: false });
      if (n !== this.attempt || room !== this.room) { if (room !== this.room) throw new Error("the connection was closed"); return; }
      this.sid = room.localParticipant?.sid;
      this.state = "on";
      this.tries = 0;
      players();
      this.changed();
      await this.publish();
    } catch (e) {
      if (n !== this.attempt) return; // went offline meanwhile
      // The library server did not answer, so nothing changed: a stream that runs goes on.
      const runs = !told && !!this.room;
      if (!runs) await this.leave();
      if (again) { this.lost(); return; }
      this.state = runs ? before : "off";
      // A link nobody sends to helps no one: switched on from here, it goes off again (players' pages keep
      // waiting). Taken over from another device, that device may still be sending: leave it.
      if (told && before === "off") await this.deps.live.stop().catch(() => undefined);
      else if (before === "elsewhere") this.state = "elsewhere";
      else if (before !== "off" && !runs) this.lost();
      // The library server's answers say what to do; anything else comes from LiveKit's connection.
      this.error = e instanceof ApiError || e instanceof OldPage ? e.message : `The stream server could not be reached (${(e as Error).message}).`;
      this.changed();
    }
  }

  /** The connection ended and nobody here asked for it. */
  private dropped(reason?: number) {
    this.room = null;
    this.pub = null;
    this.players = [];
    this.sending = false;
    // While going online or leaving, that step says what comes next.
    if (this.leaving || (this.starting && this.state !== "on")) return;
    const R = this.lk?.DisconnectReason;
    if (reason !== undefined && reason === R?.DUPLICATE_IDENTITY) {
      this.state = "elsewhere";
      this.error = "Another device is sending to the players now.";
    } else if (reason !== undefined && (reason === R?.ROOM_DELETED || reason === R?.PARTICIPANT_REMOVED)) {
      this.state = "off"; // ended from another device
    } else {
      if (this.state !== "lost") this.tries = 0;
      this.lost();
      return;
    }
    this.changed();
  }

  /** Players hear nothing: say so, and keep trying to send again. */
  private lost() {
    this.state = "lost";
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.tryAgain(), RETRY_MS[Math.min(this.tries++, RETRY_MS.length - 1)]);
    this.changed();
  }

  /**
   * Sends again by itself, but only where this device was the last to send: not when the stream was
   * ended or got a new link meanwhile, and not when another device sends.
   */
  private async tryAgain() {
    if (this.state !== "lost" || this.starting) return;
    clearTimeout(this.retryTimer);
    const n = this.attempt;
    let found: "free" | "ended" | "taken";
    try { found = await this.look(); }
    catch { if (n === this.attempt && this.state === "lost") this.lost(); return; } // no network yet
    if (n !== this.attempt || this.state !== "lost" || this.starting) return;
    if (found === "free") {
      this.starting = this.goOnline(false, true).finally(() => { this.starting = null; });
      return;
    }
    this.state = found === "ended" ? "off" : "elsewhere";
    this.error = found === "taken" ? "Another device is sending to the players now." : undefined;
    this.changed();
  }

  /** Who sends now? Looks into the room as a player does: the library server does not know who is in it. */
  private async look(): Promise<"free" | "ended" | "taken"> {
    const v = await this.deps.live.get();
    if (!v.on) return "ended";
    if (fullLink(v.link) !== this.link) return "taken"; // another device made a new link
    const pass = await this.deps.peek(v.link!);
    if (!pass) return "ended";
    const lk = await this.load();
    const room = new lk.Room({ adaptiveStream: false, dynacast: false });
    try {
      await room.connect(pass.url, pass.token, { autoSubscribe: false });
      const gm = [...room.remoteParticipants.values()].find((p) => p.identity === "gm");
      // This device's own lost connection can still be listed for a while: that is not another device.
      return gm && gm.sid !== this.sid ? "taken" : "free";
    } finally {
      await room.disconnect().catch(() => undefined);
    }
  }

  /** The network is back: no need to wait for the next try. */
  networkBack() { if (this.state === "lost") void this.tryAgain(); }

  private async load() {
    if (this.lk) return this.lk;
    try { return (this.lk = await this.deps.livekit()); }
    catch { throw new OldPage("Online play could not be loaded. If moodforge was updated while this page was open, reload the page and go online again (the sound stops until you start the session)."); }
  }

  /** Offline: the link stops working and the players are disconnected. */
  async stop() {
    this.attempt++;
    clearTimeout(this.retryTimer);
    this.error = undefined;
    await this.leave();
    this.state = "off";
    this.changed();
    // Still on its way online: the server must hear "off" after that "on", or the link would stay live.
    await this.starting?.catch(() => undefined);
    await this.leave();
    this.state = "off";
    try {
      await this.deps.live.stop();
    } catch (e) {
      this.error = `The server could not be told: the link may still let players in, but they hear nothing. (${(e as Error).message})`;
    }
    await this.refresh();
  }

  setLevel(v: number) {
    this.level = v;
    try { localStorage.setItem(LEVEL_KEY, String(v)); } catch { /* private mode */ }
    this.engine?.setStreamLevel(v);
    this.changed();
  }

  private async publish() {
    const room = this.room, engine = this.engine, lk = this.lk;
    if (!room || !engine || !lk || this.pub || this.state !== "on") return;
    try {
      // A copy per connection: LiveKit stops what it sent when the connection ends, and a stopped track
      // stays silent. Copies of the engine's track all carry the mix; the engine's own stays untouched.
      const track = engine.streamTrack(this.level).clone();
      track.contentHint = "music";
      const pub = await room.localParticipant.publishTrack(track, {
        name: "moodforge",
        source: lk.Track.Source.Unknown,
        // Music, not speech: 128 kbit/s stereo, no gaps in quiet passages (dtx), no doubled packets (red).
        audioPreset: lk.AudioPresets.musicHighQualityStereo,
        forceStereo: true,
        dtx: false,
        red: false,
        stopMicTrackOnMute: false,
      });
      if (room !== this.room) return;
      this.pub = pub;
      this.sending = true;
    } catch (e) {
      this.error = `The sound could not be sent (${(e as Error).message}).`;
    }
    this.changed();
  }

  private async leave() {
    const room = this.room;
    if (!room) return;
    this.leaving = true;
    try {
      // Disconnecting stops this connection's copy of the stream track (publish makes a new one).
      await room.disconnect();
    } finally {
      this.room = null;
      this.pub = null;
      this.players = [];
      this.sending = false;
      this.leaving = false;
    }
  }
}

function readLevel(): number {
  try {
    const v = Number(localStorage.getItem(LEVEL_KEY));
    return localStorage.getItem(LEVEL_KEY) !== null && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  } catch {
    return 1;
  }
}

export const online = new Online();
if (typeof window !== "undefined") window.addEventListener("online", () => online.networkBack());
