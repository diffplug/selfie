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
import { useFetched, useBatch, type BatchState } from "./hooks.ts";
import { useFeedback } from "./keptNotes.ts";
import { useSession } from "./kept.ts";
import type { Note } from "../shared/api.ts";
import { StoriesRoutes } from "./StoriesScreen.tsx";
import { AppLink, parseRoute, storyPath, useLocation, type Route, storiesPath } from "./router.tsx";
import { PageFactsLine, PageFactsProvider } from "./PageFacts.tsx";
import { BatchLayout, useBatchTree } from "./BatchLayout.tsx";
import { BatchScreen } from "./BatchScreen.tsx";
import { LoadFailure, Loading, NotFound } from "./Status.tsx";

/**
 * The notes this batch hasn't shown to be acted on. An unchanged story isn't among the rows, so a note on one this batch
 * rendered after it was written waits on reading those.
 */
function usePending(notes: readonly Note[], { view, unchanged, loadUnchanged }: BatchState): readonly Note[] {
  const images = useMemo(() => new Map([...(view?.rows ?? []), ...(unchanged ?? [])].map(({ story, imageHash }) => [story, imageHash])), [view, unchanged]);
  const batch = view?.batch ?? null;
  const needsUnchanged = unchanged === null && batch !== null && notes.some((note) => !images.has(note.story) && batch.startedAt > note.at);
  useEffect(() => {
    if (needsUnchanged) loadUnchanged();
  }, [needsUnchanged, loadUnchanged]);
  return useMemo(() => pendingNotes(notes, batch, (story) => images.get(story)), [notes, batch, images]);
}

/** Holds the batch across its screens, so moving between them doesn't read it again. */
function BatchRoutes({ batchId, route, search }: { batchId: string; route: Route; search: string }) {
  const state = useBatch(batchId);
  // Nothing shows a note until the batch is read, so there's no place to keep one before then.
  const feedback = useFeedback({ branch: state.view?.batch.branch ?? null, gitSha: state.view?.batch.gitSha ?? null });
  const { latestBatchId } = useSession();
  const { data: context } = useFetched(batchId, (signal) => fetchBatchContext(batchId, signal));
  const { notes } = feedback;
  const rows = state.view?.rows;
  const rejected = useMemo(() => (rows === undefined ? NOTHING_REJECTED : rejectedStories(notes, rows)), [notes, rows]);
  const pending = usePending(notes, state);
  const tree = useBatchTree(state.view, state, search, route.kind === "story" ? route.story : null, rejected);
  const crosscuts = useCrosscuts(batchId, state.view?.rows, state.view !== null && canDecide(state.view), route.kind === "batch");
  // Where to put focus on coming back to the list.
  const lastStory = useRef<string | null>(null);
  if (state.view === null) {
    return state.loadError !== null ? <LoadFailure error={state.loadError} /> : <Loading label="Reading this batch" />;
  }
  if (route.kind === "story") lastStory.current = route.story;
  return (
    <RejectedContext.Provider value={rejected}>
    <BatchLayout view={state.view} tree={tree} story={route.kind === "story" ? route.story : null} search={search} context={context}>
      {/* The batch's screen has its own banner for the newest at its commit, so this one isn't said twice. */}
      {(route.kind !== "batch" || latestBatchId !== state.view.siblings.find(({ status }) => status !== "recording")?.id) && (
        <NewerBatchBanner latestBatchId={latestBatchId} batchId={batchId} story={route.kind === "story" ? route.story : null} />
      )}
      <Shelf feedback={feedback} pending={pending} current={route.kind === "story" ? route.story : null} storyHref={(story) => storyPath(batchId, story, "")} />
      {route.kind === "story" && tree.navigation !== null ? (
        <DetailScreen state={state} view={state.view} story={route.story} search={search} feedback={feedback} navigation={tree.navigation} crosscuts={crosscuts} pullRequest={context?.pullRequest ?? null} />
      ) : (
        <BatchScreen state={state} view={state.view} search={search} returningFrom={lastStory} crosscuts={crosscuts} pullRequest={context?.pullRequest ?? null} />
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
