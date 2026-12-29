// "New take" on the live screen's music card: generates one more track for the music that plays
// now (this place and state), after a confirmation with the credit estimate. Everything keeps
// playing; when the take is ready it is downloaded, joins the slot (saved with the scene) and
// crossfades in. For a planned adventure it is one more take of the plan item behind the slot (as
// "Other take" on the Adventure tab); for scenes built by hand a new track from the playing track's description.
// The take is always for the mood picked in play. When no existing prompt fits that mood (the
// playing track has another mood or no description, nothing plays), Claude writes a fresh one from
// the scene, state and mood first; without a planner on the server a plain prompt stands in.

import type { Asset, GameState, PlanItem, Vocals } from "@moodforge/domain";
import type { LiveController } from "../live/controller";
import { adventures as api, download, musicPrompt, requestAndFetch, settings as serverSettings, type AdventureView } from "../store/server";
import { ask } from "./Confirm";
import { planMusic } from "../store/planMusic";

const plus = <svg class="ico" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

export function NewTakeButton({ c, adventureId }: { c: LiveController; adventureId?: string }) {
  const busy = !!c.t.takeStatus;
  return (
    <button class={`ib ${busy ? "busy" : ""}`} disabled={busy || !c.current} aria-label={`New ${c.s.mood} take`}
      title={busy ? `New take: ${c.t.takeStatus}` : `New take: generate another ${c.s.mood} track for this music and play it`}
      onClick={() => void newTake(c, adventureId)}>{plus}</button>
  );
}

/** Generates one more track for the scene and state that play now, in the mood picked in play. */
export async function newTake(c: LiveController, adventureId?: string) {
  const sc = c.current;
  if (!sc) return;
  const at = c.target();
  const state: GameState = c.s.state;
  const mood = c.s.mood;
  const np = c.lib.get(c.t.nowPlaying);
  let cfg, adv: AdventureView | null = null;
  try {
    cfg = await serverSettings.get();
    if (adventureId) adv = await api.get(adventureId).catch(() => null);
  } catch {
    c.toast("The server is not reachable: new takes need it.", "error");
    return;
  }
  const len = state === "fight" ? cfg.music_lengths.fight_s : state === "success" ? cfg.music_lengths.success_s : cfg.music_lengths.normal_s;
  const credits = Math.ceil((len / 60) * cfg.server.rates.music_per_min);
  const item = adv ? planItem(adv, sc.id, state, np) : undefined;
  // Where the prompt comes from: the plan item or the playing track when they are in this mood
  // (a sibling of what plays), otherwise Claude writes a fresh one.
  const fromPlan = !!item && (item.mood ?? mood) === mood;
  const fromTrack = !fromPlan && !!np?.description && !!np.moods?.includes(mood);
  const vocals: Vocals = (fromPlan ? item!.vocals : undefined) ?? np?.vocals ?? adv?.setting.vocals_default ?? "none";
  const what = fromPlan ? item!.label : fromTrack ? np!.title : `${mood} music for ${sc.name}`;
  if (!(await ask({
    title: `Generate a new ${mood} ${state} take?`,
    body: [`For “${what}”: one track of ${mmss(len)}, about ${credits.toLocaleString("en")} ElevenLabs credits (estimate).`,
      fromPlan || fromTrack ? "The music keeps playing; the new take crossfades in when it is ready."
        : `Nothing here is ${mood} yet, so Claude writes a fresh prompt for it first. The music keeps playing; the new take crossfades in when it is ready.`],
    ok: "Generate",
  }))) return;

  c.setTakeStatus("starting…");
  try {
    let local: Asset[];
    if (fromPlan && adv && item) {
      const before = new Set((adv.extras[item.id]?.assets ?? []).map((a) => a.id));
      await api.take(adv.id, item.id);
      const fresh = await waitForNew(adv.id, item.id, before, (t) => c.setTakeStatus(t));
      c.setTakeStatus("downloading…");
      local = [];
      for (const a of fresh) local.push(await download(c.lib, a));
    } else {
      let description = fromTrack ? np!.description! : "";
      if (!description) {
        c.setTakeStatus("writing a prompt…");
        description = await musicPrompt({ scene: sc.name, summary: sc.summary, state, mood })
          .catch(() => `${mood} background music for a tabletop role-playing scene: ${[sc.name, sc.summary].filter(Boolean).join(", ")}.`);
      }
      const got = await requestAndFetch(c.lib, {
        kind: "music", state: state === "fight" ? undefined : state, duration_s: len, takes: 1, policy: "generate",
        description, mood, vocals,
      }, (t) => c.setTakeStatus(t));
      local = got.flatMap((g) => g.assets);
      const err = got.find((g) => g.error)?.error;
      if (!local.length) throw new Error(err ?? "Nothing came back from the server.");
    }
    const take = local.find((a) => a.role !== "opener") ?? local[0];
    c.setTakeStatus(null);
    if (!take) throw new Error("Nothing came back from the server.");
    await c.addTake(take.id, at);
    // A take that did not come from a line of the plan is written into it, so the next build of the scenes keeps it.
    if (!(fromPlan && adv && item)) void planMusic(c.lib, adventureId, sc.id, state, { add: [take] }).catch(() => c.toast("The take plays here, but the adventure plan could not be updated", "error"));
  } catch (e) {
    c.setTakeStatus(null);
    c.toast(e instanceof StillMaking ? e.message : `New take failed: ${(e as Error).message}`, "error");
  }
}

/** The take was ordered and may still arrive: this is not a failure, and asking again would pay twice. */
class StillMaking extends Error {}

/** The plan item behind this place's slot for a state: the one the playing track came from, else the first with music, else the adventure's default. */
function planItem(adv: AdventureView, placeId: string, state: GameState, np: Asset | undefined): PlanItem | undefined {
  const plan = adv.plan;
  if (!plan) return undefined;
  const place = plan.places.find((p) => p.id === placeId && !p.removed);
  const items = (place?.items ?? []).filter((i) => i.layer === "music" && i.state === state && !i.removed && !i.manual);
  const has = (i: PlanItem) => adv.extras[i.id]?.assets.length;
  const playing = (i: PlanItem) => !!np?.sha256 && !!adv.extras[i.id]?.assets.some((a) => a.sha256 === np.sha256);
  return items.find(playing) ?? items.find(has) ?? items[0]
    ?? plan.defaults.find((d) => d.state === state && !d.removed && playing(d))
    ?? plan.defaults.find((d) => d.state === state && !d.removed);
}

/** Polls until the item has an asset that was not there before; returns the new ones. */
async function waitForNew(advId: string, itemId: string, before: Set<string>, progress: (t: string) => void): Promise<Asset[]> {
  const t0 = Date.now();
  let lostSince = 0;
  while (Date.now() - t0 < 15 * 60_000) {
    await new Promise((r) => setTimeout(r, 2000));
    // A status check that does not come through (Wi-Fi at the table) is tried again for a minute:
    // the take is being made on the server either way.
    let view;
    try { view = await api.get(advId); lostSince = 0; }
    catch {
      lostSince ||= Date.now();
      if (Date.now() - lostSince > 60_000) throw new StillMaking("Lost the connection to the server. The take is still being made there and joins the plan on the Adventure tab when it is ready; no need to ask again.");
      progress(`reconnecting · ${Math.round((Date.now() - t0) / 1000)} s`);
      continue;
    }
    const x = view.extras[itemId];
    const fresh = (x?.assets ?? []).filter((a) => !before.has(a.id));
    const p = x?.progress;
    const making = p?.state === "generating" || p?.state === "queued";
    if (fresh.length && !making) return fresh;
    // The order ended without a new take. A line that has files from before still reads "ready",
    // so that alone says nothing: once, the button then spun for 15 minutes.
    if (p && !making) throw new Error(p.cancelled ? "The take was stopped before it was made; nothing was charged." : p.error ?? "Generation failed.");
    progress(`${p?.state === "queued" ? "queued" : "generating"} · ${Math.round((Date.now() - t0) / 1000)} s`);
  }
  throw new StillMaking("Taking longer than 15 minutes. It goes on on the server; the take joins the plan on the Adventure tab.");
}
