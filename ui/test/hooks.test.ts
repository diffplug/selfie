import { describe, expect, test } from "vitest";
import { RequestError } from "../src/client/api.ts";
import { loading, type Read } from "../src/client/hooks.ts";

/** A load that settles when it's told to, and never heeds the signal, as one from a shared cache doesn't. */
function deferred<T>() {
  let resolve!: (data: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((pass, fail) => {
    resolve = pass;
    reject = fail;
  });
  return { load: () => promise, resolve, reject };
}

/** Lets what settled reach whoever hears of it. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve));

describe("loading", () => {
  test("says how a load settled, as its answer or as why it has none", async () => {
    const heard: Read<string>[] = [];
    const [passes, fails, throws] = [deferred<string>(), deferred<string>(), deferred<string>()];
    for (const { load } of [passes, fails, throws]) loading(load, (read) => heard.push(read));
    const refused = new RequestError("bad-response", "The server answered 503.", null, 503);
    passes.resolve("a");
    fails.reject(refused);
    throws.reject(new Error("This browser decodes image c as other pixels."));
    await settled();
    expect(heard).toEqual([
      { data: "a", error: null },
      { data: null, error: refused },
      { data: null, error: new RequestError("unexpected", "This browser decodes image c as other pixels.") },
    ]);
    expect(heard[2]!.error).toMatchObject({ code: "unexpected" });
  });

  test("says nothing of a load that was called off, however it settles after, so an earlier one's late answer never replaces a later one's", async () => {
    // As a screen that went from A to B to C holds them: only the last was never called off.
    let shown: (Read<string> & { readonly key: string }) | null = null;
    const loads = { a: deferred<string>(), b: deferred<string>(), c: deferred<string>() };
    const show = (key: keyof typeof loads) => loading(loads[key].load, (read) => (shown = { key, ...read }));
    show("a")();
    show("b")();
    show("c");
    loads.a.resolve("a's");
    loads.c.reject(new Error("C can't be drawn here."));
    await settled();
    expect(shown).toMatchObject({ key: "c", data: null, error: { message: "C can't be drawn here." } });
    loads.b.resolve("b's");
    await settled();
    expect(shown).toMatchObject({ key: "c", data: null, error: { message: "C can't be drawn here." } });
  });

  test("gives a load the signal that calling it off aborts", () => {
    let given: AbortSignal | null = null;
    const callOff = loading(
      (signal) => {
        given = signal;
        return new Promise<string>(() => undefined);
      },
      () => undefined,
    );
    expect(given!.aborted).toBe(false);
    callOff();
    expect(given!.aborted).toBe(true);
  });
});
