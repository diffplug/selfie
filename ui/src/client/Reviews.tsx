// What's up for review in the cloud: the default branch, then each open pull request, each with what
// its newest batch's commit says. See docs/specs/cloud.md -> Pages.
import { CheckCircleFillIcon, CircleIcon, DotFillIcon, XCircleFillIcon } from "@primer/octicons-react";
import { Label, Link, Stack, Text } from "@primer/react";
import type { ReactNode } from "react";
import type { OpenPullRequest, ReviewedBatch, ReviewsView } from "../shared/api.ts";
import type { CommitState } from "../shared/commit-status.ts";
import { ErrorText } from "./ActionFailure.tsx";
import { fetchReviews } from "./api.ts";
import { ChecklistRow } from "./Checklist.tsx";
import { useFetched } from "./hooks.ts";
import { AppLink, batchPath } from "./router.tsx";
import { Sha } from "./words.tsx";

/** As GitHub's checks read: green, yellow, and red, each with words, since the color alone says nothing to some. */
const ICONS: Record<CommitState, ReactNode> = {
  success: <CheckCircleFillIcon className="selfie-checklist-done" aria-label="Matches what's approved" />,
  pending: <DotFillIcon className="selfie-checklist-warn" aria-label="Waiting for approval" />,
  failure: <XCircleFillIcon className="selfie-checklist-fail" aria-label="Failed or rejected" />,
};
const NOT_RENDERED = <CircleIcon className="selfie-muted" aria-label="Not rendered" />;

/** One branch: its name, linked to its batch if it has one, and then where it stands. */
function Review({ name, batch, branch, pullRequest }: { name: ReactNode; batch: ReviewedBatch; branch: string | null; pullRequest: OpenPullRequest | null }) {
  const behind = batch !== null && pullRequest !== null && pullRequest.headSha !== batch.gitSha;
  return (
    <ChecklistRow
      icon={batch === null ? NOT_RENDERED : ICONS[batch.status.state]}
      strong
      title={
        <>
          {pullRequest !== null && (
            <>
              <Link href={pullRequest.url} muted>
                #{pullRequest.number}
              </Link>{" "}
            </>
          )}
          {batch === null ? name : <AppLink href={batchPath(batch.id)}>{name}</AppLink>}
          {pullRequest?.draft === true && (
            <>
              {" "}
              <Label>Draft</Label>
            </>
          )}
        </>
      }
    >
      <Text className="selfie-muted">
        {branch !== null && (
          <>
            <code>{branch}</code>
            {" · "}
          </>
        )}
        {batch !== null ? (
          <>
            <Sha sha={batch.gitSha} />
            {" · "}
            {batch.status.description}
          </>
        ) : pullRequest?.fromFork === true ? (
          "From a fork, which Selfie doesn't render yet"
        ) : (
          "Not rendered yet"
        )}
      </Text>
      {behind && (
        <Text className="selfie-muted">
          Its newest commit, <Sha sha={pullRequest.headSha} />, isn't rendered yet.
        </Text>
      )}
    </ChecklistRow>
  );
}

export function Reviews({ reviews: { defaultBranch, pullRequests } }: { readonly reviews: ReviewsView }) {
  return (
    <Stack gap="condensed">
      <ul className="selfie-checklist" aria-label="Up for review">
        <Review name={<code>{defaultBranch.branch}</code>} batch={defaultBranch.batch} branch={null} pullRequest={null} />
        {pullRequests?.map(({ pullRequest, batch }) => (
          <Review key={pullRequest.number} name={pullRequest.title} batch={batch} branch={pullRequest.branch} pullRequest={pullRequest} />
        ))}
      </ul>
      {pullRequests === null ? (
        <Text as="p" className="selfie-muted">
          GitHub didn't say which pull requests are open, so only <code>{defaultBranch.branch}</code> is here.
        </Text>
      ) : (
        pullRequests.length === 0 && (
          <Text as="p" className="selfie-muted">
            No pull requests are open.
          </Text>
        )
      )}
    </Stack>
  );
}

/** The list as the server says it now, read each time the page is opened. */
export function LiveReviews() {
  const { data, error } = useFetched("reviews", fetchReviews);
  if (error !== null) return <ErrorText error={error} />;
  if (data === null) return <Text className="selfie-muted">Reading what's up for review…</Text>;
  return <Reviews reviews={data} />;
}
