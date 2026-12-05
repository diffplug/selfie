// Seeing the change. Side by side gives the shape of it, and flip gives one pixel at a time:
// all three layers stay stacked and loaded, so switching costs no scroll and no flash. How someone
// is looking stays the same from story to story, since this stays mounted across them.
import { Button, SegmentedControl, Stack, Text } from "@primer/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactEventHandler, type ReactNode } from "react";
import type { BoundingBox, Note, PixelDiff, RenderRow } from "../shared/api.ts";
import { comparedImage, newestNotedImage } from "../shared/notes.ts";
import { hull, type HunkGroup } from "../shared/hunks.ts";
import { ErrorText } from "./ActionFailure.tsx";
import { imageUrl } from "./api.ts";
import type { PatchedImages } from "./crosscuts.ts";
import { useHighlight, type Highlight } from "./differ.ts";
import { useDevicePixelRatio, useHotkeys, type FeedbackState, type HunkSelection } from "./hooks.ts";
import { Keys } from "./Keys.tsx";
import { RejectionWindow } from "./RejectionWindow.tsx";
import { HunkList } from "./HunkList.tsx";
import { stepped } from "./selection.ts";
import { useDrawnBox } from "./useDrawnBox.ts";
import { pointsAt, useHoveredNote } from "./hoveredNote.ts";

/** `"size"` is the size the page really was. A number is how many device pixels show one image pixel. */
const ZOOMS = ["size", 1, 2, 4, 8] as const;
type Zoom = (typeof ZOOMS)[number];
/** With one image there's nothing to set beside it, so fitting its width is just another zoom. */
type ZoomOption = Zoom | "fit";
const zoomWords = (zoom: ZoomOption) => (zoom === "fit" ? "Fit" : zoom === "size" ? "Actual size" : `${zoom}×`);
type Layer = "current" | "golden" | "diff" | "noted";

export const LAYER_WORDS: Readonly<Record<Layer, string>> = { current: "Current", golden: "Golden", diff: "Diff", noted: "When noted" };

/** How each image is spoken of when a note is on it. */

interface Source {
  readonly name: Layer;
  readonly src: string;
  /** The image a note written on this layer is about. */
  readonly hash: string | null;
  readonly words: string;
  /** Whether a box on this says where in `hash` it is, which it doesn't once a golden's been redrawn. */
  readonly boxable: boolean;
  /** The image whose size this is, which for the diff is the current image, so it's sized before it's drawn. */
  readonly sized: string;
  /** Showing the current image, until the diff is drawn from it. */
  readonly pending: boolean;
}

const sourceOf = (name: Layer, src: string, hash: string | null): Source => ({ name, src, hash, words: LAYER_WORDS[name], boxable: true, sized: src, pending: false });

function sourcesOf({ imageHash, goldenHash }: RenderRow, highlight: Highlight | null, noted: string | null, compared: string | null, patched: PatchedImages | null = null): readonly Source[] {
  const sources: Source[] = [];
  if (noted !== null && noted !== imageHash && noted !== goldenHash) sources.push(sourceOf("noted", imageUrl(noted), noted));
  // The same image twice is still one image to look at, as an unchanged story's are.
  if (goldenHash !== null && goldenHash !== imageHash) sources.push(patched === null ? sourceOf("golden", imageUrl(goldenHash), goldenHash) : { ...sourceOf("golden", patched.golden, goldenHash), words: "Golden with crosscuts", boxable: false });
  if (imageHash !== null) sources.push(sourceOf("current", imageUrl(imageHash), imageHash));
  if (highlight !== null && imageHash !== null && compared !== null) {
    // Until it's drawn, the current image without the highlight, so nothing waits on it.
    const current = imageUrl(imageHash);
    sources.push({ ...sourceOf("diff", patched?.diff ?? highlight.url ?? current, imageHash), sized: current, pending: patched === null && highlight.url === null && highlight.error === null });
  }
  return sources;
}

/** How many images a story has to look at, and so whether there's anything to compare. */
export const imageCount = (row: RenderRow, noted: string | null) => sourcesOf(row, null, noted, null).length;

/**
 * Where a hunk is in whichever image is showing, where the diff is drawn on the current one. A
 * hunk is between those two images, so on any other it isn't anywhere.
 */
const boxOn = ({ current, golden }: HunkGroup, layer: Layer): BoundingBox | null => (layer === "noted" ? null : layer === "golden" ? golden : current);

/** So a hunk too big to center doesn't sit right against the edge. */
const MARGIN = 16;

type Size = { readonly width: number; readonly height: number };

/** Over one image, as shares of its size, so at any zoom. The list says the same to assistive technology. */
function HunkOutlines({ groups, layer, size, selection }: { groups: readonly HunkGroup[]; layer: Layer; size: Size; selection: HunkSelection }) {
  const { selected, focused, toggle, setFocused } = selection;
  return (
    <div className="selfie-outlines" aria-hidden="true">
      {groups.map((group, index) => {
        const box = boxOn(group, layer);
        return (
          box !== null && <div
            key={index}
            className="selfie-hunk"
            data-hunk={index}
            data-kind={group.kind}
            data-selected={selected.has(index) || undefined}
            data-focused={focused === index || undefined}
            style={placed(box, size)}
            onClick={() => {
              toggle(index);
              setFocused(index);
            }}
          >
            <span className="selfie-hunk-number" data-kind={group.kind}>
              {index + 1}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export const share = (part: number, whole: number) => `${(part / whole) * 100}%`;
export const placed = ({ x, y, width, height }: BoundingBox, size: Size) => ({
  left: share(x, size.width),
  top: share(y, size.height),
  width: share(width, size.width),
  height: share(height, size.height),
});

/** A note's name on the image, which is what its tag in a list says, and pointing at either shows both. */
const NoteChip = ({ id }: { readonly id: number }) => (
  <span className="selfie-note-chip" {...pointsAt(id)}>
    Note {id}
  </span>
);

/**
 * What's being said about this image: each note's box, and one frame around all of it for the notes on the whole
 * image. They're never in the way of clicking or drawing on it, but for their chips, which point at the note.
 */
function NoteBoxes({ notes, drawn, size }: { notes: readonly Note[]; drawn: BoundingBox | null; size: Size }) {
  const hovered = useHoveredNote();
  const whole = notes.filter(({ box }) => box === null);
  return (
    <div className="selfie-outlines" aria-hidden="true">
      {whole.length > 0 && (
        <div className="selfie-note-box" data-whole data-hovered={whole.some(({ id }) => id === hovered) || undefined}>
          <span className="selfie-note-chips">
            {whole.map(({ id }) => (
              <NoteChip key={id} id={id} />
            ))}
          </span>
        </div>
      )}
      {notes.map(
        ({ id, box }) =>
          box !== null && (
            <div key={id} className="selfie-note-box" data-hovered={id === hovered || undefined} style={placed(box, size)}>
              <span className="selfie-note-chips">
                <NoteChip id={id} />
              </span>
            </div>
          ),
      )}
      {drawn !== null && <div className="selfie-note-box" data-drawing style={placed(drawn, size)} />}
    </div>
  );
}

export function Pane({
  words,
  src,
  story,
  captioned,
  openLabel,
  onOpen,
  onLoad,
  pending = false,
  children,
}: {
  words: string;
  src: string;
  story: string;
  captioned: boolean;
  openLabel: string;
  onOpen: () => void;
  onLoad?: ReactEventHandler<HTMLImageElement>;
  pending?: boolean;
  children: ReactNode;
}) {
  return (
    <figure className="selfie-pane">
      {captioned && <figcaption>{words}</figcaption>}
      <div className="selfie-pane-image">
        <button type="button" className="selfie-pane-button" onClick={onOpen} aria-label={openLabel}>
          <img src={src} alt={`${words} image of ${story}`} loading="lazy" decoding="async" onLoad={onLoad} data-pending={pending || undefined} />
        </button>
        {children}
      </div>
    </figure>
  );
}

interface ImageCompareProps {
  readonly row: RenderRow;
  readonly diff: PixelDiff | null;
  /** The golden and diff to show instead, which have accepted crosscuts drawn on them, as `diff` already says. */
  readonly patched: PatchedImages | null;
  readonly scale: number;
  readonly groups: readonly HunkGroup[];
  readonly selection: HunkSelection;
  readonly batchId: string;
  readonly feedback: FeedbackState;
  /** Opens the rejection window from the start, someone having just asked to write a note. */
  readonly startNote?: boolean;
  /** Changes each time the page's Reject is pressed, which opens the rejection window as `r` does. */
  readonly rejectAsked?: number;
  /** There's a next change to go to once this story's rejected. */
  readonly movesOn?: boolean;
  /** Done rejecting this story, with at least one note, which a page may move on from. */
  readonly onRejected?: () => void;
}

export function ImageCompare({ row, diff, patched, scale, groups, selection, batchId, feedback, startNote = false, rejectAsked = 0, movesOn = false, onRejected }: ImageCompareProps) {
  const { story, imageHash, goldenHash } = row;
  const allNotes = feedback.view?.notes ?? [];
  const storyNotes = allNotes.filter((note) => note.story === story);
  const notedImage = newestNotedImage(allNotes, story);
  const compared = comparedImage(row, notedImage);
  const highlight = useHighlight(diff === null ? null : imageHash, compared?.hash ?? null);
  const sources = sourcesOf(row, diff === null ? null : highlight, notedImage, compared?.hash ?? null, patched);
  const oneImage = sources.length === 1;
  const canFlip = sources.length > 1 && compared !== null;
  // A failed story's one image may be its render or its golden, so it has to say which it is.
  const captioned = !oneImage || row.state === "failed";
  // Hunks are between the current image and what it's compared with, whichever image that is.
  const hunkLayer = (on: Layer): Layer => (on === "noted" && compared?.layer === "noted" ? "golden" : on);
  const box = diff?.boundingBox ?? null;
  const firstChanged = diff?.firstChanged ?? null;

  const [mode, setMode] = useState<"side" | "flip">("side");
  const [wantedLayer, setLayer] = useState<Layer>("current");
  // The layer someone asked for, or, in a story without it, the one it has.
  const shown = sources.find(({ name }) => name === wantedLayer) ?? sources.find(({ name }) => name === "current") ?? sources[0];
  const layer = shown?.name ?? "current";
  const shownWords = shown?.words ?? LAYER_WORDS.current;
  const [zoom, setZoom] = useState<Zoom>("size");
  const zoomOptions: readonly ZoomOption[] = oneImage ? ["fit", ...ZOOMS] : ZOOMS;
  const zoomShown: ZoomOption = mode === "side" ? "fit" : zoom;
  const pickZoom = (option: ZoomOption) => {
    setMode(option === "fit" ? "side" : "flip");
    setZoom(option === "fit" ? "size" : option);
  };
  const deviceRatio = useDevicePixelRatio();
  const devicePixels = zoom === "size" ? deviceRatio / scale : zoom;
  // CSS pixels per image pixel, which everything drawn over or scrolled to is measured in.
  const cssPixels = devicePixels / deviceRatio;
  const [outlined, setOutlined] = useState(true);
  const { selected, focused, toggle, setSelected, setFocused } = selection;
  const writing = useRef<HTMLTextAreaElement>(null);
  // The story the rejection window is open on, which closes on leaving it.
  const [rejectingStory, setRejectingStory] = useState<string | null>(startNote ? story : null);
  const rejecting = rejectingStory === story;
  const reject = () => {
    setRejectingStory(story);
    writing.current?.focus();
  };
  useEffect(() => {
    if (rejectAsked > 0) reject();
    // Only a new press, and not a new story, asks again.
  }, [rejectAsked]);
  useEffect(() => {
    if (startNote) reject();
  }, [startNote]);
  const [sizes, setSizes] = useState<Readonly<Record<string, Size>>>({});
  const viewport = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLDivElement>(null);

  const rememberSize =
    (src: string): ReactEventHandler<HTMLImageElement> =>
    (event) => {
      const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
      setSizes((known) => (known[src] === undefined ? { ...known, [src]: { width, height } } : known));
    };

  const shownSize = shown === undefined ? undefined : sizes[shown.sized];
  const { drawn, clear: clearDrawn, handlers: drawing } = useDrawnBox({ story, cssPixels, size: shownSize, onDrawn: reject });
  // Every image, since flipping between different heights moves what scrolling can reach, so
  // otherwise where this lands depends on which one loaded first.
  const allSized = sources.every(({ sized }) => sizes[sized] !== undefined);

  const focusedGroup = focused === null ? null : (groups[focused] ?? null);

  const fits = ({ width, height }: BoundingBox) => {
    const element = viewport.current;
    return element !== null && width * cssPixels <= element.clientWidth && height * cssPixels <= element.clientHeight;
  };

  const goToBox = (target: BoundingBox) => {
    const { x, y, width, height } = target;
    const element = viewport.current;
    if (element === null) return;
    element.scrollTo(
      fits(target)
        ? { left: (x + width / 2) * cssPixels - element.clientWidth / 2, top: (y + height / 2) * cssPixels - element.clientHeight / 2 }
        : { left: x * cssPixels - MARGIN, top: y * cssPixels - MARGIN },
    );
  };

  const center = () => {
    if (box === null) return;
    // A box too big for the viewport may show nothing changed at its center, as when two distant
    // pixels changed, so go to a pixel that certainly did.
    const whole = fits(box) || firstChanged === null ? box : { ...firstChanged, width: 1, height: 1 };
    goToBox((focusedGroup === null ? null : boxOn(focusedGroup, hunkLayer(layer))) ?? whole);
  };

  // A small change is usually off-screen when zoomed, so go to it whenever the zoom changes, and as
  // soon as the image and the change are known. Never on just looking at another hunk or layer.
  useLayoutEffect(() => {
    if (mode === "flip" && allSized) center();
  }, [mode, allSized, cssPixels, box, firstChanged]);

  // A hunk can be somewhere else in the golden, so keep the one being looked at still when flipping,
  // which is what makes a flip show it changing and not the page jumping.
  const flippedFrom = useRef(layer);
  useLayoutEffect(() => {
    const from = flippedFrom.current;
    flippedFrom.current = layer;
    if (from === layer || focusedGroup === null) return;
    const [was, now] = [boxOn(focusedGroup, hunkLayer(from)), boxOn(focusedGroup, hunkLayer(layer))];
    if (was !== null && now !== null) viewport.current?.scrollBy((now.x - was.x) * cssPixels, (now.y - was.y) * cssPixels);
  }, [layer]);

  const goToHunk = (index: number | null) => {
    if (index === null) return;
    setFocused(index);
    const box = boxOn(groups[index]!, hunkLayer(layer));
    if (mode === "flip") {
      if (box !== null) goToBox(box);
    } else section.current?.querySelector(`[data-hunk="${index}"]`)?.scrollIntoView({ block: "center" });
  };

  const sourceOn = (on: Layer) => sources.find(({ name }) => name === on);
  const hashOn = (on: Layer) => sourceOn(on)?.hash ?? null;

  const outlinesOn = (on: Layer, size: Size | undefined) =>
    size !== undefined && (
      <>
        {outlined && <HunkOutlines groups={groups} layer={hunkLayer(on)} size={size} selection={selection} />}
        <NoteBoxes notes={sourceOn(on)?.boxable === false ? [] : storyNotes.filter(({ imageHash: noted }) => noted === hashOn(on))} drawn={mode === "flip" ? drawn : null} size={size} />
      </>
    );

  const boxable = shown?.boxable ?? true;
  const drawnBox = boxable ? drawn : null;
  const selectedBoxes = boxable ? [...selected].flatMap((index) => boxOn(groups[index]!, hunkLayer(layer)) ?? []) : [];
  const noteBox = drawnBox ?? (selectedBoxes.length === 0 ? null : selectedBoxes.reduce(hull));
  // The notes this story's rejected with: on its very image, as `rejectedStories` has it.
  const rejectedWith = storyNotes.filter(({ imageHash: noted }) => noted === imageHash);

  const addNote = async (text: string) => {
    const saved = await feedback.add({ story, batchId, imageHash: hashOn(layer), box: noteBox, text });
    if (saved) {
      clearDrawn();
      setSelected(new Set());
    }
    return saved;
  };
  const stopRejecting = () => {
    setRejectingStory(null);
    clearDrawn();
  };

  const hasDiffLayer = sources.some(({ name }) => name === "diff");
  const hasNotedLayer = sources.some(({ name }) => name === "noted");

  useHotkeys({
    s: () => {
      if (canFlip) setMode("side");
    },
    f: () => {
      if (!canFlip) return;
      if (mode === "side") setMode("flip");
      else setLayer(layer === "current" ? compared!.layer : "current");
    },
    d: () => {
      if (!hasDiffLayer) return;
      setMode("flip");
      setLayer("diff");
    },
    z: () => {
      if (sources.length === 0) return;
      pickZoom(zoomOptions[(zoomOptions.indexOf(oneImage ? zoomShown : zoom) + 1) % zoomOptions.length]!);
    },
    c: center,
    r: reject,
    w: () => {
      if (!hasNotedLayer) return;
      setMode("flip");
      setLayer(layer === "noted" ? "current" : "noted");
    },
    n: () => goToHunk(stepped(focused, groups.length, 1)),
    p: () => goToHunk(stepped(focused, groups.length, -1)),
    x: () => {
      if (groups.length === 0) return;
      toggle(focused ?? 0);
      if (focused === null) goToHunk(0);
    },
  });

  if (sources.length === 0) {
    return (
      <Text as="p" className="selfie-muted">
        There's no image to show.
      </Text>
    );
  }

  return (
    <Stack as="section" aria-label="Images" gap="condensed" ref={section}>
      {groups.length > 0 && <HunkList groups={groups} selection={selection} onGo={goToHunk} outlined={outlined} onOutlined={setOutlined} />}
      {rejecting && (
        <RejectionWindow
          key={story}
          story={story}
          notes={rejectedWith}
          movesOn={movesOn}
          writing={writing}
          onSave={addNote}
          onNext={() => {
            stopRejecting();
            onRejected?.();
          }}
          onCancel={stopRejecting}
        />
      )}
      <Stack direction="horizontal" wrap="wrap" align="end" gap="normal">
        {!oneImage && (
          <SegmentedControl aria-label="How to compare the images" onChange={(index) => setMode(index === 0 ? "side" : "flip")}>
            <SegmentedControl.Button selected={mode === "side"}>Side by side</SegmentedControl.Button>
            <SegmentedControl.Button selected={mode === "flip"}>Stacked</SegmentedControl.Button>
          </SegmentedControl>
        )}
        {(mode === "flip" || oneImage) && (
          <>
            {sources.length > 1 && (
              <SegmentedControl aria-label="Which image to show" onChange={(index) => setLayer(sources[index]!.name)}>
                {sources.map(({ name, words }) => (
                  <SegmentedControl.Button key={name} selected={layer === name}>
                    {words}
                  </SegmentedControl.Button>
                ))}
              </SegmentedControl>
            )}
            <SegmentedControl aria-label="Zoom" onChange={(index) => pickZoom(zoomOptions[index]!)}>
              {zoomOptions.map((value) => (
                <SegmentedControl.Button key={value} selected={zoomShown === value}>
                  {zoomWords(value)}
                </SegmentedControl.Button>
              ))}
            </SegmentedControl>
            {box !== null && (
              <Button onClick={center} trailingVisual={() => <Keys keys="c" />}>
                Center on the change
              </Button>
            )}
          </>
        )}
      </Stack>
      <Text as="p" className="selfie-muted selfie-small">
        {mode === "flip" ? (
          <>
            Showing {captioned ? <strong>{shownWords.toLowerCase()}</strong> : "the image"}
            {shownSize === undefined ? "" : `, ${shownSize.width}×${shownSize.height}`} rendered at {scale}×,{" "}
            {zoom === "size" ? "at its actual size." : `with one image pixel ${zoom} device ${zoom === 1 ? "pixel" : "pixels"} wide.`}{" "}
            {canFlip && (
              <>
                <Keys keys="f" /> flips current and {sourceOn(compared!.layer)?.words.toLowerCase()}.{" "}
              </>
            )}
            {hasDiffLayer && (
              <>
                <Keys keys="d" /> shows the diff.{" "}
              </>
            )}
            {hasNotedLayer && (
              <>
                <Keys keys="w" /> shows the image when noted.{" "}
              </>
            )}
            <Keys keys="z" /> zooms.
            {canFlip && (
              <>
                {" "}
                <Keys keys="s" /> goes back.
              </>
            )}
          </>
        ) : oneImage ? (
          <>
            Scaled to fit. Pick the image, or press <Keys keys="z" />, to zoom.
          </>
        ) : (
          <>
            Scaled to fit. Pick an image, or press <Keys keys="f" />, to stack them.
          </>
        )}
      </Text>
      {hasDiffLayer && patched === null && highlight.error !== null && (
        <Text as="p" className="selfie-muted selfie-small">
          The diff couldn't be drawn here, so it shows the current image: <ErrorText error={highlight.error} />
        </Text>
      )}
      {mode === "side" ? (
        <div className="selfie-panes" data-count={sources.length}>
          {/* Keyed by image, so an added story never shows the last one's image while its own loads. */}
          {sources.map(({ name, src, words, sized, pending }) => (
            <Pane
              key={`${name}:${src}`}
              words={words}
              src={src}
              story={story}
              captioned={captioned}
              openLabel={oneImage ? "Show the image at its actual size" : `Show the ${name} image stacked`}
              onOpen={() => {
                if (oneImage) {
                  pickZoom("size");
                } else {
                  setLayer(name);
                  setMode("flip");
                }
              }}
              onLoad={rememberSize(sized)}
              pending={pending}
            >
              {outlinesOn(name, sizes[sized])}
            </Pane>
          ))}
        </div>
      ) : (
        <div className="selfie-viewport" ref={viewport} tabIndex={0} role="group" aria-label={`${shownWords} image, ${zoomWords(zoom).toLowerCase()}. Scroll to pan.`}>
          <div className="selfie-stack" {...(boxable ? drawing : {})} style={shownSize === undefined ? undefined : { width: shownSize.width * cssPixels, height: shownSize.height * cssPixels }}>
            {sources.map(({ name, src, sized, pending }) => {
              const size = sizes[sized];
              return (
                <img
                  key={`${name}:${src}`}
                  src={src}
                  alt={name === layer ? `${shownWords} image of ${story}` : ""}
                  className="selfie-layer"
                  draggable={false}
                  style={{
                    visibility: name === layer ? "visible" : "hidden",
                    // Blocks stay even only at a whole number of device pixels, so anything else is smoothed.
                    imageRendering: Number.isInteger(devicePixels) ? "pixelated" : "auto",
                    ...(size === undefined ? {} : { width: size.width * cssPixels, height: size.height * cssPixels }),
                  }}
                  onLoad={rememberSize(sized)}
                  data-pending={pending || undefined}
                />
              );
            })}
            {outlinesOn(layer, shownSize)}
          </div>
        </div>
      )}
    </Stack>
  );
}
