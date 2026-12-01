import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import "./ui/style.css";
import { Library } from "./store/library";
import * as db from "./store/db";
import { LiveController } from "./live/controller";
import { LiveScreen } from "./ui/LiveScreen";
import { SetupScreen } from "./ui/SetupScreen";
import { PrepScreen } from "./ui/PrepScreen";
import "./ui/prep.css";
import { encodeWav } from "./audio/testtones";
import { ConfirmHost } from "./ui/Confirm";

const lib = new Library();
const ctrl = new LiveController(lib);
// Exposed for the browser smoke test and for poking at the engine from devtools.
(window as unknown as { moodforge: unknown }).moodforge = { lib, ctrl, encodeWav };

function App() {
  const [setup, setSetup] = useState<db.Setup | null>(null);
  const [screen, setScreen] = useState<"live" | "setup" | "prep">("live");
  const [persisted, setPersisted] = useState<boolean | null>(null);

  useEffect(() => {
    void (async () => {
      await lib.load();
      const s = (await db.setup.get()) ?? { id: "current", name: "My adventure", scenes: [] };
      ctrl.setScenes(s.scenes);
      setSetup(s);
      if (!s.scenes.length) setScreen("prep");
      setPersisted(await db.requestPersistence());
      void lib.measureMissing();
    })();
  }, []);

  const save = async (s: db.Setup) => {
    await db.setup.put(s);
    ctrl.setScenes(s.scenes);
    setSetup(s);
  };

  if (!setup) return null;
  const toLive = () => { setScreen("live"); void ctrl.reloadAmbience(); };
  if (screen === "prep")
    return <PrepScreen lib={lib} setup={setup} save={save} onManual={() => setScreen("setup")}
      onLive={(sceneId?: string) => { if (sceneId) void ctrl.setScene(sceneId); toLive(); }} />;
  return screen === "setup"
    ? <SetupScreen lib={lib} setup={setup} save={save} persisted={persisted} onLive={toLive} onPrep={() => setScreen("prep")} />
    : <LiveScreen c={ctrl} setupName={setup.name} onSetup={() => setScreen("prep")} />;
}

render(<><App /><ConfirmHost /></>, document.getElementById("app")!);
