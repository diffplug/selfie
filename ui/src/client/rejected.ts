// Which stories read as rejected, for every page of a batch or of every story: see `rejectedStories`.
import { createContext, useContext } from "react";

export const NOTHING_REJECTED: ReadonlySet<string> = new Set();

export const RejectedContext = createContext<ReadonlySet<string>>(NOTHING_REJECTED);

export const useRejected = (): ReadonlySet<string> => useContext(RejectedContext);
