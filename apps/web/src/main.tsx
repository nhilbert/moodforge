import { render, type JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import "./ui/tokens.css";
import "./ui/style.css";
import { Library } from "./store/library";
import * as db from "./store/db";
import { EMPTY, setupStore } from "./store/setupStore";
import { hearTabs } from "./store/tabs";
import { LiveController } from "./live/controller";
import { askBeforeLeaving } from "./live/askBeforeLeaving";
import { keepAwake } from "./live/keepAwake";
import { LiveScreen } from "./ui/LiveScreen";
import { ScenesScreen } from "./ui/scenes/ScenesScreen";
import { leaveScenes } from "./ui/leave";
import { PrepScreen } from "./ui/prep/PrepScreen";
import { SettingsScreen } from "./ui/SettingsScreen";
import { LibraryScreen } from "./ui/library/LibraryScreen";
import { Nav, type Screen } from "./ui/Nav";
import "./ui/prep.css";
import "./ui/app.css";
import "./ui/starlight.css";
import "./ui/screens.css";
import { encodeWav } from "./audio/testtones";
import { ConfirmHost } from "./ui/Confirm";
import { Boundary, DbNotice, StartFailed, Unexpected } from "./ui/Failure";
import { SyncNotice } from "./ui/SyncNotice";
import { SilenceControl } from "./ui/Silence";
import { OnlineControl, OnlineLost } from "./ui/Online";
import { LiveToast } from "./ui/LiveToast";
import { HelpScreen } from "./ui/HelpScreen";
import { Tour, tourSeen } from "./ui/Tour";
import { pageFor } from "./help/pages";
import { TOUR } from "./help/tour";
import { online } from "./live/online";
import { overlayOpen, typingIn } from "./ui/keys";
import { back } from "./ui/back";
import { Session } from "./ui/session";
import { UndoHost } from "./ui/undo";
import { checkServer, fetchLibraryFile, onServerState, serverHealth, serverState, type Health } from "./store/server";
import { SceneSync, type SyncStatus } from "./store/sceneSync";
import type { Leave, NavSlot } from "./ui/types";

const lib = new Library();
const ctrl = new LiveController(lib);
// Online play sends the session's sound once there is some: the engine exists from Start session.
ctrl.subscribe(() => { if (ctrl.engineRef) online.attach(ctrl.engineRef); });
keepAwake(ctrl);
const leaving = askBeforeLeaving(() => ctrl.sounding || online.active);
// Files a browser only lists (from scenes synced from another device) are fetched from the server library.
lib.fetcher = fetchLibraryFile;
const sync = new SceneSync(lib);
// Whoever changes the scenes (a screen, the live screen, a sync, another tab), the live screen plays
// on with them, and what changed here goes to the other devices.
setupStore.subscribe((s, by) => { ctrl.takeScenes(s.scenes); if (by !== "sync") sync.request(); });
hearTabs((m) => { if (m.is === "cleared") { sync.stop(); if (ctrl.t.started) ctrl.stopNow(); } });
/** Before other scenes replace the ones on the live screen: those are sent to the server first (ui/leave.ts). */
const leave: Leave = (opening, busy) => leaveScenes(sync, lib, opening, busy);
// Exposed for the browser smoke test and for poking at the engine from devtools.
(window as unknown as { moodforge: unknown }).moodforge = { lib, ctrl, online, encodeWav };

function App() {
  const [setup, setSetup] = useState<db.Setup | null>(null);
  const [screen, setScreen] = useState<Screen | "live">("live");
  const [failed, setFailed] = useState<unknown>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [srv, setSrv] = useState<Health | null | undefined>(undefined);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(sync.status);
  const [, force] = useState(0);
  const [helpPage, setHelpPage] = useState("start");
  const [helpFrom, setHelpFrom] = useState<Screen>("live");
  /** The tour runs; it returns to the tab it was started on. */
  const [tourFrom, setTourFrom] = useState<Screen | null>(null);

  const start = async () => {
    setFailed(null);
    // A browser can leave the question unanswered instead of refusing: say something after a while.
    const slow = setTimeout(() => setFailed(new Error("The browser has not answered for 10 seconds.")), 10_000);
    let s: db.Setup;
    try {
      await lib.load();
      s = (await setupStore.get()) ?? EMPTY;
    } catch (e) { setFailed(e ?? new Error("The stored data cannot be opened.")); return; } finally { clearTimeout(slow); }
    setFailed(null);
    ctrl.takeScenes(s.scenes);
    setSetup(s);
    sync.request(300);
    if (!s.scenes.length) setScreen("prep");
    // The first start shows the tour (once; Help has it again).
    if (!tourSeen()) setTimeout(() => window.dispatchEvent(new Event("moodforge:tour")), 400);
    setPersisted(await db.requestPersistence().catch(() => false));
    void lib.measureMissing().catch(() => undefined);
  };
  useEffect(() => {
    const off = setupStore.subscribe((s) => setSetup(s));
    void start();
    return off;
  }, []);
  // Sync when the app comes to the front or the network returns, and once a minute while it is open.
  useEffect(() => {
    const off = sync.onChange(() => setSyncStatus(sync.status));
    const soon = () => { if (document.visibilityState !== "visible") return; sync.request(200); if (serverState() !== "ok") void checkServer(); };
    document.addEventListener("visibilitychange", soon);
    window.addEventListener("online", soon);
    const every = setInterval(soon, 60_000);
    return () => { off(); document.removeEventListener("visibilitychange", soon); window.removeEventListener("online", soon); clearInterval(every); };
  }, []);
  // Off the Play tab, a running session can still be silenced: Esc (as on the live screen) and the button in the bar.
  useEffect(() => {
    if (screen === "live") return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat || !ctrl.t.started || overlayOpen()) return;
      // As on the live screen: the first Esc leaves the field, the next one silences.
      if (typingIn(e.target)) { (e.target as HTMLElement).blur(); return; }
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
  // Back returns to the tab before (ui/back.ts). The tour goes through the tabs on its own: that is no way of the GM's.
  const ready = !!setup;
  useEffect(() => {
    if (ready) back.start(screenRef.current, (s) => { if (s === "live") void ctrl.reloadAmbience(); setScreen(s as Screen); });
  }, [ready]);
  useEffect(() => { if (ready && !tourFrom) back.at(screen); }, [ready, screen, tourFrom]);
  // The server state in the top bar: every call to the server tells (store/server.ts); asked for whenever a screen opens.
  useEffect(() => {
    let was = serverState();
    return onServerState(() => {
      setSrv(serverHealth());
      force((n) => n + 1); // null for more than one reason
      // Changes that waited for the server go now.
      if (serverState() === "ok" && was !== "ok") sync.serverBack();
      was = serverState();
    });
  }, []);
  useEffect(() => { void checkServer(); }, [screen]);
  useEffect(() => { document.title = `${TAB_NAME[screen]} · moodforge`; }, [screen]);

  if (failed && !setup) return <StartFailed err={failed} onRetry={() => void start()} />;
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
    <><Nav screen={screen} title={setup.scenes.length ? setup.name : "moodforge"} sub={sub ?? loaded} srv={srv} sync={syncStatus}
      onNav={go}><OnlineControl always={screen === "live"} />{screen !== "live" && <SilenceControl c={ctrl} onlyWhenStarted />}{actions}</Nav>
      {/* On the live screen the bar's message is enough. */}
      {screen !== "live" && screen !== "help" && <SyncNotice sync={sync} />}
    </>
  );
  // An arrow function, not a declaration: it keeps setup known as loaded.
  const view = () => {
    if (screen === "help") return <HelpScreen nav={nav} page={helpPage} setPage={setHelpPage} from={helpFrom} onBack={() => go(helpFrom)} />;
    if (screen === "prep")
      return <PrepScreen lib={lib} setup={setup} nav={nav} onManual={() => setScreen("setup")} syncNow={() => sync.now()} leave={leave}
        onLive={(sceneId?: string) => { if (sceneId) void ctrl.setScene(sceneId); toLive(); }} />;
    if (screen === "setup") return <ScenesScreen lib={lib} setup={setup} nav={nav} srv={srv ?? null} leave={leave} syncNow={() => sync.now()} />;
    if (screen === "library") return <>{nav()}<LibraryScreen lib={lib} setup={setup} srv={srv ?? null} /></>;
    if (screen === "settings")
      return <>{nav()}<SettingsScreen lib={lib} setup={setup} persisted={persisted} stopSync={() => sync.stop()} sync={sync} ctrl={ctrl} leave={leave} /></>;
    return <LiveScreen c={ctrl} nav={nav} adventureId={db.planId(setup)} online={!!srv} onSetup={() => setScreen("prep")} />;
  };
  // Keyed by the tab: another tab works although one broke.
  return <><main>{(screen === "live" || screen === "prep" || screen === "setup") && <h1 class="unseen">{TAB_NAME[screen]}</h1>}<Boundary key={screen} c={ctrl} around={(page) => <>{nav()}{page}</>}><View view={view} /></Boundary></main>{tour}<LiveToast c={ctrl} live={screen === "live"} /><OnlineLost /></>;
}

/** For the browser's tab, its history and screen readers. */
const TAB_NAME: Record<Screen, string> = { live: "Play", prep: "Adventure", setup: "Scenes", library: "Library", settings: "Settings", help: "Help" };

/** What a tab shows, as a component of its own, so that what goes wrong in drawing it is caught around it. */
const View = ({ view }: { view: () => JSX.Element }) => view();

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
      <button class="btn pri" onClick={() => leaving.reload()}>Reload</button>
      <button class="lnk" onClick={() => setReady(false)}>Later</button>
    </div>
  );
}

render(<Session.Provider value={ctrl}><Boundary c={ctrl}><App /></Boundary><UpdateNotice /><DbNotice /><Unexpected /><UndoHost /><ConfirmHost /></Session.Provider>, document.getElementById("app")!);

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
