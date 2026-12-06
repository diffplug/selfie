import { describe, expect, test } from "vitest";
import { storyError } from "../src/worker/protocol.ts";

describe("storyError", () => {
  test("drops the terminal colors vitest's expect puts in a message", () => {
    const colored = "\x1b[2mexpect(\x1b[22m\x1b[31melement\x1b[39m\x1b[2m).toHaveFocus()\x1b[22m";
    expect(storyError({ source: "play", message: colored })).toEqual({ source: "play", message: "expect(element).toHaveFocus()" });
  });

  test("cuts to 400 characters once the colors are gone, so they don't use up the room", () => {
    expect(storyError({ source: "play", message: "\x1b[31mx\x1b[39m".repeat(500) }).message).toBe("x".repeat(400));
  });
});
