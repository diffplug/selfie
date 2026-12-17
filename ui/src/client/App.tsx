import { Heading } from "@primer/react";
import logo from "../../../branding/logo-icon.svg";
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { pendingNotes, rejectedStories } from "../shared/notes.ts";
import { fetchBatchContext } from "./api.ts";
import { canDecide } from "./base.ts";
import { DetailScreen } from "./DetailScreen.tsx";
import { NewerBatchBanner, Shelf } from "./Feedback.tsx";
import { NOTHING_REJECTED, RejectedContext } from "./rejected.ts";
import { useCrosscuts } from "./crosscuts.ts";
import { useFetched, useBatch } from "./hooks.ts";
import { useFeedback } from "./keptNotes.ts";
import { useSession } from "./kept.ts";
import { StoriesRoutes } from "./StoriesScreen.tsx";
import { AppLink, parseRoute, storyPath, useLocation, type Route, storiesPath } from "./router.tsx";
import { PageFactsLine, PageFactsProvider } from "./PageFacts.tsx";
import { BatchLayout, useBatchTree } from "./BatchLayout.tsx";
import { BatchScreen } from "./BatchScreen.tsx";
import { LoadFailure, Loading, NotFound } from "./Status.tsx";
import { UnrecordedDecisions } from "./ActionFailure.tsx";

/** Holds the batch across its screens, so moving between them doesn't read it again. */
function BatchRoutes({ batchId, route, search }: { batchId: string; route: Route; search: string }) {
  const state = useBatch(batchId);
  const { view, unchanged, loadUnchanged } = state;
  const batch = view?.batch ?? null;
  const rows = view?.rows;
  const story = route.kind === "story" ? route.story : null;
  const feedback = useFeedback(batch);
  const { latestBatchId } = useSession();
  const { data: context } = useFetched(batchId, (signal) => fetchBatchContext(batchId, signal));
  const pullRequest = context?.pullRequest ?? null;
  const { notes } = feedback;
  const rejected = useMemo(() => (rows === undefined ? NOTHING_REJECTED : rejectedStories(notes, rows)), [notes, rows]);
  // The notes this batch hasn't shown to be acted on. An unchanged story isn't among the rows, so a note on one this
  // batch rendered after it was written waits on reading those.
  const images = useMemo(() => new Map([...(rows ?? []), ...(unchanged ?? [])].map(({ story, imageHash }) => [story, imageHash])), [rows, unchanged]);
  const needsUnchanged = unchanged === null && batch !== null && notes.some((note) => !images.has(note.story) && batch.startedAt > note.at);
  useEffect(() => {
    if (needsUnchanged) loadUnchanged();
  }, [needsUnchanged, loadUnchanged]);
  const pending = useMemo(() => pendingNotes(notes, batch, (story) => images.get(story)), [notes, batch, images]);
  const tree = useBatchTree(view, state, search, story, rejected);
  const crosscuts = useCrosscuts(batchId, rows, view !== null && canDecide(view), route.kind === "batch");
  // Where to put focus on coming back to the list.
  const lastStory = useRef<string | null>(null);
  if (view === null) {
    return state.loadError !== null ? <LoadFailure error={state.loadError} /> : <Loading label="Reading this batch" />;
  }
  if (story !== null) lastStory.current = story;
  return (
    <RejectedContext.Provider value={rejected}>
      <BatchLayout view={view} tree={tree} story={story} search={search} context={context}>
        {/* The batch's screen has its own banner for the newest at its commit, so this one isn't said twice. */}
        {(route.kind !== "batch" || latestBatchId !== view.siblings.find(({ status }) => status !== "recording")?.id) && (
          <NewerBatchBanner latestBatchId={latestBatchId} batchId={batchId} story={story} />
        )}
        <Shelf feedback={feedback} pending={pending} current={story} storyHref={(name) => storyPath(batchId, name, "")} />
        {story !== null && tree.navigation !== null ? (
          <DetailScreen state={state} view={view} story={story} search={search} feedback={feedback} navigation={tree.navigation} crosscuts={crosscuts} pullRequest={pullRequest} />
        ) : (
          <BatchScreen state={state} view={view} search={search} returningFrom={lastStory} crosscuts={crosscuts} pullRequest={pullRequest} />
        )}
      </BatchLayout>
    </RejectedContext.Provider>
  );
}

/** Around every screen. */
export function Page({ children }: { readonly children: ReactNode }) {
  return (
    <div className="selfie-page">
      <PageFactsProvider>
        {(facts) => (
          <>
            <header className="selfie-header">
              <Heading as="h1" className="selfie-brand">
                <AppLink href={storiesPath()} muted>
                  <img src={logo} width={32} height={32} alt="" />
                  Selfie
                </AppLink>
              </Heading>
              {facts !== null && (
                <span className="selfie-header-facts">
                  <PageFactsLine facts={facts} />
                </span>
              )}
            </header>
            <main className="selfie-main">{children}</main>
            <UnrecordedDecisions />
          </>
        )}
      </PageFactsProvider>
    </div>
  );
}

export function App() {
  const { pathname, search } = useLocation();
  const route = parseRoute(pathname);
  // A new page starts at the top, and a filter changing the query isn't one. A layout effect, so a
  // screen's own effects can still move focus somewhere further down.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <Page>
      {route.kind === "missing" && <NotFound />}
      {(route.kind === "stories" || route.kind === "anyStory") && <StoriesRoutes story={route.kind === "anyStory" ? route.story : null} search={search} />}
      {(route.kind === "batch" || route.kind === "story") && (
        <BatchRoutes key={route.batchId} batchId={route.batchId} route={route} search={search} />
      )}
    </Page>
  );
}
