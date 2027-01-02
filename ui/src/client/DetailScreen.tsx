// One render: its images, its numbers, and its decision, with the keyboard doing most of the work.
import { CheckIcon, UndoIcon, XIcon } from "@primer/octicons-react";
import { Banner, Button, Dialog, RelativeTime, Stack, Text, LinkButton } from "@primer/react";
import { AriaStatus } from "@primer/react/experimental";
import { useEffect, useMemo, useRef, useState } from "react";
import { findRenames } from "../shared/renames.ts";
import { isApproved, isDecidable, isUndecided } from "selfie-store";
import type { DecisionKind, OpenPullRequest, PixelDiff, BatchView, RenderRow } from "../shared/api.ts";
import { imageUrl } from "./api.ts";
import { useRecord } from "./records.ts";
import { imageAt } from "./painting.ts";
import { imagesOf, type Images } from "./sides.ts";
import { prepareNext, usePatchedGolden, type CrosscutState, type PatchedGolden } from "./crosscuts.ts";
import { prepareLineup } from "./differ.ts";
import { canDecide, onlookerSays, signInHref } from "./base.ts";
import { approving } from "./approving.ts";
import { decisionRowOf, parseFilter, readErrorFor, rowsFor, targetsOf, type StoryNavigation } from "./filter.ts";
import { useHotkeys, useRejecting, useTitle, type BatchState } from "./hooks.ts";
import type { FeedbackState } from "./keptNotes.ts";
import { ImageCompare } from "./ImageCompare.tsx";
import { Keys, Keyed } from "./Keys.tsx";
import { AppLink, batchPath, go, here, navigate, storyPath } from "./router.tsx";
import { ActionFailure, ErrorText } from "./ActionFailure.tsx";
import { LiveStories, StorybookLinkTo, type LiveControl } from "./LiveStories.tsx";
import { LoadFailure, Loading } from "./Status.tsx";
import { InTopBar } from "./TopBar.tsx";
import type { Crosscut } from "../shared/crosscuts.ts";
import { isLayoutOnly, mergeDistanceOf } from "../shared/hunks.ts";
import { plural } from "../shared/plural.ts";
import { comparedImage, newestNotedImage } from "../shared/notes.ts";
import { BackToPullRequest, DecisionLabel, Sha, StateLabel } from "./words.tsx";

/** What a story may have for a key to act on: an image, more than one, and the image a note is on. */
type Need = "image" | "images" | "noted";

/** Each key, what it does, and what a story has to have for it to do anything. */
const SHORTCUTS: readonly (readonly [string, string, Need | null])[] = [
  ["j", "Next story", null],
  ["k", "Previous story", null],
  ["a", "Approve, then go to the next undecided", null],
  ["r", "Reject: write notes on what's wrong, for your agent, on the image, or on the live story the pointer is over, as it is", null],
  ["f", "Flip between golden and current, or hold it to look at the other one", "images"],
  ["s", "Both images, beside each other", "images"],
  ["z", "Closer, where the pointer is, and back to all of it", "image"],
  ["n", "Next change, or next part of them", "images"],
  ["p", "Previous change, or previous part", "images"],
  ["l", "Open or close the live stories", null],
  ["w", "Show the image a note was written on", "noted"],
  ["u", "Up to the batch, or to where this commit stands", null],
  ["?", "This list", null],
];

function ShortcutsDialog({ has, onClose }: { readonly has: Readonly<Record<Need, boolean>>; readonly onClose: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} width="large">
      <dl className="selfie-shortcuts">
        {SHORTCUTS.filter(([, , need]) => need === null || has[need]).map(([key, words]) => (
          <div key={key}>
            <dt>
              <Keys keys={key} />
            </dt>
            <dd>{words}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

function Notes({ row, diff, renamedFrom, renamedTo, approvedIn }: { row: RenderRow; diff: PixelDiff | null; renamedFrom?: string | undefined; renamedTo?: string | undefined; approvedIn?: string | undefined }) {
  return (
    <>
      {row.state === "failed" && (
        <Banner variant="critical" title="This story failed" description={<code className="selfie-pre">{row.failure ?? "No message was recorded."}</code>} />
      )}
      {row.state === "added" && renamedFrom !== undefined && (
        <Banner
          variant="info"
          title="Renamed story"
          description={
            <>
              This image is the very one approved for <code>{renamedFrom}</code>, and this batch doesn't have that story. Approving this and the removal of that story moves the approval to its new name.
            </>
          }
        />
      )}
      {row.state === "removed" && renamedTo !== undefined && (
        <Banner variant="info" title="Renamed story" description={<>The added story <code>{renamedTo}</code> has this very image, so it looks to have been renamed.</>} />
      )}
      {row.state === "unchanged" && <Banner variant="info" title="Unchanged" description="This image is the same as what's approved." />}
      {approvedIn !== undefined && (
        <Banner
          variant="info"
          title="Approved earlier"
          description={
            <>
              This is what this commit's history changed, and it reads as unchanged in this batch, since it's what's approved now.{" "}
              <AppLink inline href={storyPath(approvedIn, row.story)}>
                See it on the batch it was approved on
              </AppLink>
              .
            </>
          }
        />
      )}
      {diff !== null && isLayoutOnly(diff) && (
        <Banner variant="info" title="Moved and spacing only" description="Everything in this image is in the golden too, and only where it sits changed. That can still be a bug, so it needs a decision like any other." />
      )}
    </>
  );
}

const NOTHING_ACCEPTED: ReadonlySet<string> = new Set();
const NO_OFFERS: readonly Crosscut[] = [];

/** Says what's here is a crosscut, offered to accept in every story at once, and the way to it. */
function OfferedBanner({ offered, onLookThrough }: { offered: readonly Crosscut[]; onLookThrough: (key: string) => void }) {
  const [first] = offered;
  if (first === undefined) return null;
  // Each story is in a crosscut once, and this one's among them.
  const others = first.examples.length - 1;
  return (
    <Banner
      variant="info"
      title={offered.length === 1 ? `A change here is in ${plural(others, "other story", "other stories")} too` : `Changes here are in other stories too, as ${offered.length} crosscuts`}
      description="Accepting it on the batch's page takes it out of each of them at once, and approves any that has nothing else."
      primaryAction={<Banner.PrimaryAction onClick={() => onLookThrough(first.key)}>Look through {offered.length === 1 ? "it" : "the first"}</Banner.PrimaryAction>}
    />
  );
}

/** Says the golden on screen isn't the one on record, and how to see that one. */
function PatchedBanner({ patched, shown, onShown }: { patched: PatchedGolden; shown: boolean; onShown: (shown: boolean) => void }) {
  return (
    <Banner
      variant="info"
      title={patched.diff.hunks.length === 0 ? "Accepted crosscuts account for every difference" : "Accepted crosscuts account for part of this"}
      description="They're drawn onto the golden on this page, in this browser, and the golden on record hasn't changed."
      primaryAction={<Banner.PrimaryAction onClick={() => onShown(!shown)}>{shown ? "Show the golden on record" : "Show with crosscuts"}</Banner.PrimaryAction>}
    />
  );
}

export function DetailScreen({
  state,
  view,
  story,
  search,
  feedback,
  navigation,
  liveStories,
  rejecting,
  crosscuts,
  pullRequest = null,
}: {
  state: BatchState;
  view: BatchView;
  story: string;
  search: string;
  feedback: FeedbackState;
  navigation: StoryNavigation;
  /** Whether the live stories are open, if it's kept above this screen, which a new batch starts afresh. */
  liveStories?: readonly [boolean, (open: boolean) => void];
  /** The story the rejection window is open on, if it's kept above this screen, as for a story someone rejects before it has a render. */
  rejecting?: readonly [string | null, (story: string | null) => void];
  /** What's accepted and offered on this batch, which only its own pages have. */
  crosscuts?: Pick<CrosscutState, "accepted" | "offers" | "lookThrough">;
  /** In the cloud, the batch's branch's open pull request, which is where to go once every image has a decision. */
  pullRequest?: OpenPullRequest | null;
}) {
  const { unchanged, loadUnchanged } = state;
  const filter = useMemo(() => parseFilter(search), [search]);
  const renames = useMemo(() => findRenames(view.rows), [view.rows]);
  const inRows = view.rows.find((candidate) => candidate.story === story);
  const source = rowsFor(filter.show, view.rows, state);
  const found = source?.find((candidate) => candidate.story === story) ?? inRows;
  const needsUnchanged = (filter.show === "unchanged" || (source !== null && found === undefined)) && unchanged === null;
  useEffect(() => {
    if (needsUnchanged) loadUnchanged();
  }, [needsUnchanged, loadUnchanged]);

  const row = source === null ? null : (found ?? unchanged?.find((candidate) => candidate.story === story) ?? null);
  const sinceRow = state.sinceBase?.rows.find((candidate) => candidate === row);
  const approvedIn = state.approvedSince?.rows.find((candidate) => candidate === row)?.approvedIn ?? sinceRow?.approvedIn ?? undefined;
  const { previous, next, nextStory, nextUndecided, list: listHref } = navigation;

  const [helpOpen, setHelpOpen] = useState(false);
  // Here, since the images below come and go while a story is found, and that asks for nothing.
  const ownRejecting = useRejecting(story);
  const [rejectingStory, setRejectingStory] = rejecting ?? ownRejecting;
  const writing = useRef<HTMLTextAreaElement>(null);
  // What `r` does over a live story, which is to write a note on it as it is.
  const live = useRef<LiveControl | null>(null);
  const reject = () => {
    if (live.current?.reject()) return;
    setRejectingStory(story);
    writing.current?.focus();
  };
  const [message, setMessage] = useState("");
  // Here, so that it stays as it is from story to story, like how someone's looking at the images.
  const ownLiveOpen = useState(false);
  const [liveOpen, setLiveOpen] = liveStories ?? ownLiveOpen;

  // The record of the very pair on screen, which may be with the image a note was written on.
  const notedImage = newestNotedImage(feedback.notes, story);
  const compared = row === null ? null : comparedImage(row, notedImage);
  const comparedWithNote = compared?.layer === "noted";
  const changedPair = row !== null && row.imageHash !== null && compared !== null && (row.state === "changed" || comparedWithNote);
  const { record } = useRecord(changedPair ? { current: row.imageHash!, golden: compared.hash } : null);
  const recordedDiff = record?.diff ?? null;
  // Only what this batch lists takes a decision, which a row from another comparison of the very same image
  // goes to, and a crosscut is only ever accepted on the batch's own row.
  const ownDecidable = row !== null && row === inRows && isDecidable(row.state);
  const decisionRow = ownDecidable ? row : row !== null && sinceRow !== undefined ? decisionRowOf(row, view.rows) : null;
  const decidable = decisionRow !== null;
  const accepted = crosscuts?.accepted ?? NOTHING_ACCEPTED;
  const mergeDistance = mergeDistanceOf(view);
  const patched = usePatchedGolden(row, ownDecidable ? accepted : NOTHING_ACCEPTED, mergeDistance);
  const offers = crosscuts?.offers ?? NO_OFFERS;
  const offered = useMemo(
    () => (ownDecidable && isUndecided(row) ? offers.filter(({ examples }) => examples.some((example) => example.story === row.story)) : NO_OFFERS),
    [ownDecidable, row, offers],
  );
  const lookThrough = (key: string) => {
    crosscuts!.lookThrough(key);
    navigate(batchPath(view.batch.id));
  };
  // Here, so that it stays as it is from story to story, like how someone's looking at the images.
  const [crosscutsShown, setCrosscutsShown] = useState(true);
  const applied = crosscutsShown ? patched : null;
  const diff = applied?.diff ?? recordedDiff;
  const [flipping, setFlipping] = useState(false);

  // The next story's images and how they line up are likely wanted within seconds, so have them ready. Across many
  // batches, what comes next may not be in this one, and then it just loads when it's asked for.
  // Only where someone's likeliest to go has its pixels worked on, which is where deciding goes, while this one waits on
  // that. The worker does one pair at a time, so another's would hold that up.
  const following = decisionRow !== null && isUndecided(decisionRow) && nextUndecided !== null ? nextUndecided.story : nextStory;
  const preloading = useMemo(() => view.rows.find((candidate) => candidate.story === following) ?? null, [view.rows, following]);
  const alsoNext = useMemo(() => view.rows.find((candidate) => candidate.story === nextStory) ?? null, [view.rows, nextStory]);
  useEffect(() => {
    for (const hash of [preloading?.imageHash, preloading?.goldenHash, alsoNext?.imageHash, alsoNext?.goldenHash]) {
      if (hash != null) imageAt(imageUrl(hash)).catch(() => undefined);
    }
  }, [preloading, alsoNext]);
  useEffect(() => {
    if (preloading === null) return;
    const { imageHash, goldenHash } = preloading;
    if (preloading.state === "changed" && imageHash !== null && goldenHash !== null) prepareLineup(imageHash, goldenHash, { patch: null, mergeDistance });
    prepareNext(preloading, accepted, mergeDistance);
  }, [preloading, accepted, mergeDistance]);

  const mayDecide = canDecide(view);
  // There's another undecided change to go to from deciding on this one.
  const movesOn = decidable && nextUndecided !== null;
  const decide = async (decision: DecisionKind) => {
    if (row === null) return;
    if (!mayDecide) {
      setMessage(view.onlooker === null ? "Sign in to approve." : `${onlookerSays(view)}.`);
      return;
    }
    if (!decidable) {
      setMessage(approvedIn !== undefined ? "This was approved on another batch, so it takes no decision here." : row.state === "unchanged" ? "An unchanged image needs no decision." : "This story failed, so it takes no decision. Fix it and render again.");
      return;
    }
    // On to the next undecided at once, since in the cloud a decision's answer takes seconds, and one that doesn't go through is
    // said on whatever page someone's on by then. Undoing an approval stays, since it's likely to be looked at again.
    const goesOn = decision === "approved" && movesOn;
    const answered = goesOn ? approving(view.batch.id, row.story) : () => undefined;
    if (goesOn) go(nextUndecided.href);
    const asked = here();
    const recorded = await state.decide(decision, targetsOf([decisionRow!])).finally(answered);
    // What it says is for the page as it was, which someone may have left while it was on its way.
    if (!recorded || here() !== asked) return;
    setMessage(decision === "undone" ? `Undid the approval of ${row.story}.` : goesOn ? `Approved ${row.story}.` : `Approved ${row.story}. That's the last one here.`);
  };

  useTitle(story);
  useHotkeys({
    j: () => go(next),
    k: () => go(previous),
    a: () => void decide("approved"),
    u: () => navigate(listHref),
    l: () => {
      // They're with both images.
      if (flipping) setFlipping(false);
      setLiveOpen(flipping || !liveOpen);
    },
    "?": () => setHelpOpen(true),
  });

  if (row === null) {
    if (source === null || unchanged === null) {
      const unread = readErrorFor(source === null ? filter.show : "unchanged", state);
      return unread !== null ? <LoadFailure error={unread} /> : <Loading label="Finding this story" />;
    }
    return <Banner variant="warning" title="This batch has no such story" description={<AppLink href={listHref}>Back to the batch</AppLink>} />;
  }

  const finished = view.counts.undecided === 0 && next === null && filter.show === "undecided";
  const renamedFrom = renames.get(row.story);

  const rejected = () => {
    setMessage(movesOn ? `Rejected ${row.story}. On to the next.` : `Rejected ${row.story}.`);
    if (movesOn) go(nextUndecided.href);
  };
  const images = imagesOf(row, notedImage, applied?.golden ?? null);
  // A flip has all of the page below the top bar, for the images.
  const filled = flipping && images.others.length > 0;
  return (
    <div className="selfie-story" data-filled={filled || undefined}>
      <InTopBar slot="actions">
        {row.state === "failed" && <Text className="selfie-muted">Fix it and render again</Text>}
        {decidable && (
          <>
            {isApproved(decisionRow) ? (
              <span className="selfie-bar-approved">
                <CheckIcon /> Approved
              </span>
            ) : (
              // Rejecting stays in this browser until it's copied, so it needs nobody signed in.
              <Button variant="danger" leadingVisual={XIcon} onClick={reject}>
                <Keyed keys="r">Reject</Keyed>
              </Button>
            )}
            {!mayDecide ? (
              view.onlooker === null && <LinkButton href={signInHref()}>Sign in to approve</LinkButton>
            ) : isApproved(decisionRow) ? (
              <Button leadingVisual={UndoIcon} onClick={() => void decide("undone")}>
                Undo approval
              </Button>
            ) : (
              <Button variant="primary" leadingVisual={CheckIcon} onClick={() => void decide("approved")}>
                <Keyed keys="a" onPrimary>Approve</Keyed>
              </Button>
            )}
          </>
        )}
      </InTopBar>

      {filled ? (
        <AriaStatus key={message} className="selfie-said">{message}</AriaStatus>
      ) : (
        <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
          <StateLabel state={row.state} />
          <DecisionLabel row={row} />
          {isDecidable(row.state) && row.decision !== null && (
            <Text className="selfie-muted">
              by {row.decision.actor}, <RelativeTime date={new Date(row.decision.at)} />.
            </Text>
          )}
          {decisionRow?.state === "added" && !comparedWithNote && renamedFrom === undefined && <Text className="selfie-muted">Nothing has been approved for this story yet. Approving makes this image what later batches compare with.</Text>}
          {decisionRow?.state === "removed" && <Text className="selfie-muted">This story was approved, and this batch doesn't have it. Approving says it's meant to be gone, so later batches stop asking.</Text>}
          {decidable && !mayDecide && view.onlooker !== null && <Text className="selfie-muted">{onlookerSays(view)}.</Text>}
          <StorybookLinkTo row={row} view={view} />
          <AriaStatus className="selfie-muted">{message}</AriaStatus>
        </Stack>
      )}

      <ActionFailure state={state} />
      {finished && (
        <Banner
          variant="success"
          title="Every image has a decision"
          description={
            pullRequest !== null ? (
              <BackToPullRequest pullRequest={pullRequest} />
            ) : (
              <>
                <AppLink inline href={listHref}>
                  Back to the list
                </AppLink>
                .
              </>
            )
          }
        />
      )}
      {!filled && (
        <>
          {comparedWithNote ? (
            <Banner variant="info" title="Compared with the image when noted" description="Nothing has been approved for this story yet, so what's shown is what's changed since its newest note. Approving makes this image what later batches compare with." />
          ) : (
            <Notes row={row} diff={diff} approvedIn={approvedIn} renamedFrom={renamedFrom} renamedTo={[...renames].find(([, from]) => from === row.story)?.[0]} />
          )}
          {sinceRow !== undefined && state.sinceBase?.base != null && (
            <Text as="p" className="selfie-muted">
              Compared with what {state.sinceBase.base.branch} rendered at <Sha sha={state.sinceBase.base.gitSha} />, where this commit started from, approved or not.
              {decisionRow !== null && decisionRow.goldenHash !== row.goldenHash && " A decision here is on this image, as this batch compares it with what's approved."}
            </Text>
          )}
          <OfferedBanner offered={offered} onLookThrough={lookThrough} />
          {patched !== null && <PatchedBanner patched={patched} shown={crosscutsShown} onShown={setCrosscutsShown} />}
          <LiveStories
            row={row}
            view={view}
            open={liveOpen}
            onToggle={() => setLiveOpen(!liveOpen)}
            feedback={feedback}
            control={live}
            movesOn={movesOn}
            onBegin={() => setRejectingStory(null)}
            onRejected={rejected}
          />
        </>
      )}
      <ImageCompare
        row={row}
        images={images}
        patched={applied}
        scale={view.batch.scale}
        mergeDistance={mergeDistance}
        flipping={flipping}
        onFlipping={setFlipping}
        batchId={view.batch.id}
        feedback={feedback}
        rejecting={rejectingStory === story}
        writing={writing}
        onReject={reject}
        onStopRejecting={() => setRejectingStory(null)}
        movesOn={movesOn}
        onRejected={rejected}
      />
      {helpOpen && <ShortcutsDialog has={{ image: images.own !== null, images: images.others.length > 0, noted: images.others.some(({ layer }) => layer === "noted") }} onClose={() => setHelpOpen(false)} />}
    </div>
  );
}
