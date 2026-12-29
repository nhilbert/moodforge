import type { ComponentChildren, JSX } from "preact";

/** Asked before the scenes in this browser are replaced; false when the GM keeps them. */
export type Leave = (opening: string, busy?: (text: string | null) => void) => Promise<boolean>;

/** The app bar with the screen's own actions; `sub` replaces its second line (session time on the live screen). */
export type NavSlot = (actions?: ComponentChildren, sub?: ComponentChildren) => JSX.Element;
