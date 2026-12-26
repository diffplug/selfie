// The browser's own capture of a live story as the screen shows it, for a note on it. Only where the browser can
// capture one element of this very tab, so what it gives is what the person saw, or nothing: never a drawing of the
// page, which can show what nobody saw. See docs/specs/feedback.md -> Live notes.

/** Element Capture's `RestrictionTarget` or Region Capture's `CropTarget`, which name an element to capture. */
interface ElementTargets {
  readonly fromElement: (element: Element) => Promise<unknown>;
}

/** A track of a capture of this tab, which can be narrowed to one element. */
interface TargetableTrack extends MediaStreamTrack {
  readonly restrictTo?: (target: unknown) => Promise<void>;
  readonly cropTo?: (target: unknown) => Promise<void>;
}

/** Element Capture, which leaves out anything over the element, such as this page's own window, or else Region Capture. */
function targets(): { readonly make: ElementTargets; readonly narrow: "restrictTo" | "cropTo" } | null {
  const held = globalThis as { readonly RestrictionTarget?: ElementTargets; readonly CropTarget?: ElementTargets };
  if (held.RestrictionTarget !== undefined) return { make: held.RestrictionTarget, narrow: "restrictTo" };
  return held.CropTarget === undefined ? null : { make: held.CropTarget, narrow: "cropTo" };
}

interface Capturing {
  readonly track: TargetableTrack;
  readonly video: HTMLVideoElement;
}

/** The page's one capture of its tab, kept from the first time someone allows it until the page closes. */
let shared: Promise<Capturing | null> | null = null;
/** Someone said no on this page, which is never asked again. */
let refused = false;

async function open(): Promise<Capturing | null> {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: "browser" },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: "include",
      surfaceSwitching: "exclude",
      monitorTypeSurfaces: "exclude",
    } as DisplayMediaStreamOptions);
    const track = stream.getVideoTracks()[0] as TargetableTrack | undefined;
    if (track === undefined) {
      for (const each of stream.getTracks()) each.stop();
      shared = null;
      return null;
    }
    // Stopped from the browser's own bar, which isn't a no, so it's asked for again next time.
    track.addEventListener("ended", () => {
      shared = null;
    });
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    // Not waited for, since it's done only once a frame comes, and a tab that isn't changing makes none.
    void video.play().catch(() => undefined);
    return { track, video };
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") refused = true;
    shared = null;
    return null;
  }
}

/** How long a capture may take once it's allowed. */
const FRAMES_MS = 3000;
/** How long of that to wait for a frame of exactly the element's shape, before taking one that's close. */
const EXACT_MS = 1500;

/**
 * Whether a frame is the shape of the element as it is now: to a pixel or so either way, or if only `closely`, to 5%.
 * Any looser and one from while the browser's own bar was still resizing the page is taken, which puts a box drawn on
 * it off what it's around.
 */
export function isShapeOf(frame: { readonly width: number; readonly height: number }, shown: { readonly width: number; readonly height: number }, closely: boolean): boolean {
  if (!(frame.width > 0 && frame.height > 0 && shown.width > 0 && shown.height > 0)) return false;
  if (closely) return Math.abs(frame.width / frame.height / (shown.width / shown.height) - 1) < 0.05;
  const density = frame.width / shown.width;
  return Math.abs(shown.height * density - frame.height) <= (2 + density) * Math.max(1, shown.height / shown.width);
}

/**
 * Keeps the browser making frames of this element, which it does only as something in it changes, until what this gives
 * is called. What changes is one all but clear pixel, which the pointer goes through, so what's hovered stays so. A frame
 * holds no such pixel, so all of it goes from opaque to too little less to round to another color, and back.
 */
function keepChanging(element: HTMLElement): () => void {
  const timing = { duration: 100, iterations: Infinity, easing: "steps(2, jump-none)" };
  if (element instanceof HTMLIFrameElement) {
    const fading = element.animate([{ opacity: 0.9995 }, { opacity: 0.999 }], timing);
    return () => fading.cancel();
  }
  const pixel = document.createElement("div");
  pixel.style.cssText = "position:absolute;top:0;left:0;width:1px;height:1px;background:#808080;opacity:0.004;pointer-events:none";
  element.append(pixel);
  const changing = pixel.animate([{ transform: "translateX(0)" }, { transform: "translateX(1px)" }], timing);
  return () => {
    changing.cancel();
    pixel.remove();
  };
}

/** Waits for a frame made after `since` that `isOfIt`, and says whether one came in time. */
const frameSince = (video: HTMLVideoElement, since: number, isOfIt: () => boolean): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), FRAMES_MS);
    let seen = 0;
    const next = () =>
      video.requestVideoFrameCallback((_, { captureTime }) => {
        // One made before may still be on its way, which only its own time tells, or with none, that others follow it.
        if ((captureTime === undefined ? ++seen > 3 : captureTime > since) && isOfIt()) {
          clearTimeout(timer);
          resolve(true);
        } else next();
      });
    next();
  });

/** A capture: a PNG, and its size in its pixels. */
export interface Capture {
  readonly png: Blob;
  readonly width: number;
  readonly height: number;
  /**
   * The element's own size on the page as it was captured, in CSS pixels. Nothing else says it: a browser may capture
   * at a density of its own, which `devicePixelRatio` doesn't give.
   */
  readonly shown: { readonly width: number; readonly height: number };
  /** The browser asked first, so it's of the element once someone let it be, which may have ended a hover. */
  readonly asked: boolean;
}

/**
 * This element as the screen shows it, as a PNG, or null where the browser can't, or the person won't let it. The
 * first time on a page, the browser asks, so this must be called as someone does something, before anything awaits, and
 * `onAllowed` is called once they've let it, before narrowing it to the element, which can lose the page its pointer.
 * `onTaken` is called as soon as it has the picture, before it's made a PNG.
 */
export async function captureElement(element: HTMLElement, { onAllowed, onTaken }: { readonly onAllowed?: () => void; readonly onTaken?: () => void } = {}): Promise<Capture | null> {
  const narrowing = targets();
  if (refused || narrowing === null || typeof navigator.mediaDevices?.getDisplayMedia !== "function") return null;
  const asked = shared === null;
  const capturing = await (shared ??= open());
  if (capturing === null || capturing.track.readyState !== "live") return null;
  if (asked) onAllowed?.();
  const { track, video } = capturing;
  const narrow = track[narrowing.narrow];
  if (narrow === undefined) return null;
  const stopChanging = keepChanging(element);
  let shown = element.getBoundingClientRect();
  try {
    await narrow.call(track, await narrowing.make.fromElement(element));
    // Its shape as it is now, since the browser's own bar, saying the tab is captured, may resize the page meanwhile.
    const narrowed = performance.now();
    const isOfIt = () => {
      shown = element.getBoundingClientRect();
      return isShapeOf({ width: video.videoWidth, height: video.videoHeight }, shown, performance.now() - narrowed > EXACT_MS);
    };
    if (!(await frameSince(video, narrowed, isOfIt))) return null;
  } catch {
    // Not an element of this tab, or one it can't capture, as when another tab was chosen.
    return null;
  } finally {
    stopChanging();
  }
  const { videoWidth: width, videoHeight: height } = video;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.drawImage(video, 0, 0, width, height);
  onTaken?.();
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return png === null ? null : { png, width, height, shown: { width: shown.width, height: shown.height }, asked };
}
