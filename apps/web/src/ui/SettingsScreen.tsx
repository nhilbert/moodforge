// Settings: the library server (address, token), what the server has configured (keys,
// storage, planner), the monthly credit budget, defaults for new adventures, and this
// browser's own storage. Keys are never entered here: they stay in the server's .env.

import { useEffect, useState } from "preact/hooks";
import type { AdventureSetting } from "@moodforge/domain";
import type { Library } from "../store/library";
import { Problem } from "./Problem";
import type { Setup } from "../store/db";
import { mb } from "../store/errors";
import { EMPTY, setupStore } from "../store/setupStore";
import { dropOldTones, freeUnused, unusedHere } from "../store/space";
import type { Leave } from "./types";
import { buildDemo } from "../store/demo";
import { ApiError, checkServer, health, serverUrl, tagMusicMoods, setServerUrl, setToken, settings as api, token, type Health, type ServerSettings, type Usage } from "../store/server";
import type { SceneSync } from "../store/sceneSync";
import { ask } from "./Confirm";
import { KeptOnServer } from "./KeptOnServer";
import { DraftInput, DraftTextarea } from "./Draft";
import { Fragment } from "preact";
import { FADE_DEFAULTS, FADE_RANGE, type LiveController } from "../live/controller";

interface Props {
  lib: Library;
  setup: Setup;
  persisted: boolean | null;
  /** Ends a running sync before everything here is deleted. */
  stopSync: () => void;
  sync: SceneSync;
  /** The live screen's controller: playback settings of this browser (crossfades). */
  ctrl: LiveController;
  /** Sends the scenes on the live screen to the server before others replace them; false when the GM keeps them. */
  leave: Leave;
}

const fmt = (n: number) => n.toLocaleString("en-US");

type Conn = { state: "idle" | "checking" | "ok" | "offline" | "auth" | "error"; h?: Health; msg?: string };

export function SettingsScreen({ lib, setup, persisted, stopSync, sync, ctrl, leave }: Props) {
  const [url, setUrl] = useState(serverUrl());
  const [tok, setTok] = useState(token());
  const [showTok, setShowTok] = useState(false);
  const [conn, setConn] = useState<Conn>({ state: "idle" });
  const [cfg, setCfg] = useState<ServerSettings | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [cap, setCap] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<{ usage?: number; quota?: number } | null>(null);
  const [freed, setFreed] = useState<string | null>(null);
  const [, force] = useState(0);
  useEffect(() => lib.onChange(() => force((n) => n + 1)), [lib]);

  const check = async () => {
    setConn({ state: "checking" });
    setErr(null);
    const h = await health();
    void checkServer(); // the state in the top bar
    if (!h) {
      setCfg(null);
      setConn({ state: "offline", msg: url ? `Nothing answers at ${url}.` : "Nothing answers at this page's address." });
      return;
    }
    try {
      const [c, u] = await Promise.all([api.get(), api.usage()]);
      setCfg(c);
      setUsage(u);
      setCap(String(c.budget.credits_month));
      setConn({ state: "ok", h });
    } catch (e) {
      setCfg(null);
      setConn({ state: e instanceof ApiError && e.code === "auth" ? "auth" : "error", msg: (e as Error).message });
    }
  };
  useEffect(() => {
    void check();
  }, []);
  // Asked again when files came or went.
  useEffect(() => { void navigator.storage?.estimate?.().then(setEstimate).catch(() => undefined); }, [lib.size, setup, freed]);

  const applyServer = () => { setServerUrl(url); setToken(tok); void check(); };
  const run = async (f: () => Promise<void>) => { setErr(null); try { await f(); } catch (e) { setErr(e); } };
  const saveLength = (k: "normal_s" | "fight_s" | "success_s", secs: number) => run(async () => setCfg(await api.update({ music_lengths: { [k]: secs } })));
  const saveCap = (v: number | null) => run(async () => {
    const c = await api.update({ budget_credits_month: v });
    setCfg(c);
    setCap(String(c.budget.credits_month));
    setUsage(await api.usage());
  });
  const saveDefaults = (p: Partial<AdventureSetting>) => run(async () => setCfg(await api.update({ defaults: p })));

  const demo = () => run(async () => {
    if (!(await leave("the test-tone demo", setBusy))) return;
    setBusy("Rendering test tones… 0%");
    try {
      const d = await buildDemo(lib, (done, total) => setBusy(`Rendering test tones… ${Math.round((100 * done) / total)}%`));
      await setupStore.replace(d);
      if (ctrl.t.started) ctrl.stopNow(); // what plays may be the tones of an earlier demo
      await dropOldTones(lib, d.scenes);
    } finally { setBusy(null); }
  });
  const unused = unusedHere(lib, setup.scenes);
  const free = () => run(async () => {
    if (!(await ask({
      title: `Free ${mb(unused.bytes)}?`,
      body: [`${unused.files.length} sound file${unused.files.length === 1 ? "" : "s"} that the scenes open now do not use ${unused.files.length === 1 ? "is" : "are"} removed from this device. The server library keeps them, and they are fetched again when they are needed.`, "Before a session without network, open its adventure first and wait until its sounds are here."],
      ok: "Free the space",
    }))) return;
    setFreed(null);
    setBusy("Freeing space…");
    try {
      const r = await freeUnused(lib, setup.scenes);
      setFreed(`${mb(r.bytes)} freed.${r.kept ? ` ${r.kept} file${r.kept === 1 ? "" : "s"} stayed: the server library has no copy.` : ""}`);
    } finally { setBusy(null); }
  });
  const clear = () => run(async () => {
    if (!(await ask({ title: "Delete everything stored in this browser?", body: ["All scenes and all sound files in this browser are removed. The library on the server is not touched.", "This cannot be undone."], ok: "Delete all", danger: true }))) return;
    ctrl.stopNow(); // nothing keeps sounding from files that are about to be deleted
    stopSync();
    await lib.clear();
    await setupStore.replace(EMPTY);
  });

  const s = cfg?.server;
  const d = cfg?.defaults;
  // The server's BUDGET_CREDITS_MONTH is a ceiling: the cap can be set lower, never higher or off.
  const ceiling = cfg?.budget.env_credits_month ?? 0;
  const capNum = Number(cap);
  const capProblem = cap.trim() === "" || !Number.isInteger(capNum) || capNum < 0 ? "Enter a whole number of credits, 0 or more."
    : ceiling && capNum === 0 ? `The server allows at most ${fmt(ceiling)} credits per month; "no cap" is not possible.`
    : ceiling && capNum > ceiling ? `The server allows at most ${fmt(ceiling)} credits per month.`
    : "";
  const left = usage && usage.cap ? Math.max(0, usage.cap - usage.spent - usage.reserved) : null;

  return (
    <div class="page settings">
      <h1>Settings</h1>
      <Problem err={err} onDismiss={() => setErr(null)} />

      <section class="card" data-tour="server">
        <h2>Library server</h2>
        <p class="hint">Planning, generation and the shared library run on the server. Sounds you play are copied into this browser first, so play never waits for the network.</p>
        <dl class="form">
          <dt><label for="srv-url">Address</label></dt>
          <dd>
            <input id="srv-url" type="url" placeholder={`same as this page (${location.origin})`} value={url}
              onInput={(e) => setUrl((e.target as HTMLInputElement).value)} />
            <span class="hint">Leave empty when the server also serves this app (moodforge.nhilbert.de, or npm run dev with npm run server).</span>
          </dd>
          <dt><label for="srv-tok">Token</label></dt>
          <dd>
            <span class="inl">
              <input id="srv-tok" {...{ type: showTok ? "text" : "password" } as { type: "text" }} autocomplete="off" value={tok} placeholder="MOODFORGE_TOKEN from the server's .env"
                onInput={(e) => setTok((e.target as HTMLInputElement).value)} />
              <button class="btn" onClick={() => setShowTok(!showTok)}>{showTok ? "Hide" : "Show"}</button>
            </span>
            <span class="hint">Stored in this browser only. Needed when the server is not on this computer.</span>
          </dd>
          <dt />
          <dd class="inl">
            <button class="btn pri" onClick={applyServer} disabled={conn.state === "checking"}>Save and check</button>
            <ConnState c={conn} />
          </dd>
        </dl>
      </section>

      {s && (
        <section class="card">
          <h2>On the server</h2>
          <p class="hint">Keys are set in the server's <code>.env</code> and never leave it. Change them there and restart the server.</p>
          <dl class="form status">
            <dt>Sound generation</dt>
            <dd><Dot ok={s.elevenlabs.key} />{s.elevenlabs.key ? `ElevenLabs key set · ${s.elevenlabs.music_model}, ${s.elevenlabs.sfx_model}` : <>Off: no <code>ELEVENLABS_API_KEY</code>. Only sounds already in the library can be used.</>}</dd>
            <dt>Adventure planner</dt>
            <dd><Dot ok={s.anthropic.planner !== "none"} />{s.anthropic.planner === "anthropic" ? `Anthropic key set · ${s.anthropic.model}, effort ${s.anthropic.effort}`
              : s.anthropic.planner === "recorded" ? "Replays a recorded plan (free, for trying the screens)"
              : <>Off: no <code>ANTHROPIC_API_KEY</code>. Scenes can still be built by hand.</>}</dd>
            <dt>Library storage</dt>
            <dd><Dot ok />{s.storage.kind === "s3" ? `Amazon S3 · ${s.storage.where}` : "Files on the server's disk"}</dd>
            {s.backup && (
              <>
                <dt>Library backup</dt>
                <dd><Dot ok={!s.backup.late && !s.backup.last_error} />{s.backup.off ? "Off: this index was restored only to try it out"
                  : s.backup.last_at ? `Last copy of the index ${new Date(s.backup.last_at).toLocaleString()}` : "No copy of the index yet"}
                  {s.backup.last_error && <span class="err-text"> · {s.backup.last_error}</span>}</dd>
              </>
            )}
            {s.queue && (s.queue.problems.length > 0 || s.queue.unstored > 0) && (
              <>
                <dt>Generation waits</dt>
                <dd><Dot ok={false} />{s.queue.problems.join(" ")}{s.queue.unstored ? ` ${s.queue.unstored} finished take${s.queue.unstored === 1 ? " is" : "s are"} kept on the server until ${s.queue.unstored === 1 ? "it" : "they"} can be stored.` : ""}</dd>
              </>
            )}
            <dt>Cost estimate</dt>
            <dd>{fmt(s.rates.music_per_min)} credits per minute of music (estimate), {s.rates.sfx_per_s} per second of sound</dd>
          </dl>
        </section>
      )}

      {s && s.anthropic.planner !== "none" && <MoodTags lib={lib} />}

      {cfg && usage && (
        <section class="card">
          <h2>Budget</h2>
          <p class="hint">A request that would go over the monthly cap is refused, and queued jobs are held back once it is reached. Reused library sounds cost nothing.</p>
          <div class="meter">
            <div class="mbar"><i style={{ width: `${usage.cap ? Math.min(100, (100 * (usage.spent + usage.reserved)) / usage.cap) : 0}%` }} /></div>
            <span><b>{fmt(usage.spent)}</b> credits used in {usage.month}{usage.reserved ? `, ${fmt(usage.reserved)} reserved for running jobs` : ""}
              {left !== null ? <> · <b>{fmt(left)}</b> left</> : " · no cap"}</span>
            {!!usage.unclear && <span class="hint">{fmt(usage.unclear)} of them for {usage.unclear_jobs} take{usage.unclear_jobs === 1 ? "" : "s"} that never arrived: ElevenLabs may have charged them, so they count.</span>}
          </div>
          <dl class="form">
            <dt><label for="cap">Monthly cap</label></dt>
            <dd class="inl">
              <input id="cap" type="number" min={ceiling ? 1 : 0} max={ceiling || undefined} step="1000" value={cap} aria-describedby="cap-note"
                aria-invalid={!!capProblem} onInput={(e) => setCap((e.target as HTMLInputElement).value)} />
              <span id="cap-note">{ceiling ? `credits (at most ${fmt(ceiling)}, the server's limit)` : "credits (0 = no cap)"}</span>
              <button class="btn" disabled={!!capProblem || Number(cap) === cfg.budget.credits_month} onClick={() => void saveCap(Number(cap))}>Save</button>
              {cfg.budget.source === "app"
                ? <button class="lnk" onClick={() => void saveCap(null)}>Use the server's value ({cfg.budget.env_credits_month ? fmt(cfg.budget.env_credits_month) : "no cap"})</button>
                : <span class="hint">from the server's .env</span>}
              {capProblem && cap !== "" && <span class="err-text" role="alert">{capProblem}</span>}
            </dd>
            {usage.planner && (
              <>
                <dt>Planner (Claude)</dt>
                <dd>about <b>${usage.planner.spent_usd.toFixed(2)}</b> in {usage.month}
                  {usage.planner.cap_usd ? ` of $${usage.planner.cap_usd} (the server's limit)` : <span class="hint"> · no limit; set PLANNER_BUDGET_USD_MONTH on the server</span>}</dd>
              </>
            )}
          </dl>
        </section>
      )}

      {cfg && (
        <section class="card">
          <h2>Music length</h2>
          <p class="hint">Length of one generated take, per state. Longer takes repeat less at the table but cost more: music is billed by the minute. The fight opener stays a 15 s crescendo. Applies to music generated from now on.</p>
          <dl class="form">
            {([["normal_s", "Normal"], ["fight_s", "Fight"], ["success_s", "Success"]] as const).map(([k, label]) => (
              <LengthRow key={k} id={`len-${k}`} label={label} secs={cfg.music_lengths[k]} min={cfg.music_lengths.min_s} max={cfg.music_lengths.max_s}
                perMin={cfg.server.rates.music_per_min} onSave={(v) => void saveLength(k, v)} />
            ))}
          </dl>
        </section>
      )}

      {d && (
        <section class="card">
          <h2>New adventures start with</h2>
          <p class="hint">Each adventure keeps its own copy; change it there for one adventure.</p>
          <dl class="form">
            <dt><label for="dv">Vocals</label></dt>
            <dd>
              <select id="dv" value={d.vocals_default} onChange={(e) => void saveDefaults({ vocals_default: (e.target as HTMLSelectElement).value as AdventureSetting["vocals_default"] })}>
                <option value="none">Instrumental</option>
                <option value="wordless">Wordless choir allowed</option>
                <option value="lyrics">Sung lyrics allowed</option>
              </select>
            </dd>
            <dt><label for="dw">Campaign or world</label></dt>
            <dd><DraftInput id="dw" type="text" value={d.name} placeholder="e.g. Eriador" onCommit={(v) => void saveDefaults({ name: v })} /></dd>
            <dt><label for="ds">How it should sound</label></dt>
            <dd><DraftTextarea id="ds" rows={3} value={d.sound} placeholder="e.g. northern, sparse, old. Acoustic instruments only."
              onCommit={(v) => void saveDefaults({ sound: v })} /></dd>
            <dt>Library</dt>
            <dd><label class="chk"><input type="checkbox" checked={d.reuse_library} onChange={(e) => void saveDefaults({ reuse_library: (e.target as HTMLInputElement).checked })} /> Reuse matching sounds from the library first</label></dd>
            <dt>Ambience</dt>
            <dd><label class="chk"><input type="checkbox" checked={d.literal_only} onChange={(e) => void saveDefaults({ literal_only: (e.target as HTMLInputElement).checked })} /> Only what the text describes (no guesses)</label></dd>
          </dl>
        </section>
      )}

      {cfg && <KeptOnServer sync={sync} ctrl={ctrl} openId={setup.adventure_id} />}

      <section class="card">
        <h2>Crossfades</h2>
        <p class="hint">How long music overlaps when the live screen changes it. Longer is smoother; the next track starts that long before the current one's sound ends. Stored in this browser; applies at once.</p>
        <dl class="form">
          {([["track", "Track to track", "When one track ends and the next begins, after Skip and for a new take."],
             ["state", "State change", "Normal, Fight and Success; the fight opener still starts at once."]] as const).map(([k, label, note]) => {
            const [lo, hi] = FADE_RANGE[k];
            const v = ctrl.fade(k);
            return (
              <Fragment key={k}>
                <dt><label for={`fade-${k}`}>{label}</label></dt>
                <dd class="inl">
                  <input id={`fade-${k}`} type="range" min={lo} max={hi} step="0.5" value={v} style={{ width: "12em" }}
                    onInput={(e) => { ctrl.setFade(k, +(e.target as HTMLInputElement).value); force((n) => n + 1); }} />
                  <b>{v} s</b>
                  {v !== FADE_DEFAULTS[k] && <button class="lnk" onClick={() => { ctrl.setFade(k, FADE_DEFAULTS[k]); force((n) => n + 1); }}>back to {FADE_DEFAULTS[k]} s</button>}
                  <span class="hint">{note}</span>
                </dd>
              </Fragment>
            );
          })}
        </dl>
      </section>

      <section class="card">
        <h2>This browser</h2>
        <dl class="form status">
          <dt>Stored here</dt>
          <dd>{lib.size} sound files{estimate?.usage !== undefined ? ` · ${mb(estimate.usage)} used` : ""}{estimate?.quota ? ` of ${mb(estimate.quota)} available` : ""}</dd>
          {unused.bytes > 0 && (<>
            <dt>Not needed now</dt>
            <dd class="inl"><button class="btn" onClick={() => void free()} disabled={!!busy}>Free {mb(unused.bytes)}</button><span class="hint">Files the scenes open now do not use. The server library keeps them.</span></dd>
          </>)}
          {freed && <><dt /><dd><span class="hint" role="status">{freed}</span></dd></>}
          <dt>Kept safe</dt>
          <dd><Dot ok={!!persisted} warn={!persisted} />{persisted === null ? "unknown" : persisted ? "yes, the browser will not delete these files on its own" : "no: the browser may delete files when the disk runs low. Bookmarking or installing the app usually helps."}</dd>
          <dt>Test material</dt>
          <dd class="inl"><button class="btn" data-tour="demo" onClick={() => void demo()} disabled={!!busy}>Build test-tone demo</button><span class="hint">{busy ?? "Three scenes of synthetic tones, to try the live screen without any files."}</span></dd>
        </dl>
        <div class="danger">
          <button class="btn del" onClick={() => void clear()} disabled={!!busy}>Delete everything in this browser</button>
          <span class="hint">Scenes and sound files stored here. The library on the server stays.</span>
        </div>
      </section>
    </div>
  );
}

function Dot({ ok, warn }: { ok: boolean; warn?: boolean }) {
  return <span class={`sdot ${ok ? "ok" : warn ? "warn" : "off"}`} aria-hidden />;
}

function ConnState({ c }: { c: Conn }) {
  if (c.state === "idle" || c.state === "checking") return c.state === "idle" ? null : <span class="hint">Checking…</span>;
  if (c.state === "ok")
    return <span class="ok-text"><Dot ok />Connected{c.h?.auth ? " with token" : ""}</span>;
  return <span class="err-text" role="alert"><Dot ok={false} />{c.msg}{c.state === "offline" ? " Is the server running (npm run server), and is the address right?" : ""}</span>;
}

/** One music length, typed as m:ss or seconds; saved when it changes and is in range. */
function LengthRow({ id, label, secs, min, max, perMin, onSave }: { id: string; label: string; secs: number; min: number; max: number; perMin: number; onSave: (s: number) => void }) {
  const show = (v: number) => `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`;
  const [text, setText] = useState(show(secs));
  useEffect(() => setText(show(secs)), [secs]);
  const parse = (t: string): number | null => {
    const m = t.trim().match(/^(\d+):([0-5]?\d)$/);
    const v = m ? +m[1] * 60 + +m[2] : /^\d+$/.test(t.trim()) ? +t.trim() : NaN;
    return Number.isFinite(v) ? v : null;
  };
  const v = parse(text);
  const ok = v !== null && v >= min && v <= max;
  return (
    <>
      <dt><label for={id}>{label}</label></dt>
      <dd class="inl">
        <input id={id} type="text" inputMode="numeric" value={text} style={{ width: "5.5em" }} aria-invalid={!ok}
          onInput={(e) => setText((e.target as HTMLInputElement).value)}
          onChange={() => { if (ok && v !== secs) onSave(v!); }} />
        <span>min:s</span>
        <span class="hint">{ok ? `≈ ${Math.round((v! / 60) * perMin).toLocaleString("en")} credits per take` : `between ${show(min)} and ${show(max)}`}</span>
      </dd>
    </>
  );
}

/** Mood tags for music made before tracks carried one (the live screen ranks music by mood). */
function MoodTags({ lib }: { lib: Library }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>("");
  const [err, setErr] = useState<unknown>(null);
  const missing = lib.all().filter((a) => (a.kind === "music" || a.kind === "stinger") && a.status === "active" && !a.moods?.length).length;
  const run = async () => {
    setBusy(true); setErr(null); setDone("");
    try {
      const r = await tagMusicMoods(lib);
      setDone(`Tagged ${r.server} in the server library and ${r.local} in this browser.${r.problem ? ` ${r.problem}` : r.left ? ` ${r.left} could not be judged; set them by hand under Labels in the Library.` : ""}`);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <section class="card">
      <h2>Mood tags</h2>
      <p class="hint">In play, music is picked by mood, and a track only counts for a mood it is tagged with. Claude reads each untagged track's prompt and gives it one mood. Tracks that have a mood keep it.</p>
      <div class="inl">
        <button class="btn pri" disabled={busy} onClick={() => void run()}>{busy ? "Tagging…" : "Tag music without a mood"}</button>
        <span class="muted">{missing ? `${missing} track${missing === 1 ? "" : "s"} in this browser without a mood` : "Every track in this browser has a mood"}</span>
      </div>
      {done && <p class="hint">{done}</p>}
      <Problem err={err} onDismiss={() => setErr(null)} />
    </section>
  );
}
