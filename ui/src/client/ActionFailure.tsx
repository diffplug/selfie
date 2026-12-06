// What a screen says when something it asked for did not happen.
import { Banner } from "@primer/react";
import { RequestError } from "./api.ts";
import type { BatchState } from "./hooks.ts";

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

export function ActionFailure({ state }: { readonly state: BatchState }) {
  const { actionError, clearActionError, loadError, readErrors } = state;
  if (actionError !== null) return <ActionFailedBanner error={actionError} onDismiss={clearActionError} />;
  if (loadError !== null) return <OutOfDateBanner error={loadError} />;
  const unread = readErrors.approvedSince ?? readErrors.sinceBase ?? readErrors.unchanged;
  if (unread !== null) return <Banner variant="warning" title="Some of this batch didn't load" description={<ErrorText error={unread} />} />;
  return null;
}
