// What a screen says when something it asked for did not happen.
import { Banner } from "@primer/react";
import { RequestError } from "./api.ts";
import type { BatchState } from "./hooks.ts";
import { AppLink, storyPath } from "./router.tsx";
import { dismiss, useUnrecorded, type Unrecorded } from "./unrecorded.ts";
import { plural } from "../shared/plural.ts";

/** What went wrong, and on a line of its own the code the server logged it under, so it can be found there. */
export function ErrorText({ error }: { readonly error: Error }) {
  const id = error instanceof RequestError ? error.id : null;
  return (
    <>
      {error.message}
      {id !== null && (
        <>
          <br />
          Error code: {id}
        </>
      )}
    </>
  );
}

export function ActionFailedBanner({ error, onDismiss }: { readonly error: Error; readonly onDismiss: () => void }) {
  return <Banner variant="critical" title="That didn't happen" description={<ErrorText error={error} />} onDismiss={onDismiss} />;
}

/** For a page that shows what it last read, when reading it again failed. */
export function OutOfDateBanner({ error }: { readonly error: Error }) {
  return <Banner variant="warning" title="This may be out of date" description={<ErrorText error={error} />} />;
}

export function ActionFailure({ state }: { readonly state: Pick<BatchState, "loadError" | "readErrors"> }) {
  const { loadError, readErrors } = state;
  if (loadError !== null) return <OutOfDateBanner error={loadError} />;
  const unread = readErrors.approvedSince ?? readErrors.sinceBase ?? readErrors.unchanged;
  if (unread !== null) return <Banner variant="warning" title="Some of this batch didn't load" description={<ErrorText error={unread} />} />;
  return null;
}

/** Each decision that didn't go through, with the way back to the story it was on. */
export function UnrecordedBanners({ failures, onDismiss }: { readonly failures: readonly Unrecorded[]; readonly onDismiss: (failure: Unrecorded) => void }) {
  if (failures.length === 0) return null;
  return (
    <div className="selfie-unrecorded">
      {failures.map((failure, index) => {
        const { decision, stories, batchId, error } = failure;
        const [only] = stories.length === 1 ? stories : [];
        const what = only ?? plural(stories.length, "story", "stories");
        return (
          <Banner
            key={index}
            variant="critical"
            title={`${decision === "approved" ? "Approving" : "Undoing the approval of"} ${what} didn't go through`}
            description={
              <>
                <ErrorText error={error} />
                {only !== undefined && (
                  <>
                    <br />
                    <AppLink inline href={storyPath(batchId, only)}>
                      Back to {only}
                    </AppLink>
                  </>
                )}
              </>
            }
            onDismiss={() => onDismiss(failure)}
          />
        );
      })}
    </div>
  );
}

/** What hasn't gone through, on every page, wherever someone is by then. */
export const UnrecordedDecisions = () => <UnrecordedBanners failures={useUnrecorded()} onDismiss={dismiss} />;
