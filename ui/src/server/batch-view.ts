// Everything a screen shows about a batch, from a comparison and what a platform can say about it. It
// knows `selfie-store`'s core and nothing else, so a local server and a Worker show the same thing.
import { storyEntriesIn, summarizeBatch, type ApprovedSince, type SinceBase, type BuiltStorybooks, type ComparedRender, type Comparison, type RenderBatch, type RenderBatches, type StoryEntry } from "selfie-store";
import type { ApprovedSinceView, BatchView, RenderRow, SinceBaseView, StorybookLink } from "../shared/api.ts";

export interface BatchViewPlatform {
  readonly batches: RenderBatches;
  readonly storybooks: BuiltStorybooks;
  /** Where a batch's kept built Storybook can be opened, or null if it isn't kept or can't be. */
  keptStorybookUrl(batchId: string): Promise<string | null>;
  /** The Storybook to open a batch's stories in, which may not be the one that rendered it. */
  storybookFor(batchId: string): Promise<StorybookLink | null>;
  hunkMergeDistance(): Promise<number>;
}

export interface BatchViews {
  toRows(compared: Comparison["renders"]): Promise<RenderRow[]>;
  viewOf(comparison: Comparison, actor: string | null, onlooker?: string | null): Promise<BatchView>;
  approvedSinceView(approved: ApprovedSince): Promise<ApprovedSinceView>;
  sinceBaseView(since: SinceBase): Promise<SinceBaseView>;
  /** A kept built Storybook's stories, which never change, or nothing if it can't say. */
  storiesOfKept(hash: string): Promise<readonly StoryEntry[]>;
}

export function batchViews(platform: BatchViewPlatform): BatchViews {
  const { batches, storybooks } = platform;

  /**
   * Only what's been read, never a read still under way: in a Worker, a read belongs to the request
   * that started it, and if that request is canceled, anything else waiting on it waits forever.
   */
  const keptIndexes = new Map<string, readonly StoryEntry[]>();
  const storiesOfKept = async (hash: string): Promise<readonly StoryEntry[]> => {
    const held = keptIndexes.get(hash);
    if (held !== undefined) return held;
    let index: readonly StoryEntry[];
    try {
      const bytes = await storybooks.readFile(hash, "index.json");
      index = bytes === null ? [] : (storyEntriesIn(JSON.parse(new TextDecoder().decode(bytes))) ?? []);
    } catch {
      // Nothing to show names from, and nothing kept, so the next look tries again.
      return [];
    }
    keptIndexes.set(hash, index);
    for (const oldest of keptIndexes.keys()) {
      // A person looks at a few batches at a time.
      if (keptIndexes.size <= 8) break;
      keptIndexes.delete(oldest);
    }
    return index;
  };

  /** What the batch's own Storybook calls its stories, then what the batches behind its approvals called those it no longer has. */
  const storyNamesFor = async (batch: RenderBatch, approvedIn: ReadonlySet<string>, stories: ReadonlySet<string>) => {
    const kept = await Promise.all([batch.id, ...approvedIn].map((id) => storybooks.storybookOfBatch(id)));
    const entries = (await Promise.all(kept.map((hash) => (hash === null ? [] : storiesOfKept(hash))))).flat();
    const named = new Map<string, StoryEntry>();
    for (const entry of entries) if (stories.has(entry.id) && !named.has(entry.id)) named.set(entry.id, entry);
    return [...named.values()].map(({ id: story, title, name }) => ({ story, title, name }));
  };

  const toRows = async <Compared extends ComparedRender>(compared: readonly Compared[]) => {
    const references = new Map(
      await Promise.all(
        [...new Set(compared.flatMap(({ goldenBatchId }) => goldenBatchId ?? []))].map(
          async (id) => {
            const [url, viewports, batch] = await Promise.all([platform.keptStorybookUrl(id), batches.storyViewportsOf(id), batches.getBatch(id)]);
            return [id, { url, viewports, viewport: batch?.viewport ?? null }] as const;
          },
        ),
      ),
    );
    return compared.map((render) => {
      const reference = render.goldenBatchId === undefined ? undefined : references.get(render.goldenBatchId);
      return {
        ...render,
        goldenStorybookUrl: reference?.url ?? null,
        goldenViewport: reference?.viewports[render.story] ?? reference?.viewport ?? null,
      };
    });
  };

  /** Everything recomputed from what deciding compares with, which the caller already has. */
  const viewOf = async (comparison: Comparison, actor: string | null, onlooker: string | null = null): Promise<BatchView> => {
    const { batch } = comparison;
    const summary = summarizeBatch(comparison);
    const rows = await toRows(summary.inFilter);
    const [storybook, storyViewports, hunkMergeDistance, storyNames, siblings] = await Promise.all([
      platform.storybookFor(batch.id),
      batches.storyViewportsOf(batch.id),
      platform.hunkMergeDistance(),
      storyNamesFor(batch, new Set(rows.flatMap(({ goldenBatchId }) => goldenBatchId ?? [])), new Set(rows.map(({ story }) => story))),
      batches.batchesAt(batch.gitSha, batch.environment),
    ]);
    return {
      batch,
      storybook,
      storyViewports,
      hunkMergeDistance,
      actor,
      onlooker,
      blockers: summary.blockers,
      counts: { ...summary.counts, failed: summary.failed.length },
      rows,
      storyNames,
      outsideFilter: summary.notRendered.length,
      siblings: siblings.map(({ id, startedAt, status, dirty }) => ({ id, startedAt, status, dirty })),
    };
  };

  /** What's approved since a base, or changed since it, each as a row. */
  const withRows = async <Compared extends ComparedRender>({ base, renders }: { readonly base: RenderBatch | null; readonly renders: readonly Compared[] }) => ({ base, rows: await toRows(renders) });

  return { toRows, viewOf, approvedSinceView: withRows, sinceBaseView: withRows, storiesOfKept };
}
