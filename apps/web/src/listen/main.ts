// The players' page (online play, docs/architecture.md): /listen/<code>. It asks the library server
// for a listen-only pass, joins the GM's LiveKit room and plays what the GM sends. Nothing of the GM's
// app is loaded here, and nothing about the adventure is shown: no scene names, no spoilers.
//
// The link may be opened before the GM goes online, and the GM may go offline and back: the page keeps
// trying on its own once the player pressed Listen (that press also lets the browser play sound).

import { DisconnectReason, Room, RoomEvent, Track, type RemoteAudioTrack, type RemoteTrack } from "livekit-client";
import "./listen.css";

const NAME_KEY = "moodforge.listen.name";
const VOL_KEY = "moodforge.listen.volume";
const RETRY_MS = 10_000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const code = location.pathname.split("/").filter(Boolean)[1] ?? "";
const nameEl = $<HTMLInputElement>("name");
const volEl = $<HTMLInputElement>("volume");
const statusEl = $("status");
const statusText = $("status-text");
const meterEl = $("meter");

let room: Room | null = null;
let audio: RemoteAudioTrack | null = null;
let wanted = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let meterStop: (() => void) | undefined;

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
  void connect();
});

$("stop").addEventListener("click", () => {
  wanted = false;
  clearTimeout(retry);
  void room?.disconnect();
  $("player").hidden = true;
  $("join").hidden = false;
});

volEl.addEventListener("input", () => { write(VOL_KEY, volEl.value); showVolume(); });

function later(text: string) {
  status(text, "wait");
  clearTimeout(retry);
  retry = setTimeout(() => { if (wanted) void connect(); }, RETRY_MS);
}

async function connect() {
  if (!wanted || room) return;
  status("Connecting…", "wait");
  let pass: { url: string; token: string };
  try {
    const r = await fetch(`/api/listen/${encodeURIComponent(code)}?name=${encodeURIComponent(nameEl.value.trim())}`, { cache: "no-store" });
    if (r.status === 404) return later("Waiting for the GM to go online. This page keeps trying.");
    if (!r.ok) return later(`The server answered ${r.status}. Trying again shortly.`);
    pass = await r.json();
  } catch {
    return later("No connection to the server. Trying again shortly.");
  }

  const rm = new Room({ adaptiveStream: false, dynacast: false });
  room = rm;
  rm.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
    if (track.kind !== Track.Kind.Audio) return;
    audio = track as RemoteAudioTrack;
    const el = track.attach();
    el.hidden = true;
    document.body.append(el);
    showVolume();
    startMeter(track.mediaStreamTrack);
    status("Listening", "ok");
  })
    .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
      track.detach().forEach((el) => el.remove());
      if (track === audio) { audio = null; meterStop?.(); status("Connected. Waiting for the GM's sound…", "wait"); }
    })
    .on(RoomEvent.Reconnecting, () => status("Connection dropped, getting it back…", "wait"))
    .on(RoomEvent.Reconnected, () => status(audio ? "Listening" : "Connected. Waiting for the GM's sound…", audio ? "ok" : "wait"))
    .on(RoomEvent.AudioPlaybackStatusChanged, () => {
      if (!rm.canPlaybackAudio) status("The browser holds the sound back: press Stop listening, then Listen.", "bad");
    })
    .on(RoomEvent.Disconnected, (reason) => {
      if (room !== rm) return;
      room = null;
      audio = null;
      meterStop?.();
      if (!wanted) return;
      later(reason === DisconnectReason.ROOM_DELETED ? "The GM ended the stream. This page waits for the next one." : "Connection lost. Trying again shortly.");
    });

  try {
    await rm.connect(pass.url, pass.token, { autoSubscribe: true });
    await rm.startAudio();
    if (!audio) status("Connected. Waiting for the GM's sound…", "wait");
  } catch {
    room = null;
    await rm.disconnect();
    later("The stream server could not be reached. Trying again shortly.");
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
