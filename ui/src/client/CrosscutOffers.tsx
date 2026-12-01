// The changes that repeat across stories, to accept once instead of looking at each.
import { Banner, Button, Details, Heading, ProgressBar, Stack, Text, useDetails } from "@primer/react";
import { ScrollableRegion } from "@primer/react/experimental";
import { useEffect, useState, type ReactNode } from "react";
import type { RenderRow } from "../shared/api.ts";
import type { Crosscut, CrosscutExample, CrosscutSide } from "../shared/crosscuts.ts";
import { describeBox, isEmptyBox } from "../shared/hunks.ts";
import { plural } from "../shared/plural.ts";
import { imageUrl } from "./api.ts";
import { BulkDialog } from "./BulkDialog.tsx";
import type { CrosscutState } from "./crosscuts.ts";
import { showQuery, targetsOf } from "./filter.ts";
import type { BatchState } from "./hooks.ts";
import { Pane, placed, share } from "./ImageCompare.tsx";
import { useRejected } from "./rejected.ts";
import { ReviewUndecided, type Undecided } from "./ReviewUndecided.tsx";
import { AppLink, navigate, storyPath } from "./router.tsx";
import { stepped } from "./selection.ts";
import { KindLabel, sizeChangeWords } from "./words.tsx";

/** How much around a change to show, since a few pixels mean nothing by themselves. */
const CONTEXT = 12;
const MAX_WIDTH = 880;
const MAX_HEIGHT = 96;
/** As close as is any use, and past this a crop of a few pixels would be blocks. */
const MAX_SCALE = 4;

/** Where a crop looks: the first place, since a crosscut's pixels are the same in all of them. */
const firstBox = ({ boxes }: CrosscutSide) => boxes[0]!;

function regionOf(side: CrosscutSide) {
  const { image } = side;
  const box = firstBox(side);
  const x = Math.max(box.x - CONTEXT, 0);
  const y = Math.max(box.y - CONTEXT, 0);
  return { x, y, width: Math.min(box.x + box.width + CONTEXT, image.width) - x, height: Math.min(box.y + box.height + CONTEXT, image.height) - y };
}

/** One scale for both sides, so they compare. A whole number when enlarging, so pixels stay even. */
function scaleOf({ golden, current }: CrosscutExample): number {
  const sides = [golden, current].map(regionOf);
  const fit = Math.min(MAX_WIDTH / Math.max(...sides.map(({ width }) => width)), MAX_HEIGHT / Math.max(...sides.map(({ height }) => height)), MAX_SCALE);
  return fit < 1 ? fit : Math.floor(fit);
}

/** As shares of what's shown, so a crop too wide for the page can narrow with it. */
function Crop({ label, side, scale }: { label: string; side: CrosscutSide; scale: number }) {
  const { image, hash } = side;
  const box = firstBox(side);
  const region = regionOf(side);
  return (
    <figure className="selfie-crosscut-crop">
      <figcaption className="selfie-muted selfie-small">{label}</figcaption>
      {isEmptyBox(box) ? (
        <Text className="selfie-muted selfie-small">Nothing</Text>
      ) : (
        <div className="selfie-crosscut-window" style={{ width: region.width * scale, aspectRatio: `${region.width} / ${region.height}` }}>
          <img
            src={imageUrl(hash)}
            alt={`${label}, ${describeBox(box)}`}
            loading="lazy"
            decoding="async"
            style={{
              left: share(-region.x, region.width),
              top: share(-region.y, region.height),
              width: share(image.width, region.width),
              height: share(image.height, region.height),
              imageRendering: scale > 1 ? "pixelated" : "auto",
            }}
          />
          <div className="selfie-crosscut-box" style={placed({ ...box, x: box.x - region.x, y: box.y - region.y }, region)} />
        </div>
      )}
    </figure>
  );
}

function CrosscutCrops({ example }: { example: CrosscutExample }) {
  const scale = scaleOf(example);
  return (
    <div className="selfie-crosscut-crops">
      <Crop label="Before" side={example.golden} scale={scale} />
      <Crop label="After" side={example.current} scale={scale} />
    </div>
  );
}

/** Through the stories a crosscut would touch, as they really look, before saying yes to all of them. */
function CrosscutExamples({ crosscut, batchId }: { crosscut: Crosscut; batchId: string }) {
  const { examples, kind } = crosscut;
  const [wanted, setWanted] = useState<string | null>(null);
  // Deciding on an image takes it out of here, so this may not find it any more.
  const at = Math.max(examples.findIndex(({ story }) => story === wanted), 0);
  const example = examples[at]!;
  const href = storyPath(batchId, example.story, showQuery("changed"));
  const step = (by: 1 | -1) => setWanted(examples[stepped(at, examples.length, by)!]!.story);

  return (
    <Stack gap="condensed">
      <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap" role="group" aria-label="The snapshots this crosscut is in">
        <Button size="small" onClick={() => step(-1)}>
          Previous
        </Button>
        <Button size="small" onClick={() => step(1)}>
          Next
        </Button>
        <Text className="selfie-muted selfie-small">
          {at + 1} of {examples.length}
        </Text>
        <AppLink href={href}>{example.story}</AppLink>
        {example.near && <Text className="selfie-muted selfie-small">{NEAR_WORDS}</Text>}
      </Stack>
      <CrosscutCrops example={example} />
      <div className="selfie-crosscut-whole">
        {(
          [
            ["Before", example.golden],
            ["After", example.current],
          ] as const
        ).map(([label, side]) => (
          <Pane key={`${label}-${side.hash}`} words={label} src={imageUrl(side.hash)} story={example.story} captioned openLabel={`Open ${example.story}`} onOpen={() => navigate(href)}>
            <div className="selfie-outlines" aria-hidden="true">
              {side.boxes.map((box) => (
                <div key={`${box.x},${box.y}`} className="selfie-hunk" data-kind={kind} style={placed(box, side.image)} />
              ))}
            </div>
          </Pane>
        ))}
      </div>
    </Stack>
  );
}

/** A crosscut that isn't the one open, with a way to open it. */
function ClosedCrosscut({ crosscut, onOpen }: { crosscut: Crosscut; onOpen: () => void }) {
  return (
    <Stack gap="condensed">
      <CrosscutCrops example={crosscut.examples[0]!} />
      <div>
        <Button size="small" onClick={onOpen}>
          Look through {plural(crosscut.examples.length, "snapshot")}
        </Button>
      </div>
    </Stack>
  );
}

const NEAR_WORDS = "Not the same pixels: within a level of them in every channel";

/** A crosscut, and what can be done with it. */
function CrosscutRow({ crosscut, children, more }: { crosscut: Crosscut; children: ReactNode; more: ReactNode }) {
  const { golden, current } = crosscut.examples[0]!;
  const near = crosscut.examples.filter((example) => example.near).length;
  return (
    <li>
      <Stack gap="condensed">
        <Stack direction="horizontal" align="start" justify="space-between" wrap="wrap" gap="condensed">
          <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
            <Text weight="semibold">{plural(crosscut.examples.length, "snapshot")}</Text>
            <KindLabel kind={crosscut.kind} />
            <Text className="selfie-muted selfie-small">{sizeChangeWords(firstBox(golden), firstBox(current))}</Text>
            {near > 0 && <Text className="selfie-muted selfie-small">{near} within a level of the rest</Text>}
          </Stack>
          {children}
        </Stack>
        {more}
      </Stack>
    </li>
  );
}

function AcceptedCrosscuts({ crosscuts }: { crosscuts: CrosscutState }) {
  const { getDetailsProps } = useDetails({ closeOnOutsideClick: false });
  return (
    <Details {...getDetailsProps()} className="selfie-details">
      <summary>{plural(crosscuts.taken.length, "crosscut")} accepted in this browser</summary>
      <Text as="p" className="selfie-muted selfie-small">
        Undoing one brings its hunks back. Any approval it led to stays, and is undone on that story's own page.
      </Text>
      <ul className="selfie-attention">
        {crosscuts.taken.map((crosscut) => (
          <CrosscutRow key={crosscut.key} crosscut={crosscut} more={<CrosscutCrops example={crosscut.examples[0]!} />}>
            <Button size="small" onClick={() => crosscuts.undo(crosscut)}>
              Undo
            </Button>
          </CrosscutRow>
        ))}
      </ul>
    </Details>
  );
}

export function CrosscutOffers({ crosscuts, state, batchId, undecided }: { crosscuts: CrosscutState; state: BatchState; batchId: string; undecided: Undecided }) {
  const [pending, setPending] = useState<{ readonly crosscut: Crosscut; readonly rows: readonly RenderRow[] } | null>(null);
  // Set once an accept has gone through, and cleared once what it left is known.
  const [movingOn, setMovingOn] = useState(false);
  const { progress, missed, offers, taken } = crosscuts;
  // One's always open, so accepting one moves on to the next to look at.
  const open = offers.find(({ key }) => key === crosscuts.lookingThrough) ?? offers[0];
  const reviewHref = undecided.href;
  const rejected = useRejected();

  // Once the last one is accepted, what's left is a story at a time, as approving one moves on to the next.
  useEffect(() => {
    if (!movingOn) return;
    setMovingOn(false);
    if (offers.length === 0 && reviewHref !== null) navigate(reviewHref);
  }, [movingOn, offers, reviewHref]);

  if (progress !== null) {
    return (
      <Stack gap="condensed" role="status">
        <Text className="selfie-muted">Looking for changes that repeat across stories.</Text>
        <ProgressBar progress={progress} aria-label="Looking for changes that repeat across stories" />
      </Stack>
    );
  }
  if (offers.length === 0 && taken.length === 0 && missed === 0) return null;

  const pick = (crosscut: Crosscut) => {
    // A rejected image waits on the agent, so a crosscut never approves it.
    const rows = crosscuts.finishes(crosscut).filter(({ story }) => !rejected.has(story));
    if (rows.length > 0) {
      setPending({ crosscut, rows });
      return;
    }
    crosscuts.accept(crosscut);
    setMovingOn(true);
  };

  const confirm = async (confirmed: boolean) => {
    const chosen = pending;
    setPending(null);
    if (!confirmed || chosen === null) return;
    crosscuts.accept(chosen.crosscut);
    if (await state.decide("approved", targetsOf(chosen.rows))) setMovingOn(true);
  };

  return (
    <Stack as="section" aria-labelledby="crosscuts-heading" gap="condensed">
      <Heading as="h3" id="crosscuts-heading" variant="small">
        Repeated changes
      </Heading>
      {missed > 0 && (
        <Banner
          variant="warning"
          title={`Couldn't look at ${plural(missed, "changed story", "changed stories")}`}
          description="So a repeated change may be missing here, or be in more stories than it says."
          primaryAction={<Banner.PrimaryAction onClick={crosscuts.retry}>Look again</Banner.PrimaryAction>}
        />
      )}
      {offers.length > 0 && (
        <>
          <Text as="p" className="selfie-muted">
            These are the same pixels, changed the same way, in several stories, or within a level of them where it says so. Accepting one draws it onto each golden in this browser, so what's left is less to look at, and approves any image with nothing left.
          </Text>
          <ScrollableRegion className="selfie-crosscuts" aria-label="Changes that repeat across stories">
            <ul className="selfie-attention">
              {offers.map((crosscut) => (
                <CrosscutRow key={crosscut.key} crosscut={crosscut} more={crosscut === open ? <CrosscutExamples crosscut={crosscut} batchId={batchId} /> : <ClosedCrosscut crosscut={crosscut} onOpen={() => crosscuts.lookThrough(crosscut.key)} />}>
                  <Button disabled={state.busy} onClick={() => pick(crosscut)}>
                    Accept this crosscut to all affected snapshots
                  </Button>
                </CrosscutRow>
              ))}
            </ul>
          </ScrollableRegion>
        </>
      )}
      {offers.length === 0 && taken.length > 0 && reviewHref !== null && (
        <Stack direction="horizontal" align="center" justify="space-between" wrap="wrap" gap="condensed">
          <Text>Every crosscut is accepted, and what's left is a story at a time.</Text>
          <ReviewUndecided undecided={undecided} />
        </Stack>
      )}
      {taken.length > 0 && <AcceptedCrosscuts crosscuts={crosscuts} />}
      {pending !== null && (
        <BulkDialog
          rows={pending.rows}
          why={
            <>
              Accepting this crosscut leaves nothing different in these images, which approves them.
              {pending.crosscut.examples.length > pending.rows.length && ` The other ${plural(pending.crosscut.examples.length - pending.rows.length, "snapshot")} will just show less.`}
            </>
          }
          onClose={(confirmed) => void confirm(confirmed)}
        />
      )}
    </Stack>
  );
}
