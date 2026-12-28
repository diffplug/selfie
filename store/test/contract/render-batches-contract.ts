import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  environmentKind,
  imageInsertStatement,
  initStoreSchema,
  RenderBatches,
  decisionsThatCount,
  summarizeBatch,
  Sql,
  type ReceivedBatch,
  type RecordedRender,
  type SqlAdapter,
  type SqlStatement,
  type DecisionKind,
} from "../../src/core/index.ts";
import { hashOf, withParamMode, type ParamMode } from "../support/sql-params.ts";

const ON = { batchId: "00000000-0000-4000-8000-000000000001", gitSha: "e".repeat(40) };

/** One database, shared by a whole batch of the contract. */
export interface BatchTestDatabase {
  connect(): SqlAdapter;
  destroy(): Promise<void>;
}

const SHA_0 = "0".repeat(40);
const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);

/** Runs a batch twice, as a lost response and a resend would, returning the second's rows. */
export const replaying = (adapter: SqlAdapter): SqlAdapter => ({
  execute: async (statements) => {
    await adapter.execute(statements);
    return adapter.execute(statements);
  },
});

/** Fails the batches `shouldFail` picks, after running their first `ran` statements. */
export function failing(
  adapter: SqlAdapter,
  shouldFail: (statements: readonly SqlStatement[]) => boolean,
  ran = 0,
): SqlAdapter {
  return {
    execute: async (statements) => {
      if (!shouldFail(statements)) return adapter.execute(statements);
      if (ran > 0) await adapter.execute(statements.slice(0, ran));
      throw new Error("Simulated: the connection died");
    },
  };
}

export const rendered = (story: string, image: number): RecordedRender => ({
  story,
  imageHash: hashOf(image),
});

const statesOf = (renders: readonly { story: string; state: string }[]) =>
  Object.fromEntries(renders.map(({ story, state }) => [story, state]));

/**
 * Run this with a factory to prove the model on an adapter. Tests share one database and
 * tell themselves apart by environment, since a reset per test would spend real D1's
 * shared limit. A batch spends about 75 requests against D1.
 */
export function describeBatchContract(
  name: string,
  mode: ParamMode,
  factory: () => Promise<BatchTestDatabase>,
): void {
  describe(`Render contract: ${name}, ${mode} parameters`, () => {
    let database: BatchTestDatabase;
    let batches: RenderBatches;
    // Each batch begun here starts after the one before, since of batches that start at once,
    // the newest is the one with the greater ID, and those are random.
    let clock = Date.now();
    const now = () => clock++;
    const over = (wrap: (adapter: SqlAdapter) => SqlAdapter) =>
      new RenderBatches({ sql: new Sql(withParamMode(wrap(database.connect()), mode)), now });

    /** The baseline at `SHA_0`: a batch of A to D, approved as a whole. */
    const BASELINE = [rendered("a", 1), rendered("b", 2), rendered("c", 3), rendered("d", 4)];
    let baseline: string;
    let headBatch: string;
    let rerun: string;

    beforeAll(async () => {
      database = await factory();
      const sql = new Sql(withParamMode(database.connect(), mode));
      batches = new RenderBatches({ sql, now });
      await initStoreSchema(sql);
      await sql.batch(
        Array.from({ length: 12 }, (_, i) => imageInsertStatement(hashOf(i + 1))),
      );

      const first = await batches.beginBatch({ gitSha: SHA_0, environment: "shared", scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      baseline = first.id;
      await batches.recordRenders(baseline, BASELINE);
      await batches.finishBatch(baseline, BASELINE.length);
      await batches.decide({ on: ON,
        environment: "shared",
        decision: "approved",
        actor: "ned",
        renders: BASELINE.map((render) => ({ story: render.story, imageHash: render.imageHash! })),
      });

      // Against that baseline: a is unchanged, b changed, c failed, d removed, and e new.
      const head = await batches.beginBatch({ gitSha: SHA_1, environment: "shared", scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      headBatch = head.id;
      await batches.recordRenders(headBatch, [
        rendered("a", 1),
        rendered("b", 5),
        { story: "c", failure: "Render threw" },
        rendered("e", 6),
      ]);
      await batches.finishBatch(headBatch, 4);

      // The same SHA again, where b came out differently and c rendered, unstably.
      const again = await batches.beginBatch({ gitSha: SHA_1, environment: "shared", scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      rerun = again.id;
      await batches.recordRenders(rerun, [
        rendered("a", 1),
        rendered("b", 7),
        rendered("c", 3),
        rendered("e", 6),
      ]);
      await batches.finishBatch(rerun, 4);
    });

    afterAll(async () => {
      await database?.destroy();
    });

    it("keeps Git SHAs as 20 or 32 bytes and returns full lowercase hex", async () => {
      const short = "00abcdef".repeat(5);
      const long = short + "fedcba".repeat(4);
      await batches.recordCommits([{ sha: long, parents: [short] }]);
      const options = { environment: "binary-shas", scale: 1, viewport: { width: 800, height: 600 }, dirty: false };
      for (const gitSha of [short, long]) {
        const batch = await batches.beginBatch({ ...options, gitSha });
        expect((await batches.finishBatch(batch.id, 0)).gitSha).toBe(gitSha);
        expect((await batches.batchesAt(gitSha, options.environment)).map(({ id }) => id)).toEqual([batch.id]);
      }
      const sql = new Sql(withParamMode(database.connect(), mode));
      expect(await sql.run({
        sql: "SELECT typeof(sha_bytes) AS kind, length(sha_bytes) AS bytes FROM commits WHERE sha_bytes IN (unhex(?1), unhex(?2)) ORDER BY bytes",
        params: [short, long],
      })).toEqual([{ kind: "blob", bytes: 20 }, { kind: "blob", bytes: 32 }]);
      expect((await batches.batchesReaching(short, options.environment, 1)).map(({ gitSha }) => gitSha)).toEqual([long]);
    });

    it("keeps a batch's ID and the one it reused as 16 bytes, and returns each as its UUID", async () => {
      const options = { gitSha: ON.gitSha, environment: "binary-ids", scale: 1, viewport: { width: 800, height: 600 }, dirty: false };
      const first = await batches.finishBatch((await batches.beginBatch(options)).id, 0);
      const reusing = await batches.beginBatch({ ...options, reusedFromBatch: first.id });
      expect(await batches.getBatch(reusing.id)).toMatchObject({ id: reusing.id, reusedFromBatch: first.id });
      const sql = new Sql(withParamMode(database.connect(), mode));
      expect(await sql.run({
        sql: "SELECT typeof(id) AS kind, length(id) AS bytes, length(reused_from_batch) AS reused FROM render_batches WHERE id = unhex(?1, '-')",
        params: [reusing.id],
      })).toEqual([{ kind: "blob", bytes: 16, reused: 16 }]);
    });

    it("holds a remote decision's batch UUID as 16 bytes and returns the canonical ID", async () => {
      const batchId = "00112233-4455-6677-8899-aabbccddeeff";
      const placed = { ...ON, batchId, story: "remote", imageHash: null, decision: "approved" as const, actor: "jo", at: 1 };
      await batches.mergeDecisions("binary-uuid", [placed]);
      const sql = new Sql(withParamMode(database.connect(), mode));
      expect(await sql.run({
        sql: "SELECT typeof(batch_uuid) AS kind, hex(batch_uuid) AS bytes FROM decisions WHERE environment_key = (SELECT key FROM environments WHERE id = 'binary-uuid')",
      })).toEqual([{ kind: "blob", bytes: "00112233445566778899AABBCCDDEEFF" }]);
      expect(await batches.decisionsAt("binary-uuid", [ON.gitSha])).toEqual([{ ...placed, environment: "binary-uuid" }]);
    });

    it("gives each difference its state, and counts what is unchanged", async () => {
      const { batch, renders: compared, unchangedCount } = await batches.compareWithBatch(headBatch, baseline);
      expect(batch).toMatchObject({ status: "failed", failedCount: 1 });
      expect(unchangedCount).toBe(1);
      expect(compared).toEqual([
        { story: "b", state: "changed", imageHash: hashOf(5), goldenHash: hashOf(2), failure: null, decision: null },
        { story: "c", state: "failed", imageHash: null, goldenHash: hashOf(3), failure: "Render threw", decision: null },
        { story: "e", state: "added", imageHash: hashOf(6), goldenHash: null, failure: null, decision: null },
        { story: "d", state: "removed", imageHash: null, goldenHash: hashOf(4), failure: null, decision: null },
      ]);
    });

    it("returns the decision on a story being gone, as it does one on an image", async () => {
      const environment = "gone-decided";
      const options = { environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false };
      const before = await batches.beginBatch({ ...options, gitSha: SHA_0 });
      await batches.recordRenders(before.id, [rendered("a", 1), rendered("d", 4)]);
      await batches.finishBatch(before.id, 2);
      const after = await batches.beginBatch({ ...options, gitSha: SHA_1 });
      await batches.recordRenders(after.id, [rendered("a", 1)]);
      await batches.finishBatch(after.id, 1);
      const gone = (decision: unknown) => [{ story: "d", state: "removed", imageHash: null, goldenHash: hashOf(4), failure: null, decision }];
      const decide = (decision: DecisionKind) =>
        batches.decide({ on: { batchId: after.id, gitSha: SHA_1 }, environment, decision, actor: "ned", renders: [{ story: "d", imageHash: null }] });

      expect((await batches.compareWithBatch(after.id, before.id)).renders).toEqual(gone(null));
      await decide("approved");
      const approved = await batches.compareWithBatch(after.id, before.id);
      expect(approved.renders).toEqual(gone({ decision: "approved", actor: "ned", at: expect.any(Number) }));
      expect(summarizeBatch(approved).blockers).toEqual([]);
      await decide("undone");
      expect((await batches.compareWithBatch(after.id, before.id)).renders).toEqual(gone({ decision: "undone", actor: "ned", at: expect.any(Number) }));
    });

    it("keeps reruns of a SHA apart, and a decision on one image off another", async () => {
      expect((await batches.batchesAt(SHA_1, "shared")).map(({ id }) => id)).toEqual([rerun, headBatch]);
      await batches.decide({ on: ON,
        environment: "shared",
        decision: "approved",
        actor: "ned",
        renders: [{ story: "b", imageHash: hashOf(5) }],
      });
      const head = await batches.compareWithBatch(headBatch, baseline);
      expect(head.renders[0]).toMatchObject({
        story: "b",
        imageHash: hashOf(5),
        decision: { decision: "approved", actor: "ned", at: expect.any(Number) },
      });
      const again = await batches.compareWithBatch(rerun, baseline, { includeUnchanged: true });
      expect(statesOf(again.renders)).toEqual({
        a: "unchanged",
        b: "changed",
        c: "unchanged",
        e: "added",
        d: "removed",
      });
      expect(again.unchangedCount).toBe(2);
      expect(again.renders[1]).toMatchObject({ imageHash: hashOf(7), decision: null });
    });

    it("compares across environments of one kind, so an upgrade reads as what it changed", async () => {
      const [before, after] = ["upgrade-linux-arm64-00000000000000aa", "upgrade-linux-arm64-00000000000000bb"];
      const [base, tip, later] = ["7a".repeat(20), "7b".repeat(20), "7c".repeat(20)];
      const recorded = async (environment: string, gitSha: string, branch: string, items: RecordedRender[]) => {
        const batch = await batches.beginBatch({ gitSha, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, branch });
        await batches.recordRenders(batch.id, items);
        return batches.finishBatch(batch.id, items.length);
      };
      await batches.recordCommits([{ sha: tip, parents: [base] }, { sha: later, parents: [tip] }]);
      const old = await recorded(before, base, "upgrade-main", [rendered("same", 1), rendered("moved", 2), rendered("gone", 3)]);
      const approve = (batch: typeof old, renders: { story: string; imageHash: string | null }[]) =>
        batches.decide({ environment: batch.environment, decision: "approved", actor: "ned", renders, on: { batchId: batch.id, gitSha: batch.gitSha } });
      await approve(old, [["same", 1], ["moved", 2], ["gone", 3]].map(([story, image]) => ({ story: story as string, imageHash: hashOf(image as number) })));

      const upgraded = await recorded(after, tip, "upgrade", [rendered("same", 1), rendered("moved", 4)]);
      const expected = { same: "unchanged", moved: "changed", gone: "removed" };
      const reached = await batches.compareReached(upgraded.id, { includeUnchanged: true });
      expect(statesOf(reached.renders)).toEqual(expected);
      expect(reached.renders.find(({ story }) => story === "same")!.decision).toMatchObject({ decision: "approved", actor: "ned" });
      const history = await batches.decisionsAt(after, [base, tip]);
      expect(history.map(({ environment }) => environment)).toEqual([before, before, before]);
      expect(await batches.compareFromHistory(upgraded.id, history, { includeUnchanged: true })).toEqual(reached);
      const withBatch = await batches.compareWithBatch(upgraded.id, old.id, { includeUnchanged: true });
      expect(statesOf(withBatch.renders)).toEqual(expected);
      expect(withBatch.renders.find(({ story }) => story === "same")!.decision).toMatchObject({ decision: "approved" });

      // Its base is the old environment's too, however it's found.
      expect((await batches.compareWithBaseReached(upgraded.id, "upgrade-main"))?.base.id).toBe(old.id);
      expect((await batches.baseAmong("upgrade-main", upgraded, [base, tip]))?.id).toBe(old.id);
      expect(await batches.baseAmong("upgrade-main", upgraded, [base, tip], { exactly: true })).toBeNull();
      expect((await batches.baseAmong("upgrade-main", { environment: before, gitSha: tip }, [base, tip], { exactly: true }))?.id).toBe(old.id);
      expect(statesOf((await batches.sinceBaseReached(upgraded.id, "upgrade-main")).renders)).toEqual({ moved: "changed", gone: "removed" });
      expect((await batches.batchesReaching(base, before, 5)).map(({ id }) => id)).toEqual([upgraded.id]);
      expect(await batches.commitsOfBranch("upgrade", before, 0, Number.MAX_SAFE_INTEGER)).toEqual([tip]);

      // Approved once in the new one, what changed is the reference, and the rest still needs nothing.
      await approve(upgraded, [{ story: "moved", imageHash: hashOf(4) }, { story: "gone", imageHash: null }]);
      const next = await recorded(after, later, "upgrade", [rendered("same", 1), rendered("moved", 4)]);
      expect(await batches.compareReached(next.id)).toMatchObject({ renders: [], unchangedCount: 2 });
      // A commit that doesn't reach the upgrade still reads as it did.
      const onBase = await recorded(before, base, "elsewhere", [rendered("same", 1), rendered("moved", 2), rendered("gone", 3)]);
      expect(await batches.compareReached(onBase.id)).toMatchObject({ renders: [], unchangedCount: 3 });
      // A batch is still listed only for its own environment, which is what a commit's newest render is found by.
      expect(await batches.batchesAt(tip, before)).toEqual([]);
      expect((await batches.batchesOfKindAt(tip, before)).map(({ id }) => id)).toEqual([upgraded.id]);
    });

    it("holds one approval in two environments of a kind once, and merges into only the one it's given", async () => {
      const [first, second] = ["twice-linux-arm64-00000000000000aa", "twice-linux-arm64-00000000000000bb"];
      const placed = { ...ON, story: "a", imageHash: hashOf(1), decision: "approved" as const, actor: "jo", at: 1 };
      await batches.mergeDecisions(first, [placed]);
      expect(await batches.commitsChangedBy(first, [placed])).toEqual([]);
      expect(await batches.commitsChangedBy(second, [placed])).toEqual([ON.gitSha]);
      await batches.mergeDecisions(second, [placed]);
      const begun = await batches.beginBatch({ gitSha: ON.gitSha, environment: second, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false });
      await batches.recordRenders(begun.id, [rendered("a", 1)]);
      await batches.finishBatch(begun.id, 1);
      const compared = await batches.compareWithBatch(begun.id, begun.id, { includeUnchanged: true });
      expect(compared.renders).toMatchObject([{ story: "a", state: "unchanged", decision: { actor: "jo" } }]);
    });

    it("tells an environment's kind the same way in SQL as in code", async () => {
      const ids = [
        "kind-linux-arm64-00000000000000aa", "kind-linux-arm64-ffffffffffffffff", "kind-linux-arm64-FFFFFFFFFFFFFFFF", "kind-linux-arm64-0", "kind-linux-arm64-", "kind-linux-arm64",
        "kind-linux-arm-00000000000000aa", "kind-linux-arm64-v8-00000000000000aa", "kind-linux-amd64-00000000000000aa", "00000000000000aa",
      ];
      for (const [at, id] of ids.entries()) await batches.mergeDecisions(id, [{ ...ON, story: `kind-${at}`, imageHash: null, decision: "approved", actor: "jo", at: 1 }]);
      for (const asked of [...ids, "kind-linux-arm64-1234567812345678"]) {
        const found = (await batches.decisionsAt(asked, [ON.gitSha])).map(({ environment }) => environment);
        expect(found.sort(), asked).toEqual(ids.filter((id) => environmentKind(id) === environmentKind(asked)).sort());
      }
    });

    it("never compares across kinds of environment", async () => {
      const other = await batches.beginBatch({ gitSha: SHA_1, environment: "other", scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      await batches.recordRenders(other.id, [rendered("a", 1)]);
      await batches.finishBatch(other.id, 1);
      // That baseline has the same image for the same story, in another environment.
      await expect(batches.compareWithBatch(other.id, baseline)).rejects.toMatchObject({ code: "no-baseline-batch" });
      // Approved in "shared" and not here, so a decision doesn't cross either.
      expect(await batches.decisionsAt("other", [ON.gitSha])).toEqual([]);
      const { renders: compared } = await batches.compareFromHistory(other.id, await batches.decisionsAt("other", [ON.gitSha]));
      expect(compared).toMatchObject([{ story: "a", state: "added", decision: null }]);
      const here = await batches.beginBatch({ gitSha: SHA_0, environment: "other", scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      await batches.recordRenders(here.id, [rendered("a", 2)]);
      await batches.finishBatch(here.id, 1);
      expect((await batches.compareWithBatch(other.id, here.id)).renders).toMatchObject([{ story: "a", state: "changed", decision: null }]);
    });

    it("leaves a crashed batch recording, beside the new batch that replaces it", async () => {
      const environment = "crash";
      const crashed = await batches.beginBatch({ gitSha: SHA_1, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      await batches.recordRenders(crashed.id, [rendered("a", 1)]);

      const dying = over((adapter) => failing(adapter, () => true));
      await expect(dying.recordRenders(crashed.id, [rendered("b", 2)])).rejects.toThrow("Simulated");

      await expect(batches.finishBatch(crashed.id, 2)).rejects.toMatchObject({ code: "wrong-render-count" });
      await expect(batches.compareFromHistory(crashed.id, [])).rejects.toMatchObject({ code: "batch-not-finished" });
      await expect(batches.compareWithBatch(crashed.id, baseline)).rejects.toMatchObject({ code: "batch-not-finished" });

      const fresh = await batches.beginBatch({ gitSha: SHA_1, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      await batches.recordRenders(fresh.id, [rendered("a", 1), rendered("b", 2)]);
      expect(await batches.finishBatch(fresh.id, 2)).toMatchObject({ status: "complete", failedCount: 0 });
    });

    it("survives writes being resent, and ends with a complete batch", async () => {
      const environment = "retried";
      const replayed = over(replaying);
      const batch = await batches.beginBatch({ gitSha: SHA_2, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      await replayed.recordRenders(batch.id, [rendered("a", 8)]);
      expect(await replayed.finishBatch(batch.id, 1)).toMatchObject({ status: "complete" });
      await batches.decide({ on: ON,
        environment,
        decision: "approved",
        actor: "ned",
        renders: [{ story: "a", imageHash: hashOf(8) }],
      });
      const decisions = await batches.decisionsAt(environment, [ON.gitSha]);
      expect(decisions).toHaveLength(1);
      expect(await replayed.compareFromHistory(batch.id, decisions, { includeUnchanged: true })).toMatchObject({ renders: [{ story: "a", state: "unchanged" }], unchangedCount: 1 });
      expect(await batches.decisionsAt("another environment", [ON.gitSha])).toEqual([]);
    });

    it("keeps what a batch was recorded against", async () => {
      const environment = "dirty";
      const storyFilter = { patterns: ["a*", "typo*"], unmatched: ["typo*"] };
      const batch = await batches.beginBatch({
        gitSha: SHA_2,
        environment,
        scale: 1, viewport: { width: 1200, height: 900 },
        dirty: true,
        storyFilter,
      });
      expect(batch).toMatchObject({ dirty: true, storyFilter });
      await batches.recordRenders(batch.id, [rendered("a", 9)]);
      expect(await batches.finishBatch(batch.id, 1)).toMatchObject({ dirty: true, storyFilter });
      expect(await batches.getBatch(batch.id)).toMatchObject({ dirty: true, storyFilter });

      const clean = await batches.beginBatch({ gitSha: SHA_2, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      expect(clean).toMatchObject({ dirty: false, storyFilter: null });
      expect(await batches.getBatch(clean.id)).toMatchObject({ dirty: false, storyFilter: null });
    });

    it("compares with what a commit reaches by the graph it was told, through every parent", async () => {
      const [merged, left, right, root, unrelated] = ["a", "b", "c", "d", "9"].map((digit) => digit!.repeat(40)) as [string, string, string, string, string];
      await batches.recordCommits([{ sha: merged, parents: [left, right] }, { sha: right, parents: [root] }, { sha: left, parents: [root] }, { sha: root, parents: [] }]);
      await batches.recordCommits([{ sha: merged, parents: [left, right] }]);
      const environment = "reached";
      const batch = await batches.beginBatch({ gitSha: merged, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false });
      await batches.recordRenders(batch.id, [rendered("through-a-merge", 1), rendered("elsewhere", 2), rendered("no-decision", 3)]);
      await batches.finishBatch(batch.id, 3);
      const decision = { decision: "approved" as const, actor: "ned", at: 1, batchId: ON.batchId };
      await batches.mergeDecisions(environment, [{ story: "through-a-merge", imageHash: hashOf(1), gitSha: right, ...decision }, { story: "elsewhere", imageHash: hashOf(2), gitSha: unrelated, ...decision }]);
      const { renders } = await batches.compareReached(batch.id, { includeUnchanged: true });
      expect(renders.map(({ story, state }) => [story, state])).toEqual([["elsewhere", "added"], ["no-decision", "added"], ["through-a-merge", "unchanged"]]);
    });

    it("finds the newest finished batch at each commit that reaches one, through a merge, in its environment alone", async () => {
      // A stack root ← first ← second ← third, and a side branch merged into it after second.
      const [root, first, second, third, side, merge, unknown] = ["1", "2", "3", "4", "5", "6", "7"].map((digit) => `${"f".repeat(39)}${digit}`) as [string, string, string, string, string, string, string];
      await batches.recordCommits([
        { sha: first, parents: [root] },
        { sha: second, parents: [first] },
        { sha: third, parents: [second] },
        { sha: side, parents: [root] },
        { sha: merge, parents: [side, second] },
      ]);
      const environment = "descending";
      const at = async (gitSha: string, finish = true, inEnvironment = environment) => {
        const batch = await batches.beginBatch({ gitSha, environment: inEnvironment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false });
        return finish ? (await batches.finishBatch(batch.id, 0)).id : batch.id;
      };
      await at(root);
      await at(first);
      await at(second);
      const newerAtSecond = await at(second);
      await at(second, false);
      await at(third, false);
      await at(third, true, "descending elsewhere");
      await at(side);
      const atMerge = await at(merge);

      const reaching = async (gitSha: string, limit = 50) => (await batches.batchesReaching(gitSha, environment, limit)).map(({ id }) => id);
      expect(await reaching(first)).toEqual([atMerge, newerAtSecond]);
      expect(await reaching(first, 1)).toEqual([atMerge]);
      expect(await reaching(side)).toEqual([atMerge]);
      expect(await reaching(merge)).toEqual([]);
      expect(await reaching(unknown)).toEqual([]);
      expect(await batches.batchesReaching(first, "descending elsewhere", 50)).toMatchObject([{ gitSha: third, status: "complete" }]);
    });

    it("finds the newest finished batch on a branch, or anywhere", async () => {
      const on = (branch: string) => batches.beginBatch({ gitSha: SHA_0, environment: "newest", scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, branch });
      const finishedOnTopic = await on("topic-newest");
      await batches.finishBatch(finishedOnTopic.id, 0);
      await on("topic-newest");
      expect((await batches.newestFinished("topic-newest"))?.id).toBe(finishedOnTopic.id);
      expect(await batches.newestFinished("no-such-branch")).toBeNull();
      expect((await batches.newestFinished())?.id).toBe(finishedOnTopic.id);
    });

    it("finds the newest finished batch of every story on a branch, and a filtered one only if there's none", async () => {
      const on = (branch: string, filtered: boolean) =>
        batches.beginBatch({ gitSha: SHA_0, environment: "newest", scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, branch, storyFilter: filtered ? { patterns: ["a"], unmatched: [] } : null });
      const finished = async (branch: string, filtered: boolean) => (await batches.finishBatch((await on(branch, filtered)).id, 0)).id;
      const filteredFirst = await finished("topic-whole", true);
      expect((await batches.newestFinishedWhole("topic-whole"))?.id).toBe(filteredFirst);
      const whole = await finished("topic-whole", false);
      const filteredAfter = await finished("topic-whole", true);
      expect((await batches.newestFinishedWhole("topic-whole"))?.id).toBe(whole);
      expect((await batches.newestFinished("topic-whole"))?.id).toBe(filteredAfter);
      expect(await batches.newestFinishedWhole("no-such-branch")).toBeNull();
    });

    it("keeps a batch's scale, whole or not", async () => {
      for (const scale of [1, 1.5, 2]) {
        const batch = await batches.beginBatch({ gitSha: SHA_0, environment: "scaled", scale, viewport: { width: 1200, height: 900 }, dirty: false, });
        expect(batch.scale).toBe(scale);
        expect((await batches.getBatch(batch.id))?.scale).toBe(scale);
        expect((await batches.finishBatch(batch.id, 0)).scale).toBe(scale);
        expect((await batches.compareFromHistory(batch.id, [])).batch.scale).toBe(scale);
      }
    });

    it("keeps the window a batch laid out in, and only the stories that differ from it", async () => {
      const viewport = { width: 640, height: 480 };
      const batch = await batches.beginBatch({ gitSha: SHA_0, environment: "sized", scale: 1, viewport, dirty: false });
      expect((await batches.getBatch(batch.id))?.viewport).toEqual(viewport);
      const phone = { width: 414, height: 896 };
      await batches.recordRenders(batch.id, [{ story: "a", failure: "boom", viewport: phone }, { story: "b", failure: "boom" }]);
      expect(await batches.storyViewportsOf(batch.id)).toEqual({ a: phone });
      expect((await batches.finishBatch(batch.id, 2)).viewport).toEqual(viewport);
      await expect(batches.beginBatch({ gitSha: SHA_0, environment: "sized", scale: 1, viewport: { width: 0, height: 480 }, dirty: false })).rejects.toThrow(RangeError);
    });

    it("fits a whole statement of renders with a window of their own, past what one statement holds", async () => {
      const batch = await batches.beginBatch({ gitSha: SHA_0, environment: "sized-many", scale: 1, viewport: { width: 640, height: 480 }, dirty: false });
      const renders = Array.from({ length: 100 }, (_, i) => ({ story: `story--${i}`, failure: "boom", viewport: { width: 100 + i, height: 200 + i } }));
      await batches.recordRenders(batch.id, renders);
      expect(await batches.storyViewportsOf(batch.id)).toEqual(Object.fromEntries(renders.map(({ story, viewport }) => [story, viewport])));
    });

    it("compares with a finished batch in its environment, and refuses any other", async () => {
      const environment = "against-a-batch";
      const begin = (env = environment) => batches.beginBatch({ gitSha: SHA_0, environment: env, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      const finished = async (env: string | undefined, rows: readonly RecordedRender[]) => {
        const batch = await begin(env);
        await batches.recordRenders(batch.id, rows);
        return batches.finishBatch(batch.id, rows.length);
      };
      const first = await finished(undefined, [rendered("a", 1), rendered("b", 2), rendered("gone", 4)]);
      const second = await finished(undefined, [rendered("a", 1), rendered("b", 3), rendered("fresh", 5)]);

      const { renders: compared, unchangedCount } = await batches.compareWithBatch(second.id, first.id);
      expect(unchangedCount).toBe(1);
      expect(compared.map(({ story, state, goldenHash }) => [story, state, goldenHash])).toEqual([
        ["b", "changed", hashOf(2)],
        ["fresh", "added", null],
        ["gone", "removed", hashOf(4)],
      ]);

      const elsewhere = await finished("against-a-batch-elsewhere", [rendered("a", 1)]);
      const recording = await begin();
      for (const baseline of [elsewhere.id, recording.id, "00000000-0000-4000-8000-000000000000"]) {
        await expect(batches.compareWithBatch(second.id, baseline)).rejects.toMatchObject({ code: "no-baseline-batch" });
      }
    });

    it("keeps which batch really rendered a batch's images, and which didn't", async () => {
      const environment = "reused";
      const rendered_ = await batches.beginBatch({ gitSha: SHA_0, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      expect(rendered_.reusedFromBatch).toBeNull();
      expect((await batches.getBatch(rendered_.id))?.reusedFromBatch).toBeNull();

      const reused = await batches.beginBatch({
        gitSha: SHA_1,
        environment,
        scale: 1, viewport: { width: 1200, height: 900 },
        dirty: false,
        reusedFromBatch: rendered_.id,
      });
      expect(reused.reusedFromBatch).toBe(rendered_.id);
      await batches.recordRenders(reused.id, [rendered("a", 11)]);
      expect((await batches.finishBatch(reused.id, 1)).reusedFromBatch).toBe(rendered_.id);
      expect((await batches.getBatch(reused.id))?.reusedFromBatch).toBe(rendered_.id);
      expect((await batches.batchesAt(SHA_1, environment))[0]?.reusedFromBatch).toBe(rendered_.id);
      expect((await batches.compareFromHistory(reused.id, [])).batch.reusedFromBatch).toBe(rendered_.id);
    });

    it("keeps the image of a story that failed after rendering, and lists it as failed", async () => {
      const environment = "play";
      const batch = await batches.beginBatch({ gitSha: SHA_0, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      const played = [
        { ...rendered("a", 10), failure: "play: threw" },
        rendered("b", 11),
        { story: "c", failure: "Render threw" },
      ];
      await batches.recordRenders(batch.id, played);
      await batches.finishBatch(batch.id, 3);
      const first = await batches.compareFromHistory(batch.id, []);
      expect(first.renders.map(({ story, state, imageHash, failure }) => [story, state, imageHash, failure])).toEqual([
        ["a", "failed", hashOf(10), "play: threw"],
        ["b", "added", hashOf(11), null],
        ["c", "failed", null, "Render threw"],
      ]);

      const clean = await batches.beginBatch({ gitSha: SHA_1, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      await batches.recordRenders(clean.id, [rendered("a", 10), rendered("b", 11)]);
      await batches.finishBatch(clean.id, 2);

      const next = await batches.beginBatch({ gitSha: SHA_2, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      await batches.recordRenders(next.id, [played[0]!, played[1]!]);
      await batches.finishBatch(next.id, 2);
      const compared = await batches.compareWithBatch(next.id, clean.id);
      expect(compared.unchangedCount).toBe(1);
      expect(compared.renders.map(({ story, state }) => [story, state])).toEqual([["a", "failed"]]);
    });

    it("fits a whole statement of the longest failures", async () => {
      const environment = "long-play";
      const batch = await batches.beginBatch({ gitSha: SHA_0, environment, scale: 1, viewport: { width: 1200, height: 900 }, dirty: false, });
      const count = 100;
      const long = "x".repeat(2_000);
      await batches.recordRenders(
        batch.id,
        Array.from({ length: count }, (_, i) => ({ story: `s${i}`, failure: long })),
      );
      expect(await batches.finishBatch(batch.id, count)).toMatchObject({ status: "failed", failedCount: count });
      const { renders: compared } = await batches.compareFromHistory(batch.id, []);
      expect(compared).toHaveLength(count);
      expect(compared[0]).toMatchObject({ failure: long });
    });

    describe("from another store", () => {
      const received = (environment: string) => ({
        id: crypto.randomUUID(),
        gitSha: SHA_0,
        environment,
        startedAt: 1_000,
        dirty: false,
        storyFilter: null,
        reusedFromBatch: null,
        scale: 2, viewport: { width: 1200, height: 900 },
      });
      const on = (decision: DecisionKind, actor: string, at: number) => ({ story: "a", imageHash: hashOf(1), decision, actor, at, gitSha: ON.gitSha, batchId: ON.batchId });
      const decisionsOn = async (batchId: string) => {
        const { environment } = (await batches.getBatch(batchId))!;
        const [newest] = decisionsThatCount(await batches.decisionsAt(environment, [ON.gitSha, SHA_0, SHA_1]));
        if (newest === undefined) return null;
        const { decision, actor, at, gitSha, batchId: madeOn } = newest;
        return { decision, actor, at, gitSha, batchId: madeOn };
      };
      const finished = async (environment: string, items: readonly RecordedRender[] = [rendered("a", 1)], finishedAt?: number) => {
        const batch = received(environment);
        await batches.receiveBatch(batch);
        await batches.recordRenders(batch.id, items);
        await batches.finishBatch(batch.id, items.length, finishedAt);
        return batch;
      };

      it("keeps a batch's identity and its times", async () => {
        const batch = received("received-batch");
        expect(await batches.receiveBatch(batch)).toMatchObject({ ...batch, status: "recording", finishedAt: null });
        await batches.recordRenders(batch.id, [rendered("a", 1)]);
        expect(await batches.finishBatch(batch.id, 1, 2_000)).toMatchObject({ id: batch.id, status: "complete", startedAt: 1_000, finishedAt: 2_000 });
      });

      it("takes the newest batch to be the one that started last, whichever arrived last", async () => {
        const branch = "received-out-of-order";
        const later = { ...received(branch), branch, startedAt: 2_000 };
        const earlier = { ...received(branch), branch };
        for (const batch of [later, earlier]) {
          await batches.receiveBatch(batch);
          await batches.finishBatch(batch.id, 0);
        }
        expect((await batches.newestFinished(branch))?.id).toBe(later.id);
        expect((await batches.batchesAt(SHA_0, branch))[0]?.id).toBe(later.id);
      });

      it("of batches that started at once, takes the newest to be the one with the greater ID, whichever arrived last", async () => {
        const branch = "received-at-once";
        const [root, tied, next] = ["c0".repeat(20), "c1".repeat(20), "c2".repeat(20)];
        await batches.recordCommits([{ sha: tied, parents: [root] }, { sha: next, parents: [tied] }]);
        const [lesser, greater] = [{ ...received(branch), branch, gitSha: tied }, { ...received(branch), branch, gitSha: tied }].sort((a, b) => (a.id < b.id ? -1 : 1)) as [ReceivedBatch, ReceivedBatch];
        const feature = { ...received(branch), branch: "topic", gitSha: next };
        for (const batch of [greater, lesser, feature]) {
          await batches.receiveBatch(batch);
          await batches.finishBatch(batch.id, 0);
        }
        expect((await batches.newestFinished(branch))?.id).toBe(greater.id);
        expect((await batches.batchesAt(tied, branch))[0]?.id).toBe(greater.id);
        expect((await batches.batchesReaching(root, branch, 2)).find(({ gitSha }) => gitSha === tied)?.id).toBe(greater.id);
        expect((await batches.baseAmong(branch, feature, [next, tied]))?.id).toBe(greater.id);
        expect((await batches.approvedSinceReached(feature.id, branch)).base?.id).toBe(greater.id);
        expect((await batches.compareWithBaseReached(feature.id, branch))?.base.id).toBe(greater.id);
      });

      it("says how far a batch got when it's sent again, and refuses a different one under its ID", async () => {
        const batch = await finished("received-again", undefined, 2_000);
        expect(await batches.receiveBatch(batch)).toMatchObject({ status: "complete", finishedAt: 2_000 });
        // Typed so that every fact of a batch has a different value here.
        const different: Omit<Required<ReceivedBatch>, "id"> = {
          gitSha: SHA_1,
          environment: "received-elsewhere",
          startedAt: 999,
          dirty: true,
          storyFilter: { patterns: ["a*"], unmatched: [] },
          reusedFromBatch: ON.batchId,
          scale: 3,
          viewport: { width: 1, height: 1 },
          branch: "other",
        };
        const accepted: string[] = [];
        for (const [fact, value] of Object.entries(different)) {
          await batches.receiveBatch({ ...batch, [fact]: value }).then(
            () => accepted.push(fact),
            (error) => expect(error).toMatchObject({ code: "batch-conflict" }),
          );
        }
        expect(accepted).toEqual([]);
        expect(await batches.getBatch(batch.id)).toMatchObject({ ...batch, branch: null, status: "complete" });
      });

      it("takes renders sent again as a finished batch holds them, and refuses any other", async () => {
        const held: RecordedRender[] = [rendered("a", 1), { story: "b", failure: "boom" }, { ...rendered("c", 2), failure: "threw" }, { ...rendered("d", 3), viewport: { width: 320, height: 640 } }];
        const batch = await finished("finished-sent-again", held);
        await batches.recordRenders(batch.id, held);
        await batches.recordRenders(batch.id, held.slice(1, 3));
        for (const other of [
          rendered("a", 4),
          { story: "a", failure: "boom" },
          { story: "b", failure: "another" },
          rendered("c", 2),
          { ...rendered("c", 2), failure: "another" },
          rendered("d", 3),
          { ...rendered("d", 3), viewport: { width: 320, height: 641 } },
          rendered("e", 1),
        ]) {
          // Beside one it holds exactly, which doesn't make the other count.
          const renders = [other.story === "a" ? held[1]! : held[0]!, other];
          await expect(batches.recordRenders(batch.id, renders), JSON.stringify(other)).rejects.toMatchObject({ code: "batch-finished" });
        }
        expect((await batches.readBatch(batch.id)).renders).toEqual(held);
      });

      it("reads back what a batch holds, in pages", async () => {
        const batch = await finished("read-back", [rendered("a", 1), rendered("b", 2), { story: "c", failure: "boom" }, { ...rendered("d", 3), failure: "threw" }]);
        const first = await batches.readBatch(batch.id, "", 3);
        expect(first.renders).toEqual([
          { story: "a", imageHash: hashOf(1) },
          { story: "b", imageHash: hashOf(2) },
          { story: "c", failure: "boom" },
        ]);
        expect(first.next).not.toBeNull();
        const second = await batches.readBatch(batch.id, first.next!, 3);
        expect(second.renders).toEqual([{ story: "d", imageHash: hashOf(3), failure: "threw" }]);
        expect(second.next).toBeNull();
      });

      it("won't read a batch that hasn't finished", async () => {
        const batch = received("read-unfinished");
        await batches.receiveBatch(batch);
        await expect(batches.readBatch(batch.id)).rejects.toMatchObject({ code: "batch-not-finished" });
      });

      it("lets the latest decision win, whichever order they arrive in", async () => {
        const [older, newer] = [on("undone", "bob", 1_000), on("approved", "ned", 2_000)];
        for (const [environment, order] of [["merge-forward", [older, newer]], ["merge-backward", [newer, older]]] as const) {
          const batch = await finished(environment);
          for (const decision of order) await batches.mergeDecisions(environment, [decision]);
          expect(await decisionsOn(batch.id)).toEqual({ decision: "approved", actor: "ned", at: 2_000, gitSha: ON.gitSha, batchId: ON.batchId });
        }
      });

      it("settles the same moment the same way in either order, with an undo winning", async () => {
        const [approval, undo] = [on("approved", "ned", 1_000), on("undone", "bob", 1_000)];
        for (const [environment, order] of [["tie-forward", [approval, undo]], ["tie-backward", [undo, approval]]] as const) {
          const batch = await finished(environment);
          for (const decision of order) await batches.mergeDecisions(environment, [decision]);
          expect((await decisionsOn(batch.id))?.decision).toBe("undone");
        }
      });

      it("keeps the same batch for two approvals at the same moment, in either order", async () => {
        const later = "ffffffff-ffff-4fff-8fff-ffffffffffff";
        const [first, second] = [on("approved", "ned", 1_000), { ...on("approved", "ned", 1_000), batchId: later }];
        for (const [environment, order] of [["same-forward", [first, second]], ["same-backward", [second, first]]] as const) {
          const batch = await finished(environment);
          for (const decision of order) await batches.mergeDecisions(environment, [decision]);
          expect((await decisionsOn(batch.id))?.batchId).toBe(later);
        }
      });

      it("reads an undo first at the same moment, across commits", async () => {
        const batch = await finished("tie-across-commits");
        await batches.mergeDecisions("tie-across-commits", [{ ...on("approved", "ned", 1_000), gitSha: SHA_0 }, { ...on("undone", "bob", 1_000), gitSha: SHA_1 }]);
        const { renders } = await batches.compareWithBatch(batch.id, batch.id, { includeUnchanged: true });
        expect(renders.find(({ story }) => story === "a")?.decision?.decision).toBe("undone");
        expect((await decisionsOn(batch.id))?.decision).toBe("undone");
});

      it("doesn't change whose a decision is when it's sent back", async () => {
        const batch = await finished("sent-back");
        await batches.mergeDecisions("sent-back", [on("approved", "alice", 1_000)]);
        await batches.mergeDecisions("sent-back", [on("approved", "zed", 1_000)]);
        expect(await decisionsOn(batch.id)).toEqual({ decision: "approved", actor: "alice", at: 1_000, gitSha: ON.gitSha, batchId: ON.batchId });
      });

      it("merges more decisions than one statement holds, and a resend changes nothing", async () => {
        const many = Array.from({ length: 45 }, (_, i) => ({ ...on("approved", "ned", 1_000), story: `s${i}` }));
        await over(replaying).mergeDecisions("merge-many", many);
        const batch = await finished("merge-many", many.map(({ story }) => rendered(story, 1)));
        const { renders: read } = await batches.compareWithBatch(batch.id, batch.id, { includeUnchanged: true });
        expect(read.every(({ decision }) => decision?.decision === "approved")).toBe(true);
      });

      it("takes a removal, which reads back as none of any image, and as a removal in a comparison", async () => {
        const environment = "merged-removal";
        const onThis = await finished(environment, [rendered("b", 2)]);
        const approval = on("approved", "ned", 1_000);
        const removal = { ...on("approved", "alice", 2_000), imageHash: null, batchId: onThis.id };
        await over(replaying).mergeDecisions(environment, [approval, removal]);

        const decisions = await batches.decisionsAt(environment, [ON.gitSha]);
        expect(decisions).toHaveLength(2);
        expect(decisions).toContainEqual({ ...removal, environment });
        expect(decisions).toContainEqual({ ...approval, environment });

        // On the batch it was made on, a is removed, and that's approved.
        const { renders } = await batches.compareFromHistory(onThis.id, decisions);
        expect(renders).toEqual([
          { story: "b", state: "added", imageHash: hashOf(2), goldenHash: null, failure: null, decision: null },
          { story: "a", state: "removed", imageHash: null, goldenHash: hashOf(1), goldenBatchId: ON.batchId, failure: null, decision: { decision: "approved", actor: "alice", at: 2_000 } },
        ]);

        // After it, a is gone, and if it comes back it's new.
        const after = await finished(environment, [rendered("b", 2)]);
        expect((await batches.compareFromHistory(after.id, decisions)).renders.map(({ story }) => story)).toEqual(["b"]);
        const back = await finished(environment, [rendered("a", 1)]);
        expect((await batches.compareFromHistory(back.id, decisions)).renders).toMatchObject([{ story: "a", state: "added", goldenHash: null }]);
      });

      it("lets the latest say about a removal win, whichever order they arrive in", async () => {
        const removal = (decision: DecisionKind, actor: string, at: number) => ({ ...on(decision, actor, at), imageHash: null });
        const [older, newer] = [removal("approved", "ned", 1_000), removal("undone", "bob", 2_000)];
        for (const [environment, order] of [["removal-forward", [older, newer]], ["removal-backward", [newer, older]]] as const) {
          for (const decision of order) await batches.mergeDecisions(environment, [decision]);
          expect(await batches.decisionsAt(environment, [ON.gitSha])).toEqual([{ ...newer, environment }]);
        }
      });
    });
  });
}
