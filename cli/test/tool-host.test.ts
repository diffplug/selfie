import { keyedToolContent, parseToolAnnounce } from "@dor-tools/api/osc";
import { expect, test } from "vitest";
import { takeToolHost } from "../src/tool-host.ts";

const KEY = "AAAAAAAAAAAAAAAAAAAA_-";

test("says where the page is, under the run's key, as one message", () => {
  const written: string[] = [];
  takeToolHost({ DOR_TOOL_KEY: KEY }, (text) => written.push(text))!.serving({ port: 6008, path: "/batches/a" });
  expect(written).toHaveLength(1);
  // As the terminal reads it.
  const content = keyedToolContent(/^\x1b\]367;(.*)\x1b\\$/s.exec(written[0]!)![1]!, KEY);
  expect(parseToolAnnounce(content!)).toMatchObject({ port: 6008, path: "/batches/a" });
});

test("takes the key out of the environment, so nothing Selfie starts has it", () => {
  const env = { DOR_TOOL_KEY: KEY, PATH: "/bin" };
  takeToolHost(env, () => undefined);
  expect(env).toEqual({ PATH: "/bin" });
});

test.each([[undefined], [""], ["short"], [`${KEY}\x1b`], [`${KEY}A`]])("has no host with a key of %j", (key) => {
  expect(takeToolHost({ DOR_TOOL_KEY: key }, () => undefined)).toBeUndefined();
});
