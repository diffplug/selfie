// A page that isn't one of the app's screens, such as selfie.dev's or the sign-in page, as its own
// document in a frame the story's width. It starts the viewport's height, so the page lays out as a
// visitor's window has it, and grows to the page's full height once it's loaded, so its image is all
// of it.
import { expect, waitFor } from "storybook/test";

type Source = { readonly src: string } | { readonly srcDoc: string };

export function WholePage(props: { readonly title: string } & Source) {
  return <iframe {...props} style={{ display: "block", width: "100%", height: "100vh", border: 0 }} />;
}

/**
 * Waits for the framed page's load, every image, lazy ones too, and its fonts, and then grows the
 * frame to fit. The renderer waits for these too, but only once the story has played, which is too
 * late to measure the page by.
 */
async function wholePageLoaded({ canvasElement }: { readonly canvasElement: HTMLElement }) {
  const frame = canvasElement.querySelector("iframe")!;
  const page = await waitFor(
    () => {
      const document = frame.contentDocument!;
      expect(document.URL).not.toBe("about:blank");
      expect(document.readyState).toBe("complete");
      return document;
    },
    { timeout: 10_000 },
  );
  for (const image of page.images) image.loading = "eager";
  await Promise.all(Array.from(page.images, (image) => image.decode()));
  await page.fonts.ready;
  frame.style.height = `${page.documentElement.scrollHeight}px`;
}

/** What a whole page's stories share: no app shell around it, since it brings its own look. */
export const wholePage = { component: WholePage, parameters: { bare: true }, play: wholePageLoaded } as const;
