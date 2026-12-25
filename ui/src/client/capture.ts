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
    await video.play();
    return { track, video };
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") refused = true;
    shared = null;
    return null;
  }
}

/** Waits for a new frame, or `ms`, whichever is first. */
const nextFrame = (video: HTMLVideoElement, ms: number): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    video.requestVideoFrameCallback(() => {
      clearTimeout(timer);
      resolve();
    });
  });

const framesOf = (video: HTMLVideoElement) => video.getVideoPlaybackQuality().totalVideoFrames;

/** A capture: a PNG, and its size in its pixels. */
export interface Capture {
  readonly png: Blob;
  readonly width: number;
  readonly height: number;
  /** The browser asked first, so it's of the element once someone let it be, which may have ended a hover. */
  readonly asked: boolean;
}

/**
 * This element as the screen shows it, as a PNG, or null where the browser can't, or the person won't let it. The
 * first time on a page, the browser asks, so this must be called as someone does something, before anything awaits.
 */
export async function captureElement(element: HTMLElement): Promise<Capture | null> {
  const narrowing = targets();
  if (refused || narrowing === null || typeof navigator.mediaDevices?.getDisplayMedia !== "function") return null;
  const asked = shared === null;
  const capturing = await (shared ??= open());
  if (capturing === null || capturing.track.readyState !== "live") return null;
  const { track, video } = capturing;
  const narrow = track[narrowing.narrow];
  if (narrow === undefined) return null;
  // Widened first, so narrowing changes what's captured, and so makes a new frame, even when it's the element the last
  // capture was of: a tab that isn't changing makes none otherwise. So a frame since then, of the element's own shape,
  // is of it, and never the whole tab, nor what the last capture was of.
  const before = framesOf(video);
  try {
    await narrow.call(track, null);
    await narrow.call(track, await narrowing.make.fromElement(element));
  } catch {
    // Not an element of this tab, or one it can't capture, as when another tab was chosen.
    return null;
  }
  const shown = element.getBoundingClientRect();
  const isOfIt = () =>
    framesOf(video) > before && video.videoWidth > 0 && video.videoHeight > 0 && shown.height > 0 && Math.abs(video.videoWidth / video.videoHeight / (shown.width / shown.height) - 1) < 0.05;
  for (let tries = 0; tries < 3 && !isOfIt(); tries++) await nextFrame(video, 500);
  if (!isOfIt()) return null;
  const { videoWidth: width, videoHeight: height } = video;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.drawImage(video, 0, 0, width, height);
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return png === null ? null : { png, width, height, asked };
}
