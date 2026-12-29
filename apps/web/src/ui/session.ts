// The running session for parts of the screen that are not given it: sheets and questions show Silence.
import { createContext } from "preact";
import type { LiveController } from "../live/controller";

export const Session = createContext<LiveController | null>(null);
