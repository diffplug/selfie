// Going from one change to the next. Pure, so a test needs no browser.

/** One step through `count` of them, wrapping around, from none to whichever end the step comes in at. */
export function stepped(focused: number | null, count: number, by: 1 | -1): number | null {
  if (count === 0) return null;
  if (focused === null) return by === 1 ? 0 : count - 1;
  return (focused + by + count) % count;
}
