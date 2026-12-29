import { useEffect, useState } from "preact/hooks";
import type { Asset } from "@moodforge/domain";
import { codeOf } from "../../store/errors";
import { ALL_KINDS } from "../../store/libraryView";
import { assetsOfKind, deletedAssets, serverState } from "../../store/server";

/**
 * The server library's files for the Library page: the active ones, read once per visit, and the
 * deleted ones, read when that view is chosen. Both are null while they load; the page's actions
 * change them afterwards through the setters.
 */
export function useServerLibrary(srv: boolean, showDeleted: boolean, onError: (x: unknown) => void) {
  const [server, setServer] = useState<Asset[] | null>(null);
  /** Why the server library does not show. */
  const [offline, setOffline] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<Asset[] | null>(null);

  // The server library, once per visit (all kinds; the filters work on the merged list).
  useEffect(() => {
    if (!srv) { setServer([]); setOffline(serverState() === "auth" ? "The server refuses this browser's token (Settings)" : serverState() === "signin" ? "Your sign-in to the server has expired: reload the page" : "The library server cannot be reached"); return; }
    let live = true;
    Promise.all(ALL_KINDS.map(assetsOfKind))
      .then((l) => { if (live) { setServer(l.flat()); setOffline(null); } }, (e: Error) => { if (live) { setServer([]); setOffline(codeOf(e) === "offline" ? "The library server cannot be reached" : `The server library could not be read (${e.message.replace(/\.$/, "")})`); } });
    return () => { live = false; };
  }, [srv]);

  // Deleted files of the server library, loaded when that view is chosen.
  useEffect(() => {
    if (!showDeleted || !srv) return;
    let live = true;
    setDeleted(null);
    deletedAssets().then((l) => { if (live) setDeleted(l); }, (x) => { if (live) { setDeleted([]); onError(x); } });
    return () => { live = false; };
  }, [showDeleted, srv]);

  return { server, setServer, offline, deleted, setDeleted };
}
