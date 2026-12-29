// Online play in the app bar: players open a link and hear the session while the table talks on Discord
// (live/online.ts). The button shows whether the stream runs and how many are listening; it opens a sheet
// with the link, who listens, the players' volume and Go online / Go offline. Shown on the live screen,
// and on every other screen while online, so the GM always sees that the players hear the session.

import { useEffect, useState } from "preact/hooks";
import { RadioTower } from "lucide-preact";
import { online } from "../live/online";
import { Sheet } from "./Sheet";

export function OnlineControl({ always = false }: { /** Live screen: also while offline. */ always?: boolean }) {
  const [, force] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => online.subscribe(() => force((n) => n + 1)), []);
  useEffect(() => { if (online.available === undefined) void online.refresh(); }, []);
  const o = online;
  if (!o.available) return null;
  if (!always && o.state === "off") return null;

  const n = o.players.length;
  const tip = o.state === "on" ? (o.sending ? `Online · ${n} listening` : "Online · sound starts with the session")
    : o.state === "connecting" ? "Going online…"
    : o.state === "reconnecting" ? "Online · reconnecting…"
    : o.state === "lost" ? "Stream lost: players hear nothing, trying again"
    : o.state === "elsewhere" ? "Online on another device"
    : "Online play: let players listen";
  return (
    <>
      <button class={`ic online st-${o.state}`} aria-label={`${tip}: online play`} aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(true); void o.refresh(); }}>
        <RadioTower size={19} strokeWidth={1.6} aria-hidden />
        {o.state === "on" && <span class="count" aria-hidden="true">{n}</span>}
        <span class="tip" aria-hidden="true">{tip}</span>
      </button>
      {open && <OnlineSheet close={() => setOpen(false)} />}
    </>
  );
}

/**
 * Before the session starts: the players' link is live, but nothing sends. After a reload in the
 * middle of a session players would hear nothing until the GM thinks of the sheet.
 */
export function OnlineResume() {
  const [, force] = useState(0);
  useEffect(() => online.subscribe(() => force((n) => n + 1)), []);
  if (online.state !== "elsewhere") return null;
  return <p class="keys">The players' link is live, and this device does not send to it. <button class="lnk" onClick={() => void online.start()}>Send from here</button></p>;
}

/** The stream broke off: the GM cannot hear that, so every tab says it until players hear the session again. */
export function OnlineLost() {
  const [, force] = useState(0);
  useEffect(() => online.subscribe(() => force((n) => n + 1)), []);
  const lost = online.state === "lost";
  // The box is always there, so a screen reader announces what appears in it.
  return (
    <div class={lost ? "update-note online-lost" : ""} role="status">
      {lost && (
        <>
          <span><b>Players hear nothing: the stream broke off.</b> Trying to reconnect…</span>
          <button class="btn pri" onClick={() => void online.start()}>Send again</button>
          <button class="lnk" onClick={() => void online.stop()}>Go offline</button>
        </>
      )}
    </div>
  );
}

function OnlineSheet({ close }: { close: () => void }) {
  const [, force] = useState(0);
  const [copied, setCopied] = useState(false);
  const [newAsk, setNewAsk] = useState(false);
  useEffect(() => online.subscribe(() => force((n) => n + 1)), []);
  const o = online;
  const copy = async () => {
    if (!o.link) return;
    try { await navigator.clipboard.writeText(o.link); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* the field can still be copied by hand */ }
  };
  const live = o.state === "on" || o.state === "reconnecting";

  return (
    <Sheet label="Online play" title="Online play" class="online-sheet" onClose={close}>
      {o.state === "lost" && (
        <p class="muted">The connection to the stream server was lost, so players hear nothing. This page keeps trying to
          reconnect; their pages come back by themselves once it does.</p>
      )}
      {!live && o.state !== "elsewhere" && o.state !== "lost" && (
        <p class="muted">Players open a link in their browser and hear what you hear, while you all talk on Discord.
          {o.link ? " The link stays the one you gave them last time." : ""}</p>
      )}
      {o.state === "elsewhere" && (
        <p class="muted">The link is live, but this device is not sending: another device is, or this page was reloaded.
          Sending from here takes over.</p>
      )}

      {o.link && (
        <div class="online-link">
          <input type="text" readOnly value={o.link} aria-label="Link for the players" onFocus={(e) => (e.target as HTMLInputElement).select()} />
          <button class="btn" onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</button>
        </div>
      )}

      {live && (
        <>
          <p class="online-st" role="status">
            <span class={`dot ${o.state === "on" && o.sending ? "ok" : "warn"}`} />
            {o.state === "reconnecting" ? "Connection dropped, getting it back…"
              : !o.sending ? "Online. The players hear the session once you press Start session."
              : o.players.length === 0 ? "Sending. Nobody is listening yet."
              : `Sending to ${o.players.length}: ${o.players.map((p) => p.name).join(", ")}`}
          </p>
          <label class="online-level"><b>Players' volume</b>
            <input type="range" min="0" max="100" value={Math.round(o.level * 100)} aria-label="Players' volume" onInput={(e) => o.setLevel(+(e.target as HTMLInputElement).value / 100)} />
            <span class="v">{Math.round(o.level * 100)}</span>
          </label>
          <p class="muted small">Main changes only what you hear. Silence reaches the players too.</p>
        </>
      )}

      {o.error && <p class="online-err" role="alert">{o.error}</p>}

      <div class="online-acts">
        {o.state === "off" && <button class="btn pri" onClick={() => void o.start()}>Go online</button>}
        {o.state === "connecting" && <button class="btn pri" disabled>Going online…</button>}
        {o.state === "elsewhere" && <button class="btn pri" onClick={() => void o.start()}>Send from here</button>}
        {o.state === "lost" && <button class="btn pri" onClick={() => void o.start()}>Send again</button>}
        {(live || o.state === "elsewhere" || o.state === "lost") && <button class="btn" onClick={() => void o.stop()}>Go offline</button>}
        {o.link && o.state !== "connecting" && (newAsk
          ? <span class="online-new">The old link stops working. <button class="lnk" onClick={() => { setNewAsk(false); void o.start(true); }}>Make a new link</button> <button class="lnk" onClick={() => setNewAsk(false)}>Keep</button></span>
          : <button class="lnk" onClick={() => setNewAsk(true)}>New link…</button>)}
      </div>

      <p class="muted small">Everyone wears headphones: sound from speakers reaches the microphone and Discord sends it on.</p>
    </Sheet>
  );
}
