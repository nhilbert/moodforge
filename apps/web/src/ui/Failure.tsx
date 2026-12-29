// When the app itself fails: a page that says so instead of an empty one. What plays goes on, so
// Silence stays within reach, by button and by Esc.

import { Component, type ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { LiveController } from "../live/controller";
import * as db from "../store/db";
import { message } from "./Problem";
import { SilenceControl } from "./Silence";

/** Catches what goes wrong while a screen is drawn. `around` draws the page, e.g. with the app bar. */
export class Boundary extends Component<{ c: LiveController; around?: (page: ComponentChildren) => ComponentChildren; children: ComponentChildren }, { err: unknown }> {
  state = { err: null as unknown };
  static getDerivedStateFromError(err: unknown) { return { err: err ?? new Error("unknown") }; }
  componentDidCatch(err: unknown) { console.error(err); }
  render() {
    if (this.state.err === null) return this.props.children;
    const page = <Broken c={this.props.c} err={this.state.err} own={!this.props.around} onBack={() => this.setState({ err: null })} />;
    return this.props.around ? this.props.around(page) : page;
  }
}

function Broken({ c, err, own, onBack }: { c: LiveController; err: unknown; own: boolean; onBack: () => void }) {
  useEffect(() => {
    if (!own) return; // the app still listens
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.repeat && c.t.started) c.silence(); };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [own, c]);
  return (
    <div class="page">
      <h1>This page could not be shown</h1>
      <p>{c.t.started ? "What plays goes on. Reloading stops the sound until you start the session again." : "Your scenes and sounds are stored; nothing is lost."}</p>
      <p class="inl">
        {own && <SilenceControl c={c} onlyWhenStarted />}
        <button class="btn" onClick={onBack}>Try again</button>
        <button class="btn pri" onClick={() => location.reload()}>Reload</button>
      </p>
      <p class="hint">What went wrong: {message(err)}</p>
    </div>
  );
}

/** The stored scenes could not be read at the start. */
export function StartFailed({ err, onRetry }: { err: unknown; onRetry: () => void }) {
  const [sure, setSure] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const wipe = async () => {
    try { await db.destroy(); location.reload(); } catch (e) { setMsg(message(e)); setSure(false); }
  };
  return (
    <div class="page" data-testid="start-failed">
      <h1>moodforge could not open its stored data</h1>
      <p>The browser did not give access to the scenes and sounds stored here. Often it is enough to reload, or to close other tabs with moodforge. In a private window, storage may be switched off: use a normal one. A full disk can be the reason too.</p>
      <p class="inl">
        <button class="btn pri" onClick={() => location.reload()}>Reload</button>
        <button class="btn" onClick={onRetry}>Try again</button>
      </p>
      <p class="hint">What went wrong: {message(err)}</p>
      <div class="danger">
        {sure
          ? <span class="inl"><span>Scenes and files that are only in this browser are lost for good.</span><button class="btn del" onClick={() => void wipe()}>Delete and start new</button><button class="btn" onClick={() => setSure(false)}>Cancel</button></span>
          : <button class="btn del" onClick={() => setSure(true)}>Delete what is stored in this browser…</button>}
        <span class="hint">{msg ?? "If nothing else helps. Scenes and sounds that are on the server come back from there."}</span>
      </div>
    </div>
  );
}

/** Another tab with an older or a newer version of the app stands in the way of the stored data. */
export function DbNotice() {
  const [n, setN] = useState<db.DbNotice | null>(null);
  useEffect(() => { db.onDbNotice(setN); return () => db.onDbNotice(() => undefined); }, []);
  if (!n) return null;
  return (
    <div class="update-note" role="alert">
      <span>{n === "blocked"
        ? <><b>moodforge is open in another tab with an older version.</b> Close that tab: this one goes on by itself.</>
        : <><b>Another tab has updated moodforge.</b> Changes here are no longer stored until you reload.</>}</span>
      {n === "outdated" && <button class="btn pri" onClick={() => location.reload()}>Reload</button>}
    </div>
  );
}

/** The net under everything else: a step that failed without its screen saying so is named here. */
export function Unexpected() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    // Sounds that are stopped before they start, and the like, are no failures.
    const on = (e: PromiseRejectionEvent) => { if (e.reason instanceof Error && e.reason.name !== "AbortError" && e.reason.name !== "NotAllowedError") setMsg(e.reason.message); };
    // A click that threw. What goes wrong in drawing a page has a page of its own (Boundary).
    const thrown = (e: ErrorEvent) => { if (e.error instanceof Error) setMsg(e.error.message); };
    window.addEventListener("unhandledrejection", on);
    window.addEventListener("error", thrown);
    return () => { window.removeEventListener("unhandledrejection", on); window.removeEventListener("error", thrown); };
  }, []);
  if (!msg) return null;
  return (
    <div class="update-note" role="alert">
      <span><b>Something did not work.</b> {msg}</span>
      <button class="lnk" onClick={() => setMsg(null)}>Dismiss</button>
    </div>
  );
}
