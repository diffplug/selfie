// Every story of the hosted Storybook, each with its newest render at HEAD, whichever batch that was.
// A story's page is its batch's, so looking at one here and in that batch's review is the same screen.
import { Banner, Button, Link, RelativeTime, Stack, Text, VisuallyHidden } from "@primer/react";
import { useMemo, useState, type ReactNode } from "react";
import { SELFIE } from "../shared/command.ts";
import type { BatchView, ListedStory, Note, RenderProgress, StoriesView } from "../shared/api.ts";
import { isActedOn, rejectedStories } from "../shared/notes.ts";
import { describeRenderProgress, spokenStretch } from "../shared/renderProgress.ts";
import { DetailScreen } from "./DetailScreen.tsx";
import { Shelf } from "./Feedback.tsx";
import { listWithApprovals, useWithApprovals } from "./approving.ts";
import { matchingStories, navigationThrough, parseFilter, type StoryNavigation } from "./filter.ts";
import { useRender, useRenderProgress, useHotkeys, useBatch, useStories, useStoryFocusKeys, useRejecting, useTitle, type RenderingState, type BatchState } from "./hooks.ts";
import { useFeedback, type FeedbackState } from "./keptNotes.ts";
import { useSession } from "./kept.ts";
import { Keys, Keyed } from "./Keys.tsx";
import { InTopBar, StoryBar, StorybookFacts, Subject } from "./TopBar.tsx";
import { RejectedContext } from "./rejected.ts";
import { standingOf } from "./strip.ts";
import { OpenInStorybook, StoryFrame, storyFrameUrl } from "./LiveStories.tsx";
import { plural } from "../shared/plural.ts";
import { ActionFailedBanner, OutOfDateBanner } from "./ActionFailure.tsx";
import type { RequestError } from "./api.ts";
import { anyStoryPath, go, navigate, storiesPath } from "./router.tsx";
import { StoryNavLayout } from "./StoryNav.tsx";
import { inTreeOrder, shownBatch, type ShownBatch } from "./storyTree.ts";
import { Checklist, StaleBuild } from "./Checklist.tsx";
import { LiveReviews } from "./Reviews.tsx";
import { isHosted } from "./base.ts";
import { LoadFailure, Loading } from "./Status.tsx";

/** Which of the list the notes reject. It has no removed story, the only one a note on its golden rejects, so no golden is needed. */
export const rejectedIn = (stories: readonly ListedStory[], notes: readonly Note[]) =>
  rejectedStories(notes, stories.flatMap((entry) => (entry.render === null ? [] : { ...entry.render, story: entry.story, goldenHash: null })));

/** Every story at the left and whatever's being looked at on the right, under why the list couldn't be read again, if it couldn't. */
export function StoriesLayout({ view, stale, rejected, story, search, navigation, children }: { view: StoriesView; stale: RequestError | null; rejected: ReadonlySet<string>; story: string | null; search: string; navigation: StoryNavigation | null; children: ReactNode }) {
  const { branch, stories } = view;
  const ordered = useMemo(() => inTreeOrder(stories), [stories]);
  return (
    <RejectedContext.Provider value={rejected}>
      <StoryNavLayout
        stories={stories}
        story={story}
        search={search}
        hrefOf={anyStoryPath}
        more={({ render }) =>
          render !== null && (
            <span className="selfie-nav-col">
              <RelativeTime date={new Date(render.renderedAt)} />
            </span>
          )
        }
      >
        {story !== null && navigation !== null ? (
          <StoryBar subject={<Subject pullRequest={null} branch={branch} />} compared={<StorybookFacts view={view} />} stories={ordered} story={story} hrefOf={(name) => anyStoryPath(name, search)} navigation={navigation} />
        ) : (
          <InTopBar slot="facts">
            <StorybookFacts view={view} />
          </InTopBar>
        )}
        {stale !== null && <OutOfDateBanner error={stale} />}
        {children}
      </StoryNavLayout>
    </RejectedContext.Provider>
  );
}

/**
 * What's said while a render runs, or why the last one didn't. The banner changes every second, so a
 * screen reader follows a separate status, which changes far less often. That's always there, since
 * one is only heard when what's in it changes.
 */
export function RenderingStatus({ renders, progress, now }: { renders: RenderingState; progress: RenderProgress | null; now: number }) {
  const { rendering } = renders;
  const title = `Rendering ${plural(rendering, "story", "stories")}`;
  const shown = progress ?? { total: rendering, finished: 0, startedAtMs: now, firstStoryStartedAtMs: null };
  const description = describeRenderProgress(shown, now);

  const stretch = spokenStretch(shown, now);
  const spokenFor = `${rendering} ${stretch}`;
  const [spoken, setSpoken] = useState({ spokenFor, text: title });
  if (spoken.spokenFor !== spokenFor) setSpoken({ spokenFor, text: stretch === 0 ? title : description });

  return (
    <>
      {renders.error !== null && <ActionFailedBanner error={renders.error} onDismiss={renders.clearError} />}
      {rendering > 0 && (
        <Banner
          variant="info"
          title={title}
          description={
            <>
              <span className="selfie-render-progress">{description}</span>
              {/* Only for the eye, since a screen reader follows the status below. One story has no part way to show. */}
              {shown.total > 1 && (
                <div className="selfie-render-bar" aria-hidden="true">
                  <div style={{ transform: `scaleX(${shown.finished / shown.total})` }} />
                </div>
              )}
            </>
          }
        />
      )}
      <VisuallyHidden role="status">{rendering > 0 ? spoken.text : ""}</VisuallyHidden>
    </>
  );
}

/** Holds a render's progress here, so that each second renders this banner again, and not the list of every story. */
function LiveRenderingStatus({ renders }: { renders: RenderingState }) {
  const { progress, now } = useRenderProgress(renders.rendering > 0);
  return <RenderingStatus renders={renders} progress={progress} now={now} />;
}

/** What's on the right with no story picked: where this checkout stands, or in the cloud, what's up for review. */
export function StoriesOverview({ view, standing }: { view: StoriesView; standing: ReactNode }) {
  useTitle("Every story");
  useStoryFocusKeys();
  return (
    <Stack gap="normal">
      {standing}
      {view.stories.length > 0 && (
        <Text as="p" className="selfie-muted">
          Pick a story from the list to look at it. <Keys keys="j" /> and <Keys keys="k" /> move through the list, <Keys keys="/" /> searches.
        </Text>
      )}
    </Stack>
  );
}

/** Next and previous through this list, and the next undecided in it, whichever batches they're from. */
export function navigationIn(view: StoriesView, story: string, search: string, rejected: ReadonlySet<string>): StoryNavigation {
  const ordered = inTreeOrder(view.stories);
  const shown = matchingStories(ordered, parseFilter(search).text);
  const inReach = new Set(shown);
  return navigationThrough(
    ordered,
    shown,
    story,
    (name) => anyStoryPath(name, search),
    storiesPath(search),
    (entry) => inReach.has(entry) && standingOf(entry.story, entry.render, rejected) === "undecided",
  );
}

interface RenderedStoryProps {
  readonly story: string;
  readonly feedback: FeedbackState;
  readonly navigation: StoryNavigation;
  readonly liveStories: readonly [boolean, (open: boolean) => void];
  readonly renders: RenderingState;
  readonly entry: ListedStory;
  /** The story the rejection window is open on, and what opens or closes it. */
  readonly rejecting: readonly [string | null, (story: string | null) => void];
  /** Whether the list couldn't be read again, which the layout says, so the page needn't say its batch couldn't either. */
  readonly listStale: boolean;
  readonly onDecided: () => Promise<void>;
  /** With the batch a "Render again" recorded, once the list has it. */
  readonly onRendered: (batchId: string) => void;
}

/** A story's page, which is its batch's, moving through every story rather than that batch's. */
export function RenderedStory({ state, view, story, feedback, navigation, liveStories, renders, entry, rejecting, listStale, onDecided, onRendered }: RenderedStoryProps & { readonly state: BatchState; readonly view: BatchView }) {
  const renderAgain = async () => {
    const rendered = await renders.render([story]);
    if (rendered !== null) onRendered(rendered);
  };
  const { id: batchId, startedAt, dirty } = view.batch;
  // Only the list knows which build rendered an image, and only of the story's newest, so not of one a newer render has replaced.
  const elsewhere = entry.render?.batchId === batchId && entry.render.fromHostedStorybook === false;
  const deciding: BatchState = {
    ...state,
    // Said once, above, when the list couldn't be read again either.
    loadError: listStale ? null : state.loadError,
    decide: async (...args) => {
      const recorded = await state.decide(...args);
      // Read before this says it's recorded, since the list is what goes to the next undecided.
      await onDecided();
      return recorded;
    },
  };
  return (
    <Stack gap="condensed">
      {renders.can && (
        <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
          <Button disabled={renders.rendering > 0} onClick={() => void renderAgain()}>
            Render again
          </Button>
          <Text className="selfie-muted">
            Rendered <RelativeTime date={new Date(startedAt)} />.{dirty && " It has uncommitted changes in it."}
            {elsewhere && " This image is from another built Storybook than the one being hosted."}
          </Text>
        </Stack>
      )}
      {/* From the batch's own rows, as its review has it, since the list only hears of a decision made here once it's read again. */}
      <RejectedContext.Provider value={rejectedStories(feedback.notes, view.rows)}>
        <DetailScreen state={deciding} view={view} story={story} search="" feedback={feedback} navigation={navigation} liveStories={liveStories} rejecting={rejecting} />
      </RejectedContext.Provider>
    </Stack>
  );
}

/** Reads the batch a story's page shows. */
function LiveRenderedStory({ batchId, ...shown }: RenderedStoryProps & { readonly batchId: string }) {
  const state = useBatch(batchId);
  if (state.view === null) return state.loadError !== null ? <LoadFailure error={state.loadError} /> : <Loading label="Reading this story" />;
  return <RenderedStory state={state} view={state.view} {...shown} />;
}

/** A story with no image yet, which is still a real story to look at. */
export function UnrenderedStory({ view, story, navigation, renders, onWriteNote }: { view: StoriesView; story: string; navigation: StoryNavigation; renders: RenderingState; onWriteNote: () => void }) {
  useTitle(story);
  const renderNow = () => {
    if (renders.can && renders.rendering === 0) void renders.render([story]);
  };
  const writeNote = () => {
    if (!renders.can || renders.rendering > 0) return;
    onWriteNote();
    void renders.render([story]);
  };
  useHotkeys({ j: () => go(navigation.next), k: () => go(navigation.previous), u: () => navigate(navigation.list), c: renderNow, r: writeNote });
  const { storybookUrl } = view;
  return (
    <Stack gap="condensed">
      {renders.can && (
        <InTopBar slot="actions">
          <Button disabled={renders.rendering > 0} onClick={renderNow}>
            <Keyed keys="c">Render it</Keyed>
          </Button>
          <Button variant="primary" disabled={renders.rendering > 0} onClick={writeNote}>
            <Keyed keys="r" onPrimary>Reject this</Keyed>
          </Button>
        </InTopBar>
      )}
      {storybookUrl !== null && (
        <div>
          <OpenInStorybook url={storybookUrl} story={story} />
        </div>
      )}
      {renders.can ? (
        <Text as="p" className="selfie-muted">
          Not rendered yet. A rejection is on an image, so rejecting renders this story first.
        </Text>
      ) : view.setup?.staleBuild ? (
        <StaleBuild setup={view.setup} />
      ) : (
        <Banner
          variant="info"
          title="Not rendered yet"
          description={
            <>
              No batch at this commit has an image of this story. <code>{SELFIE} render --story {story}</code> renders one.
            </>
          }
        />
      )}
      {storybookUrl !== null && <StoryFrame title={`${story}, running`} url={storyFrameUrl(storybookUrl, story)} viewport={view.viewport} />}
    </Stack>
  );
}

function OneStory({
  view,
  story,
  navigation,
  feedback,
  liveStories,
  renders,
  listStale,
  onDecided,
}: {
  view: StoriesView;
  story: string;
  navigation: StoryNavigation;
  feedback: FeedbackState;
  liveStories: readonly [boolean, (open: boolean) => void];
  renders: RenderingState;
  listStale: boolean;
  onDecided: () => Promise<void>;
}) {
  // The story the rejection window is open on. Here, so that asking on a story with no render opens it once that's
  // rendered, and neither a render nor going to the newest opens it again once it's closed.
  const rejecting = useRejecting(story);
  const [, setRejecting] = rejecting;
  const entry = view.stories.find((candidate) => candidate.story === story);
  const newest = entry?.render?.batchId ?? null;
  const [shown, setShown] = useState<ShownBatch>({ story, batchId: newest });
  const held = shownBatch(shown, story, newest);
  if (held !== shown) setShown(held);
  // Only onto the story it's for, since someone may have moved on while it rendered.
  const show = (batchId: string | null) => {
    setShown((current) => (current.story === story ? { story, batchId } : current));
  };
  if (entry === undefined) return <Banner variant="warning" title="This Storybook has no such story" description="Pick one from the list." />;
  if (held.batchId === null) return <UnrenderedStory view={view} story={story} navigation={navigation} renders={renders} onWriteNote={() => setRejecting(story)} />;
  return (
    <>
      {view.setup?.staleBuild && <StaleBuild setup={view.setup} />}
      {held.batchId !== newest && (
        <div className="selfie-newer-batch">
          <Banner
            variant="info"
            title="This isn't what's newest for this story"
            description={
              <Link as="button" className="selfie-inline-link" onClick={() => show(newest)}>
                Go to the newest
              </Link>
            }
          />
        </div>
      )}
      <LiveRenderedStory
        key={held.batchId}
        batchId={held.batchId}
        story={story}
        feedback={feedback}
        navigation={navigation}
        liveStories={liveStories}
        renders={renders}
        entry={entry}
        listStale={listStale}
        rejecting={rejecting}
        onDecided={onDecided}
        onRendered={show}
      />
    </>
  );
}

const storiesWithApprovals = (view: StoriesView, onTheirWay: Parameters<typeof listWithApprovals>[1]): StoriesView => {
  const stories = listWithApprovals(view.stories, onTheirWay);
  return stories === view.stories ? view : { ...view, stories };
};

export function StoriesRoutes({ story, search }: { story: string | null; search: string }) {
  const stories = useStories(useSession().latestBatchId, story === null);
  const feedback = useFeedback(stories.view === null ? null : { branch: stories.view.branch, gitSha: stories.view.head });
  // Here, since each batch a story is from has a page of its own.
  const liveStories = useState(false);
  const renders = useRender(stories.view?.canRender ?? false, stories.reload);
  const { notes } = feedback;
  const view = useWithApprovals(stories.view, storiesWithApprovals);
  const listed = view?.stories;
  // The notes no story's newest render shows to be acted on.
  const pending = useMemo(() => {
    const newest = new Map((listed ?? []).map(({ story, render }) => [story, render]));
    return notes.filter((note) => {
      const render = newest.get(note.story);
      return render == null || !isActedOn(note, { startedAt: render.renderedAt }, () => render.imageHash);
    });
  }, [notes, listed]);
  // Here, so the top bar and the keys go the same way.
  const rejected = useMemo(() => rejectedIn(listed ?? [], notes), [listed, notes]);
  const navigation = useMemo(() => (view === null || story === null ? null : navigationIn(view, story, search, rejected)), [view, story, search, rejected]);
  if (view === null) return stories.error !== null ? <LoadFailure error={stories.error} /> : <Loading label="Reading every story" />;
  return (
    <StoriesLayout view={view} stale={stories.error} rejected={rejected} story={story} search={search} navigation={navigation}>
      <Shelf feedback={feedback} pending={pending} current={story} storyHref={(name) => anyStoryPath(name)} />
      <LiveRenderingStatus renders={renders} />
      {story === null || navigation === null ? (
        <StoriesOverview view={view} standing={isHosted ? <LiveReviews /> : <Checklist view={view} renders={renders} />} />
      ) : (
        <OneStory
          view={view}
          story={story}
          navigation={navigation}
          feedback={feedback}
          liveStories={liveStories}
          renders={renders}
          listStale={stories.error !== null}
          onDecided={stories.reload}
        />
      )}
    </StoriesLayout>
  );
}
