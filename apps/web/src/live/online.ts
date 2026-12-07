// Online play (docs/architecture.md, "Online play"): the GM's mix goes to the LiveKit server next to the
// library server, which passes it on to every player who opened the link. One instance for the whole
// app, so the stream keeps running while the GM looks at another tab.
//
// The stream starts when the GM switches Online on and the session's sound runs (the engine exists
// from Start session). Going online on a second device takes the stream over: LiveKit lets one "gm" in.

import type { LocalTrackPublication, Room } from "livekit-client";
import type { AudioEngine } from "../audio/engine";
import { ApiError, at, live } from "../store/server";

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
  | "reconnecting";

export interface Player { id: string; name: string }

const LEVEL_KEY = "moodforge.online.level";

class Online {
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
  private engine: AudioEngine | null = null;
  private pub: LocalTrackPublication | null = null;
  private subs = new Set<() => void>();
  private leaving = false;

  subscribe(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f); }; }
  private changed() { for (const f of this.subs) f(); }

  /** What the server knows: is online play set up, is a link live. Never takes over a stream by itself. */
  async refresh() {
    try {
      const v = await live.get();
      this.available = v.available;
      this.link = fullLink(v.link);
      if (!this.room) this.state = v.on ? "elsewhere" : "off";
    } catch {
      // Server unreachable: keep what is known. A running stream does not need the library server.
    }
    this.changed();
  }

  /** The live screen's engine: from now on there is sound to send. */
  attach(engine: AudioEngine) {
    if (this.engine === engine) return;
    this.engine = engine;
    void this.publish();
  }

  async start(newLink = false) {
    if (this.state === "connecting") return;
    const before = this.state;
    let told = false;
    this.error = undefined;
    this.state = "connecting";
    this.changed();
    try {
      const r = await live.start(newLink);
      told = true;
      this.available = r.available;
      this.link = fullLink(r.link);
      await this.leave();
      // LiveKit's client loads only when the GM goes online: the app starts without it.
      const lk = await import("livekit-client");
      const { RoomEvent, DisconnectReason } = lk;
      this.lk = lk;
      const room = new lk.Room({ adaptiveStream: false, dynacast: false, disconnectOnPageLeave: true });
      this.room = room;
      const players = () => {
        this.players = [...room.remoteParticipants.values()].map((p) => ({ id: p.identity, name: p.name || "Player" }));
        this.changed();
      };
      room
        .on(RoomEvent.ParticipantConnected, players)
        .on(RoomEvent.ParticipantDisconnected, players)
        .on(RoomEvent.Reconnecting, () => { this.state = "reconnecting"; this.changed(); })
        .on(RoomEvent.Reconnected, () => { this.state = "on"; this.changed(); })
        .on(RoomEvent.Disconnected, (reason) => {
          if (room !== this.room) return;
          this.room = null;
          this.pub = null;
          this.players = [];
          this.sending = false;
          if (this.leaving) return;
          // Not asked for: another device went online, the GM went offline elsewhere, or the network is gone.
          this.state = reason === DisconnectReason.DUPLICATE_IDENTITY ? "elsewhere" : reason === DisconnectReason.ROOM_DELETED ? "off" : "elsewhere";
          this.error = reason === DisconnectReason.DUPLICATE_IDENTITY ? "Another device is sending to the players now."
            : reason === DisconnectReason.ROOM_DELETED ? undefined
            : "The connection to the stream server was lost. Players hear nothing until you send again.";
          this.changed();
        });
      await room.connect(r.pass.url, r.pass.token, { autoSubscribe: false });
      this.state = "on";
      players();
      await this.publish();
    } catch (e) {
      await this.leave();
      this.state = "off";
      // A link nobody sends to helps no one: switched on from here, it goes off again (players' pages keep
      // waiting). Taken over from another device, that device may still be sending: leave it.
      if (told && before === "off") await live.stop().catch(() => undefined);
      else if (told) this.state = "elsewhere";
      // The library server's answers say what to do; anything else comes from LiveKit's connection.
      this.error = e instanceof ApiError ? e.message : `The stream server could not be reached (${(e as Error).message}).`;
      this.changed();
    }
  }

  /** Offline: the link stops working and the players are disconnected. */
  async stop() {
    this.error = undefined;
    await this.leave();
    this.state = "off";
    this.changed();
    try {
      await live.stop();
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
      this.pub = await room.localParticipant.publishTrack(track, {
        name: "moodforge",
        source: lk.Track.Source.Unknown,
        // Music, not speech: 128 kbit/s stereo, no gaps in quiet passages (dtx), no doubled packets (red).
        audioPreset: lk.AudioPresets.musicHighQualityStereo,
        forceStereo: true,
        dtx: false,
        red: false,
        stopMicTrackOnMute: false,
      });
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
