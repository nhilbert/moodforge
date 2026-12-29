// The players' page (online play, docs/architecture.md): /listen/<code>. It asks the library server
// for a listen-only pass, joins the GM's LiveKit room and plays what the GM sends. Nothing of the GM's
// app is loaded here, and nothing about the adventure is shown: no scene names, no spoilers.
//
// The link may be opened before the GM goes online, and the GM may go offline and back: the page keeps
// trying on its own once the player pressed Listen (that press also lets the browser play sound).

import { DisconnectReason, Room, RoomEvent, Track, type RemoteAudioTrack, type RemoteTrack } from "livekit-client";
import type { ListenPass } from "@moodforge/domain";
import "./listen.css";

const NAME_KEY = "moodforge.listen.name";
const VOL_KEY = "moodforge.listen.volume";
const RETRY_MS = 10_000;
const OLD_LINK_MS = 2 * 60_000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const code = location.pathname.split("/").filter(Boolean)[1] ?? "";
const nameEl = $<HTMLInputElement>("name");
const volEl = $<HTMLInputElement>("volume");
const statusEl = $("status");
const statusText = $("status-text");
const meterEl = $("meter");
const unblockEl = $("unblock");

let room: Room | null = null;
let audio: RemoteAudioTrack | null = null;
let wanted = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let meterStop: (() => void) | undefined;
/** Counts connection attempts: Stop, or a newer attempt, ends one that is still on its way. */
let attempt = 0;
/** Since when the server knows no stream for this link: too early, or the GM has made a new link. */
let waitingSince = 0;

nameEl.value = read(NAME_KEY) ?? "";
volEl.value = read(VOL_KEY) ?? "80";
showVolume();

function read(k: string) { try { return localStorage.getItem(k); } catch { return null; } }
function write(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

function status(text: string, kind: "ok" | "wait" | "bad") {
  statusText.textContent = text;
  statusEl.dataset.kind = kind;
}

function showVolume() {
  $("volume-v").textContent = volEl.value;
  audio?.setVolume(+volEl.value / 100);
}

$("join").addEventListener("submit", (e) => {
  e.preventDefault();
  write(NAME_KEY, nameEl.value.trim());
  wanted = true;
  $("join").hidden = true;
  $("player").hidden = false;
  waitingSince = 0;
  $("stop").focus(); // the button that had the focus is gone
  void connect();
});

$("stop").addEventListener("click", () => {
  wanted = false;
  attempt++;
  clearTimeout(retry);
  const rm = room;
  room = null;
  audio = null;
  meterStop?.();
  unblockEl.hidden = true;
  void rm?.disconnect();
  $("player").hidden = true;
  $("join").hidden = false;
  $("go").focus();
});

volEl.addEventListener("input", () => { write(VOL_KEY, volEl.value); showVolume(); });

// The browser may hold the sound back when the GM goes online long after "Listen" was pressed; it lets
// it through only from inside a press.
unblockEl.addEventListener("click", () => { void room?.startAudio().catch(() => undefined); });

/** What the page says once it is connected: listening, waiting, or held back by the browser. */
function connected(rm: Room) {
  const blocked = !!audio && !rm.canPlaybackAudio;
  unblockEl.hidden = !blocked;
  if (blocked) status("The browser holds the sound back.", "bad");
  else if (audio) status("Listening", "ok");
  else status("Connected. Waiting for the GM's sound…", "wait");
}

function later(text: string) {
  status(text, "wait");
  clearTimeout(retry);
  retry = setTimeout(() => { if (wanted) void connect(); }, RETRY_MS);
}

async function connect() {
  if (!wanted || room) return;
  const n = ++attempt;
  const current = () => wanted && n === attempt;
  status("Connecting…", "wait");
  let pass: ListenPass;
  try {
    // The name goes in the body: addresses end up in the logs of the servers on the way.
    const r = await fetch(`/api/listen/${encodeURIComponent(code)}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: nameEl.value.trim() }), cache: "no-store",
    });
    if (!current()) return;
    if (r.status === 404) {
      waitingSince ||= Date.now();
      return later(Date.now() - waitingSince < OLD_LINK_MS ? "Waiting for the GM to go online. This page keeps trying."
        : "Still waiting for the GM to go online. If the GM is online already, this link may be an old one: ask for the current link.");
    }
    waitingSince = 0;
    if (!r.ok) return later(`The server answered ${r.status}. Trying again shortly.`);
    pass = await r.json();
    if (!current()) return;
  } catch {
    if (!current()) return;
    return later("No connection to the server. Trying again shortly.");
  }

  const rm = new Room({ adaptiveStream: false, dynacast: false });
  room = rm;
  rm.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
    if (track.kind !== Track.Kind.Audio || room !== rm) return;
    audio = track as RemoteAudioTrack;
    const el = track.attach();
    el.hidden = true;
    document.body.append(el);
    showVolume();
    startMeter(track.mediaStreamTrack);
    connected(rm);
  })
    .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      track.detach().forEach((el) => el.remove());
      if (track === audio) { audio = null; meterStop?.(); connected(rm); }
    })
    .on(RoomEvent.Reconnecting, () => { if (room === rm) status("Connection dropped, getting it back…", "wait"); })
    .on(RoomEvent.Reconnected, () => { if (room === rm) connected(rm); })
    .on(RoomEvent.AudioPlaybackStatusChanged, () => { if (room === rm) connected(rm); })
    .on(RoomEvent.Disconnected, (reason) => {
      if (room !== rm) return;
      room = null;
      audio = null;
      meterStop?.();
      unblockEl.hidden = true;
      if (!current()) return;
      later(reason === DisconnectReason.ROOM_DELETED ? "The GM ended the stream. This page waits for the next one." : "Connection lost. Trying again shortly.");
    });

  try {
    await rm.connect(pass.url, pass.token, { autoSubscribe: true });
    if (!current()) { await rm.disconnect(); return; }
    // Refused is no failed connection: connected() then offers the button.
    await rm.startAudio().catch(() => undefined);
    if (room === rm) connected(rm);
  } catch {
    if (room === rm) room = null;
    await rm.disconnect();
    if (current()) later("The stream server could not be reached. Trying again shortly.");
  }
}

/** A small bar that moves with the sound, so a player sees at once that it plays (or that it is the volume). */
function startMeter(track: MediaStreamTrack) {
  meterStop?.();
  try {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    ctx.createMediaStreamSource(new MediaStream([track])).connect(an);
    const buf = new Float32Array(an.fftSize);
    let raf = 0;
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const db = 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-6);
      meterEl.style.width = `${Math.max(0, Math.min(100, (db + 60) * (100 / 60)))}%`;
      raf = requestAnimationFrame(tick);
    };
    void ctx.resume().then(tick);
    meterStop = () => { cancelAnimationFrame(raf); void ctx.close(); meterEl.style.width = "0"; meterStop = undefined; };
  } catch {
    // No meter: the sound plays anyway.
  }
}
