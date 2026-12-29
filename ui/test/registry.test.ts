import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostedListing } from "../src/worker/projects.ts";
import { registry } from "../src/worker/registry.ts";

const MINUTE = 60_000;
const one: HostedListing = { id: "7", owner: "someone", name: "hidden", defaultBranch: "main", formerNames: [], listedPrivate: true };
const two = { ...one, id: "8", name: "other" };
let clock = 0;
let answer: () => Promise<readonly HostedListing[]>;
let asked = 0;
const make = () => registry(() => (asked++, answer()), () => clock);
const down = () => Promise.reject(new Error("down"));

beforeEach(() => {
  clock = 1_000_000;
  asked = 0;
  answer = async () => [one];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => void vi.restoreAllMocks());

it("reads the list once a minute", async () => {
  const projects = make();
  expect(await projects.list()).toEqual([one]);
  answer = async () => [one, two];
  clock += MINUTE - 1;
  expect(await projects.list()).toEqual([one]);
  expect(asked).toBe(1);
  clock += 1;
  expect(await projects.list()).toEqual([one, two]);
});

it("uses the last list for an hour while Postgres can't say, asking again every few seconds", async () => {
  const projects = make();
  await projects.list();
  answer = down;
  clock += MINUTE;
  expect(await projects.list()).toEqual([one]);
  expect(await projects.list()).toEqual([one]);
  expect(asked).toBe(2);
  clock += 5_000;
  expect(await projects.list()).toEqual([one]);
  expect(asked).toBe(3);
  clock = 1_000_000 + 60 * MINUTE;
  await expect(projects.list()).rejects.toThrow("can't be read");
  answer = async () => [two];
  clock += 5_000;
  expect(await projects.list()).toEqual([two]);
});

it("fails when nothing was ever read, and never takes that for an empty list", async () => {
  answer = down;
  const projects = make();
  await expect(projects.list()).rejects.toThrow("can't be read");
  await expect(projects.list()).rejects.toThrow("can't be read");
  expect(asked).toBe(1);
});

it("gives up on an answer that never comes", async () => {
  vi.useFakeTimers();
  try {
    answer = () => new Promise(() => undefined);
    const listed = expect(make().list()).rejects.toThrow("can't be read");
    await vi.advanceTimersByTimeAsync(5_000);
    await listed;
  } finally {
    vi.useRealTimers();
  }
});

it("never lets a late answer replace one asked for since", async () => {
  let late: (projects: readonly HostedListing[]) => void = () => undefined;
  answer = () => new Promise((resolve) => (late = resolve));
  const projects = make();
  const first = projects.list();
  clock += 1_000;
  answer = async () => [two];
  expect(await projects.list()).toEqual([two]);
  late([one]);
  expect(await first).toEqual([two]);
  expect(await projects.list()).toEqual([two]);
});

it("reads the list again for someone who has added to it since, but not while Postgres can't say", async () => {
  const projects = make();
  await projects.list();
  answer = async () => [one, two];
  clock += 1_000;
  expect(await projects.list(clock - 2_000)).toEqual([one]);
  expect(await projects.list(clock - 1_000)).toEqual([one, two]);
  answer = down;
  expect(await projects.list(clock + 1)).toEqual([one, two]);
  expect(await projects.list(clock + 1)).toEqual([one, two]);
  expect(asked).toBe(3);
});
