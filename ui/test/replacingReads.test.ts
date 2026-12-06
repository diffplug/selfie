import { expect, test } from "vitest";
import { replacingReads } from "../src/client/replacingReads.ts";

/** Reads that answer only when told to, and reject as a fetch does when aborted. */
function pending() {
  const answers: ((value: string) => void)[] = [];
  const failures: ((failed: unknown) => void)[] = [];
  const read = (signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      answers.push(resolve);
      failures.push(reject);
      signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  return { read, answers, failures };
}

const settled = async (promise: Promise<void>) => {
  let done = false;
  void promise.then(() => (done = true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return done;
};

test("a read that's replaced settles only once its replacement has been kept", async () => {
  const { read, answers } = pending();
  const kept: string[] = [];
  const reads = replacingReads(read, (value) => kept.push(value), () => undefined);
  const first = reads.start();
  const second = reads.start();
  expect(await settled(first)).toBe(false);
  answers[1]!("newer");
  await first;
  expect(kept).toEqual(["newer"]);
  await second;
});

test("a replaced read's answer isn't kept, even when it comes after it was replaced", async () => {
  const kept: string[] = [];
  const answers: ((value: string) => void)[] = [];
  // Ignores its signal, as a read that already had its answer would.
  const read = () => new Promise<string>((resolve) => answers.push(resolve));
  const reads = replacingReads(read, (value) => kept.push(value), () => undefined);
  const first = reads.start();
  reads.start();
  answers[0]!("older");
  expect(await settled(first)).toBe(false);
  answers[1]!("newer");
  await first;
  expect(kept).toEqual(["newer"]);
});

test("only the newest read's failure is told of", async () => {
  const { read, failures } = pending();
  const failed: unknown[] = [];
  const reads = replacingReads(read, () => undefined, (why) => failed.push(why));
  const first = reads.start();
  reads.start();
  failures[1]!("down");
  await first;
  expect(failed).toEqual(["down"]);
});

test("aborted with nothing after it, a read settles and is no longer going", async () => {
  const { read } = pending();
  const kept: string[] = [];
  const reads = replacingReads(read, (value) => kept.push(value), () => undefined);
  const only = reads.start();
  expect(reads.reading()).toBe(true);
  reads.abort();
  await only;
  expect(reads.reading()).toBe(false);
  expect(kept).toEqual([]);
});
