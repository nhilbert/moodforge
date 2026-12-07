// Online play (docs/architecture.md, "Online play"): the GM's browser sends its mix to a LiveKit server
// next to this one, and players listen on /listen/<code>. This server sends no audio. It keeps the
// session's code, hands out passes (LiveKit access tokens signed with LiveKit's key: the GM's pass can
// only send, a player's can only listen) and closes the room when the GM goes offline.

import { createHmac, randomBytes } from "node:crypto";
import type { Db } from "./db";

export interface LiveKitConfig {
  /** Address browsers connect to (wss://moodforge.nhilbert.de; locally ws://localhost:7880). */
  url: string;
  /** Address this server reaches LiveKit's API at (inside Docker http://livekit:7880). */
  apiUrl: string;
  apiKey: string;
  apiSecret: string;
}

/** What is stored: the code stays the same until the GM asks for a new link, so a shared link keeps working. */
interface Stored { code: string; on: boolean }

export interface LiveView {
  /** LiveKit is configured on this server. */
  available: boolean;
  on: boolean;
  /** Path of the players' page, e.g. /listen/k3m9x2qp7a4d. */
  link?: string;
}

export interface Pass { url: string; token: string; room: string; identity: string }

/** A link that is not live: unknown code, or the GM is offline. Players see the same either way. */
export class NotLive extends Error {}
export class LiveOff extends Error {}

// No 0/o, 1/l/i: a code read out over voice chat is typed without mistakes.
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const CODE_LEN = 12; // about 59 bits: not guessable
const GM_TTL_S = 12 * 3600;
const PLAYER_TTL_S = 12 * 3600;
const KEY = "live_session";

export function newCode(len = CODE_LEN): string {
  const out: string[] = [];
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b < 248 && out.length < len) out.push(ALPHABET[b % ALPHABET.length]); // 248 = 8 × 31: no bias
    }
  }
  return out.join("");
}

export const isCode = (s: string) => s.length === CODE_LEN && [...s].every((ch) => ALPHABET.includes(ch));

/** Grants of a LiveKit access token (the "video" claim). */
interface Grant {
  room?: string;
  roomJoin?: boolean;
  roomCreate?: boolean;
  canPublish?: boolean;
  canSubscribe?: boolean;
  canPublishData?: boolean;
  canUpdateOwnMetadata?: boolean;
}

/** A LiveKit access token: a JWT signed with HS256 and the API secret. */
export function accessToken(cfg: Pick<LiveKitConfig, "apiKey" | "apiSecret">, claims: { identity?: string; name?: string; grant: Grant; ttlS: number }, nowS = Math.floor(Date.now() / 1000)): string {
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = {
    iss: cfg.apiKey,
    ...(claims.identity ? { sub: claims.identity } : {}),
    ...(claims.name ? { name: claims.name } : {}),
    nbf: nowS - 10,
    exp: nowS + claims.ttlS,
    video: claims.grant,
  };
  const head = `${part({ alg: "HS256", typ: "JWT" })}.${part(body)}`;
  return `${head}.${createHmac("sha256", cfg.apiSecret).update(head).digest("base64url")}`;
}

/** LIVEKIT_KEYS holds one "key: secret" pair, the LiveKit server's own format, so both read one setting. */
export function parseKeys(v: string): { apiKey: string; apiSecret: string } | undefined {
  const m = /^\s*([^:\s]+)\s*:\s*(\S+)\s*$/.exec(v);
  return m ? { apiKey: m[1], apiSecret: m[2] } : undefined;
}

/** A player's name as the GM sees it: printable, short, or "Player". */
export function playerName(v: string | null | undefined): string {
  const s = (v ?? "").replace(/\s+/g, " ").replace(/[\p{C}]/gu, "").trim().slice(0, 32);
  return s || "Player";
}

export class LiveService {
  constructor(
    private readonly db: Db,
    private readonly cfg: LiveKitConfig | undefined,
    private readonly log: (m: string) => void = () => undefined,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private get stored(): Stored | undefined { return this.db.setting<Stored>(KEY); }
  private room(code: string) { return `moodforge-${code}`; }

  view(): LiveView {
    const s = this.stored;
    return { available: !!this.cfg, on: !!this.cfg && !!s?.on, link: s ? `/listen/${s.code}` : undefined };
  }

  /**
   * The GM goes online: the link stays the one from before (players may have it already) unless a new
   * one is asked for; then the old room is closed, so whoever had the old link is out.
   */
  async start(newLink = false): Promise<LiveView & { pass: Pass }> {
    const cfg = this.need();
    const old = this.stored;
    const code = !old || newLink ? newCode() : old.code;
    if (old && old.code !== code) await this.closeRoom(old.code);
    this.db.putSetting(KEY, { code, on: true } satisfies Stored);
    const room = this.room(code);
    // One identity: a second device going online takes the place of the first (LiveKit drops the older one).
    // Who else is in the room reaches every participant (LiveKit sends participant updates without checking
    // canSubscribe), so the GM's sheet lists the players with a pass that can only send.
    const token = accessToken(cfg, { identity: "gm", name: "GM", ttlS: GM_TTL_S, grant: { room, roomJoin: true, canPublish: true, canSubscribe: false, canPublishData: false } });
    return { ...this.view(), pass: { url: cfg.url, token, room, identity: "gm" } };
  }

  /** The GM goes offline: the link stops working and everyone listening is disconnected. */
  async stop(): Promise<LiveView> {
    const s = this.stored;
    if (s) {
      this.db.putSetting(KEY, { ...s, on: false } satisfies Stored);
      if (this.cfg) await this.closeRoom(s.code);
    }
    return this.view();
  }

  /** A player's pass: listen only, only while the GM is online with this code. */
  listen(code: string, name?: string | null): Pass {
    const cfg = this.cfg;
    const s = this.stored;
    if (!cfg || !s?.on || s.code !== code) throw new NotLive("This link is not live right now.");
    const room = this.room(code);
    const identity = `player-${newCode(8)}`;
    const token = accessToken(cfg, { identity, name: playerName(name), ttlS: PLAYER_TTL_S, grant: { room, roomJoin: true, canPublish: false, canSubscribe: true, canPublishData: false, canUpdateOwnMetadata: false } });
    return { url: cfg.url, token, room, identity };
  }

  private need(): LiveKitConfig {
    if (!this.cfg) throw new LiveOff("Online play is off on the server: LIVEKIT_URL and LIVEKIT_KEYS are not set.");
    return this.cfg;
  }

  /** Ends the room for everyone in it. A room that does not exist (nobody joined) is not an error. */
  private async closeRoom(code: string) {
    const cfg = this.cfg;
    if (!cfg) return;
    const token = accessToken(cfg, { ttlS: 60, grant: { roomCreate: true } });
    try {
      const r = await this.fetcher(`${cfg.apiUrl}/twirp/livekit.RoomService/DeleteRoom`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ room: this.room(code) }),
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok && r.status !== 404) this.log(`live: closing the room answered ${r.status}`);
    } catch (e) {
      // The link is off already: a player who stays connected hears nothing once the GM's browser leaves.
      this.log(`live: LiveKit could not be reached to close the room (${(e as Error).message})`);
    }
  }
}
