// The confirmation every approval of many images goes through.
import { ConfirmationDialog, Stack, Text } from "@primer/react";
import { ScrollableRegion } from "@primer/react/experimental";
import type { ReactNode } from "react";
import type { RenderRow } from "../shared/api.ts";
import { isApproved } from "selfie-store";
import { plural } from "../shared/plural.ts";

export function BulkDialog({
  rows,
  why,
  onClose,
}: {
  /** Each decidable, as they were when the dialog opened, which is exactly what gets sent. */
  rows: readonly RenderRow[];
  /** What's being approved, and how it came to be these. */
  why: ReactNode;
  onClose: (confirmed: boolean) => void;
}) {
  const count = (test: (row: RenderRow) => boolean) => rows.filter(test).length;
  const facts = [
    [count(({ state }) => state === "changed"), "changed"],
    [count(({ state }) => state === "added"), "added"],
    [count(isApproved), "already approved"],
  ] as const;
  return (
    <ConfirmationDialog
      title={`Approve ${plural(rows.length, "image")}?`}
      confirmButtonContent={`Approve ${plural(rows.length, "image")}`}
      cancelButtonContent="Cancel"
      confirmButtonType="danger"
      width="large"
      onClose={(gesture) => onClose(gesture === "confirm")}
    >
      <Stack gap="condensed">
        <Text as="p">
          {why}{" "}
          An approval of an image holds in later batches too, until it's replaced or taken back.
        </Text>
        <ul className="selfie-bulk-facts">
          {facts
            .filter(([value]) => value > 0)
            .map(([value, words]) => (
              <li key={words}>
                {value.toLocaleString()} {words}
              </li>
            ))}
        </ul>
        <ScrollableRegion className="selfie-bulk-sample" aria-label="The images this approves">
          {rows.slice(0, 200).map(({ story }) => (
            <div key={story}>{story}</div>
          ))}
          {rows.length > 200 && <div className="selfie-muted">and {rows.length - 200} more</div>}
        </ScrollableRegion>
      </Stack>
    </ConfirmationDialog>
  );
}
