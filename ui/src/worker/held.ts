// What GitHub last said of something, held for a while, so that each look at a page doesn't ask it, and GitHub failing
// for a moment hides nothing. See docs/specs/access.md -> Private projects.

/**
 * How long an answer holds, how old it is when it's asked for again, and how long after GitHub wouldn't say. Much less
 * where no answer is held, since a public project reads as missing until there's one, as on a Worker's first request.
 */
export const HELD_MS = 5 * 60 * 1000;
const FRESH_MS = 2 * 60 * 1000;
const REFUSED_MS = 15 * 1000;
const UNKNOWN_MS = 2 * 1000;

export interface Held<T> {
  readonly value: T;
  /** When it stops holding, in milliseconds. */
  readonly until: number;
}

/**
 * Asks, or says what was last answered, or null if that isn't known. Only an answer is kept, and never the asking, since
 * a request waiting on another's would wait forever if that one were canceled.
 */
export function holding<T>(ask: () => Promise<T>, now: () => number): () => Promise<Held<T> | null> {
  let last: { readonly answer: Held<T> | null; readonly askAgain: number } | null = null;
  return async () => {
    const asked = now();
    if (last !== null && last.askAgain > asked) return last.answer;
    try {
      const value = await ask();
      // Another request may have asked since, and heard first.
      if (last?.answer && last.answer.until > asked + HELD_MS) return last.answer;
      last = { answer: { value, until: asked + HELD_MS }, askAgain: asked + FRESH_MS };
    } catch (error) {
      console.error(error);
      // Read again, since what was held may have run out while GitHub didn't answer.
      const refused = now();
      const answer = last?.answer && last.answer.until > refused ? last.answer : null;
      last = { answer, askAgain: answer === null ? refused + UNKNOWN_MS : Math.min(refused + REFUSED_MS, answer.until) };
    }
    return last.answer;
  };
}
