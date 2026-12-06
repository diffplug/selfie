/** Reads of one thing, each of which replaces any still going. */
export interface ReplacingReads {
  /**
   * Aborts any read still going and starts another. Settles once what's kept is this read's answer or a newer
   * one's, so whoever waits on a read that's replaced waits on the read that replaced it.
   */
  readonly start: () => Promise<void>;
  /** Whether a read is going. */
  readonly reading: () => boolean;
  /** Aborts the read that's going, if any, with nothing after it. */
  readonly abort: () => void;
}

/** Only the newest read's answer is kept, and only a failure of the newest read is told of. */
export function replacingReads<T>(read: (signal: AbortSignal) => Promise<T>, onRead: (value: T) => void, onFailed: (failed: unknown) => void): ReplacingReads {
  let going: AbortController | null = null;
  let newest: Promise<void> | null = null;
  const start = (): Promise<void> => {
    going?.abort();
    const controller = new AbortController();
    going = controller;
    // A read that's been replaced is done once its replacement is, and one aborted with nothing after it is done now.
    const replaced = (): Promise<void> | undefined => (newest === null || newest === done ? undefined : newest);
    const done: Promise<void> = read(controller.signal)
      .then(
        (value) => (controller.signal.aborted ? replaced() : onRead(value)),
        (failed: unknown) => (controller.signal.aborted ? replaced() : onFailed(failed)),
      )
      .finally(() => {
        if (going === controller) going = null;
      });
    newest = done;
    return done;
  };
  return {
    start,
    reading: () => going !== null,
    abort: () => going?.abort(),
  };
}
