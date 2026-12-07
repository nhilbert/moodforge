import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import "./ui/style.css";
import { Library } from "./store/library";
import * as db from "./store/db";
import { LiveController } from "./live/controller";
import { LiveScreen } from "./ui/LiveScreen";
import { mutateStored, ScenesScreen } from "./ui/ScenesScreen";
import { leaveScenes } from "./ui/leave";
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
import { OnlineControl } from "./ui/Online";
import { HelpScreen } from "./ui/HelpScreen";
import { Tour, tourSeen } from "./ui/Tour";
import { pageFor } from "./help/pages";
import { TOUR } from "./help/tour";
import { online } from "./live/online";
import { overlayOpen, typingIn } from "./ui/keys";
import { fetchLibraryFile, health, type Health } from "./store/server";
import { SceneSync, type SyncStatus } from "./store/sceneSync";
import type { ComponentChildren } from "preact";

const lib = new Library();
const ctrl = new LiveController(lib);
// Online play sends the session's sound once there is some: the engine exists from Start session.
ctrl.subscribe(() => { if (ctrl.engineRef) online.attach(ctrl.engineRef); });
// Files a browser only lists (from scenes synced from another device) are fetched from the server library.
lib.fetcher = fetchLibraryFile;
const sync = new SceneSync(lib);
/** Before other scenes replace the ones on the live screen: those are sent to the server first (ui/leave.ts). */
export type Leave = (opening: string, busy?: (text: string | null) => void) => Promise<boolean>;
const leave: Leave = (opening, busy) => leaveScenes(sync, lib, opening, busy);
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
  const [helpPage, setHelpPage] = useState("start");
  const [helpFrom, setHelpFrom] = useState<Screen>("live");
  /** The tour runs; it returns to the tab it was started on. */
  const [tourFrom, setTourFrom] = useState<Screen | null>(null);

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
      // Scenes built by hand are kept on the server under an id of their own, given with their first scene.
      sync.claim = (id) => mutateStored(s, save, (x) => { if (!x.adventure_id && x.scenes.length) { x.adventure_id = id; x.by_hand = true; } });
      sync.request(300);
      if (!s.scenes.length) setScreen("prep");
      // The first start shows the tour (once; Help has it again).
      if (!tourSeen()) setTimeout(() => window.dispatchEvent(new Event("moodforge:tour")), 400);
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
  // Help from anywhere with ? (Shift+ß or Shift+/ depending on the keyboard), unless typing or a sheet is open.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || typingIn(e.target) || overlayOpen()) return;
      e.preventDefault();
      openHelp();
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  });
  useEffect(() => {
    const t = () => setTourFrom((cur) => cur ?? screenRef.current);
    window.addEventListener("moodforge:tour", t);
    return () => window.removeEventListener("moodforge:tour", t);
  }, []);
  const screenRef = useRef<Screen>(screen);
  screenRef.current = screen;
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
  /** Help opens on the page about the tab it is opened from. */
  function openHelp() {
    if (screenRef.current === "help") return;
    setHelpFrom(screenRef.current);
    setHelpPage(pageFor(screenRef.current));
    setScreen("help");
  }
  const go = (s: Screen) => (s === "live" ? toLive() : s === "help" ? openHelp() : setScreen(s));
  const tour = tourFrom && <Tour steps={TOUR} onNav={go} onClose={() => { const back = tourFrom; setTourFrom(null); go(back); }} />;
  const loaded = setup.scenes.length ? `${setup.scenes.length} scene${setup.scenes.length === 1 ? "" : "s"} loaded` : "No scenes loaded";
  const nav: NavSlot = (actions, sub) => (
    <Nav screen={screen} title={setup.scenes.length ? setup.name : "moodforge"} sub={sub ?? loaded} srv={srv} sync={syncStatus}
      onNav={go}><OnlineControl always={screen === "live"} />{screen !== "live" && <SilenceControl c={ctrl} onlyWhenStarted />}{actions}</Nav>
  );
  // An arrow function, not a declaration: it keeps setup known as loaded.
  const view = () => {
    if (screen === "help") return <HelpScreen nav={nav} page={helpPage} setPage={setHelpPage} from={helpFrom} onBack={() => go(helpFrom)} />;
    if (screen === "prep")
      return <PrepScreen lib={lib} setup={setup} save={save} nav={nav} onManual={() => setScreen("setup")} syncNow={() => sync.now()} leave={leave}
        onLive={(sceneId?: string) => { if (sceneId) void ctrl.setScene(sceneId); toLive(); }} />;
    if (screen === "setup") return <ScenesScreen lib={lib} setup={setup} save={save} nav={nav} srv={srv ?? null} leave={leave} syncNow={() => sync.now()} />;
    if (screen === "library") return <>{nav()}<LibraryScreen lib={lib} setup={setup} save={save} srv={srv ?? null} /></>;
    if (screen === "settings")
      return <>{nav()}<SettingsScreen lib={lib} setup={setup} save={save} persisted={persisted} onServer={setSrv} ctrl={ctrl} leave={leave} /></>;
    return <LiveScreen c={ctrl} nav={nav} adventureId={db.planId(setup)} online={!!srv} onSetup={() => setScreen("prep")} />;
  };
  return <>{view()}{tour}</>;
}

/**
 * "A new version is ready": shown in a page that was open while the app was deployed. The page keeps
 * running the version it started with, and until 2026-12 nothing said so. Nothing reloads on its
 * own: at the table a reload stops the sound until the session is started again.
 */
function UpdateNotice() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const on = () => setReady(true);
    window.addEventListener("moodforge:update", on);
    return () => window.removeEventListener("moodforge:update", on);
  }, []);
  if (!ready) return null;
  return (
    <div class="update-note" role="status">
      <span><b>A new version of moodforge is ready.</b>{ctrl.t.started ? " Reloading stops the sound until you start the session again." : ""}</span>
      <button class="btn pri" onClick={() => location.reload()}>Reload</button>
      <button class="lnk" onClick={() => setReady(false)}>Later</button>
    </div>
  );
}

render(<><App /><UpdateNotice /><ConfirmHost /></>, document.getElementById("app")!);

// Keeps a copy of the app for starting without network (built app only; sw.js is made by the build).
// sw.js changes with every build. The browser looks for a new one when the page is opened; an open
// page asks again when it comes to the front and every 15 minutes. A new one takes over at once
// (skipWaiting, clients.claim), which this page sees as "controllerchange": the notice above.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  const sw = navigator.serviceWorker;
  // The very first install also takes control of the page: that is no new version.
  let had = !!sw.controller;
  sw.addEventListener("controllerchange", () => { if (had) window.dispatchEvent(new Event("moodforge:update")); had = true; });
  window.addEventListener("load", () => {
    void sw.register("/sw.js").then((reg) => {
      const look = () => { if (document.visibilityState === "visible") void reg.update().catch(() => undefined); };
      document.addEventListener("visibilitychange", look);
      setInterval(look, 15 * 60_000);
    }).catch(() => undefined);
  });
}
