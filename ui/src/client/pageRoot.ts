// Where this page draws: the document, or in Storybook, the addon's own shadow root, which no `document` query sees
// into, and whose styles nothing outside it gets.
let drawn: { readonly root: ShadowRoot; readonly over: Element } | null = null;

/** Draws in this shadow root, whose element `over` holds the page, and the themes, for what shows over it. */
export function drawIn(root: ShadowRoot, over: Element): void {
  drawn = { root, over };
}

/** What to look in for something this page drew. */
export const pageRoot = (): Document | ShadowRoot => drawn?.root ?? document;

/** What to add something to that shows over the page. */
export const pageOverlay = (): Element => drawn?.over ?? document.body;
