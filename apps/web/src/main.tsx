import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import "./ui/style.css";
import { Library } from "./store/library";
import * as db from "./store/db";
import { LiveController } from "./live/controller";
import { LiveScreen } from "./ui/LiveScreen";
import { ScenesScreen } from "./ui/ScenesScreen";
import { PrepScreen } from "./ui/PrepScreen";
import { SettingsScreen } from "./ui/SettingsScreen";
import { LibraryScreen } from "./ui/LibraryScreen";
import { Nav, type Screen } from "./ui/Nav";
import "./ui/prep.css";
import "./ui/app.css";
import "./ui/starlight.css";
import { encodeWav } from "./audio/testtones";
import { ConfirmHost } from "./ui/Confirm";
import { SilenceControl } from "./ui/Silence";
import { overlayOpen, typingIn } from "./ui/keys";
import { fetchLibraryFile, health, type Health } from "./store/server";
import { SceneSync, type SyncStatus } from "./store/sceneSync";
import type { ComponentChildren } from "preact";

const lib = new Library();
const ctrl = new LiveController(lib);
// Files a browser only lists (from scenes synced from another device) are fetched from the server library.
lib.fetcher = fetchLibraryFile;
const sync = new SceneSync(lib);
// Exposed for the browser smoke test and for poking at the engine from devtools.
(window as unknown as { moodforge: unknown }).moodforge = { lib, ctrl, encodeWav };

/** Renders the shared top bar; a screen adds its own actions as children. */
/** The app bar with the screen's own actions; `sub` replaces its second line (session time on the live screen). */
export type NavSlot = (actions?: ComponentChildren, sub?: ComponentChildren) => preact.JSX.Element;

function App() {
  const [setup, setSetup] = useState<db.Setup | null>(null);
  const [screen, setScreen] = useState<Screen | "live">("live");
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [srv, setSrv] = useState<Health | null | undefined>(undefined);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(sync.status);

  useEffect(() => {
    void (async () => {
      await lib.load();
      const s = (await db.setup.get()) ?? { id: "current", name: "My adventure", scenes: [] };
      ctrl.setScenes(s.scenes);
      setSetup(s);
      // A pad filled on the live screen is saved by the controller; keep this copy in step, and the other devices.
      ctrl.onSetupSaved = () => void db.setup.get().then((x) => { if (x) setSetup(x); sync.request(); });
      // What a sync brings from another device is stored and shown like a change made here, without syncing again.
      sync.apply = async (next) => { await db.setup.put(next); ctrl.setScenes(next.scenes); setSetup(next); };
      sync.request(300);
      if (!s.scenes.length) setScreen("prep");
      setPersisted(await db.requestPersistence());
      void lib.measureMissing();
    })();
  }, []);
  // Sync when the app comes to the front or the network returns, and once a minute while it is open.
  useEffect(() => {
    const off = sync.onChange(() => setSyncStatus(sync.status));
    const soon = () => { if (document.visibilityState === "visible") sync.request(200); };
    document.addEventListener("visibilitychange", soon);
    window.addEventListener("online", soon);
    const every = setInterval(soon, 60_000);
    return () => { off(); document.removeEventListener("visibilitychange", soon); window.removeEventListener("online", soon); clearInterval(every); };
  }, []);
  // Off the Play tab, a running session can still be silenced: Esc (as on the live screen) and the button in the bar.
  useEffect(() => {
    if (screen === "live") return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat || !ctrl.t.started || typingIn(e.target) || overlayOpen()) return;
      ctrl.silence();
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [screen]);
  useEffect(() => {
    const go = (e: Event) => setScreen((e as CustomEvent<Screen>).detail);
    window.addEventListener("moodforge:nav", go);
    return () => window.removeEventListener("moodforge:nav", go);
  }, []);
  // The server state in the top bar; checked again whenever a preparation screen opens.
  useEffect(() => { void health().then(setSrv); }, [screen]);

  const save = async (s: db.Setup) => {
    await db.setup.put(s);
    ctrl.setScenes(s.scenes);
    setSetup(s);
    sync.request();
  };

  if (!setup) return null;
  const toLive = () => { setScreen("live"); void ctrl.reloadAmbience(); };
  const loaded = setup.scenes.length ? `${setup.scenes.length} scene${setup.scenes.length === 1 ? "" : "s"} loaded` : "No scenes loaded";
  const nav: NavSlot = (actions, sub) => (
    <Nav screen={screen} title={setup.scenes.length ? setup.name : "moodforge"} sub={sub ?? loaded} srv={srv} sync={syncStatus}
      onNav={(s) => (s === "live" ? toLive() : setScreen(s))}>{screen !== "live" && <SilenceControl c={ctrl} onlyWhenStarted />}{actions}</Nav>
  );
  if (screen === "prep")
    return <PrepScreen lib={lib} setup={setup} save={save} nav={nav} onManual={() => setScreen("setup")} syncNow={() => sync.now()}
      onLive={(sceneId?: string) => { if (sceneId) void ctrl.setScene(sceneId); toLive(); }} />;
  if (screen === "setup") return <ScenesScreen lib={lib} setup={setup} save={save} nav={nav} srv={srv ?? null} />;
  if (screen === "library") return <>{nav()}<LibraryScreen lib={lib} setup={setup} save={save} srv={srv ?? null} /></>;
  if (screen === "settings")
    return <>{nav()}<SettingsScreen lib={lib} setup={setup} save={save} persisted={persisted} onServer={setSrv} ctrl={ctrl} /></>;
  return <LiveScreen c={ctrl} nav={nav} adventureId={setup.adventure_id} online={!!srv} onSetup={() => setScreen("prep")} />;
}

render(<><App /><ConfirmHost /></>, document.getElementById("app")!);

// Keeps a copy of the app for starting without network (built app only; sw.js is made by the build).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { void navigator.serviceWorker.register("/sw.js").catch(() => undefined); });
}
