import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { githubApp } from "../src/worker/github.ts";

const REPOSITORY = { id: "42", owner: "diffplug", name: "selfie" };
const SHA = "a".repeat(40);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });

/** GitHub as the App sees it: each installation token it mints, and which of them it still takes. */
function github(repository: unknown = { id: 42, private: false }, installed = 42, role: unknown = null) {
  const minted: string[] = [];
  const revoked = new Set<string>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const { pathname } = new URL(url);
      const token = new Headers(init.headers).get("authorization")!.slice("Bearer ".length);
      if (pathname === "/repos/diffplug/selfie/installation") return Response.json({ id: 1 });
      if (pathname === "/app/installations/1/access_tokens") {
        // As GitHub does for an installation that doesn't have a repository it's asked for a token to.
        const { repository_ids } = JSON.parse(init.body as string) as { repository_ids: number[] };
        if (repository_ids.length !== 1 || repository_ids[0] !== installed) return new Response(null, { status: 422 });
        minted.push(`token-${minted.length + 1}`);
        return Response.json({ token: minted.at(-1) }, { status: 201 });
      }
      if (revoked.has(token)) return Response.json({ message: "Bad credentials" }, { status: 401 });
      if (pathname === `/repos/diffplug/selfie/commits/${SHA}`) return Response.json({ sha: SHA });
      if (pathname === `/repos/diffplug/selfie/statuses/${SHA}`) return Response.json({}, { status: 201 });
      if (pathname === "/repos/diffplug/selfie" && repository !== null) return Response.json(repository);
      if (pathname === "/repos/diffplug/selfie/pulls") return Response.json([]);
      if (pathname === "/user/7") return Response.json({ id: 7, login: "someone" });
      if (pathname === "/user/8") return new Response(null, { status: 503 });
      if (pathname === "/repos/diffplug/selfie/collaborators/someone/permission") return role === null ? new Response(null, { status: 404 }) : Response.json(role);
      return new Response(null, { status: 404 });
    }),
  );
  return { minted, revoked };
}

describe("the GitHub App", () => {
  afterEach(() => void vi.unstubAllGlobals());

  test("keeps an installation token, and asks for a new one as soon as GitHub stops taking it", async () => {
    const { minted, revoked } = github();
    const app = githubApp({ appId: "1", privateKey });
    expect(await app.hasCommit(REPOSITORY, SHA)).toBe(true);
    expect(await app.hasCommit(REPOSITORY, SHA)).toBe(true);
    expect(minted).toEqual(["token-1"]);

    // As when the App is reinstalled, long before the kept token would run out.
    revoked.add("token-1");
    expect(await app.hasCommit(REPOSITORY, SHA)).toBe(true);
    revoked.add("token-2");
    await app.postStatus(REPOSITORY, SHA, { state: "success", description: "1 story matches what's approved" }, "https://review.test/");
    revoked.add("token-3");
    expect(await app.openPullRequests(REPOSITORY)).toEqual([]);
    expect(minted).toEqual(["token-1", "token-2", "token-3", "token-4"]);
  });

  test("calls a repository public only when GitHub says that very one is", async () => {
    const ask = (repository: unknown) => {
      github(repository);
      return githubApp({ appId: "1", privateKey }).isPublic(REPOSITORY);
    };
    expect(await ask({ id: 42, private: false })).toBe(true);
    expect(await ask({ id: 42, private: true })).toBe(false);
    expect(await ask({ id: 42 })).toBe(false);
    // Someone else's repository, which took the name.
    expect(await ask({ id: 43, private: false })).toBe(false);
    await expect(ask(null)).rejects.toThrow("GitHub wouldn't say whether 42 is public: 404");
  });

  test("says what an account may do only by what GitHub says of its own ID, and counts reading only in a private repository", async () => {
    const ask = (role: unknown, repository: unknown = { id: 42, private: true }, account = "7") => {
      github(repository, 42, role);
      return githubApp({ appId: "1", privateKey }).accessOf(REPOSITORY, account);
    };
    const role = (permission: unknown, id: unknown = 7) => ({ permission, user: { id } });
    const may = (view: boolean, decide: boolean) => ({ login: "someone", view, decide });
    for (const permission of ["admin", "write"]) expect(await ask(role(permission))).toEqual(may(true, true));
    expect(await ask(role("read"))).toEqual(may(true, false));
    // Everyone can read a public one, whatever it's listed here as.
    for (const repository of [{ id: 42, private: false }, { id: 42 }, { id: 43, private: true }]) expect(await ask(role("read"), repository)).toEqual(may(false, false));
    for (const permission of ["none", undefined, "owner"]) expect(await ask(role(permission))).toEqual(may(false, false));
    expect(await ask(null)).toEqual(may(false, false));
    // Someone else, who took the login.
    for (const taken of [role("admin", 9), { permission: "admin", user: null }, { permission: "admin" }]) expect(await ask(taken)).toEqual(may(false, false));
    expect(await ask(role("admin"), undefined, "404")).toBeNull();
    await expect(ask(role("admin"), undefined, "8")).rejects.toThrow("GitHub wouldn't say what an account is called: 503");
    await expect(ask(role("read"), null)).rejects.toThrow("GitHub wouldn't say whether 42 is public: 404");
    await expect(ask(role("admin"), undefined, "7/../8")).rejects.toThrow("isn't a number");
  });

  test("reads and writes nothing of another repository that has since taken the name", async () => {
    const { minted } = github({ id: 43, private: false }, 43);
    const app = githubApp({ appId: "1", privateKey });
    const status = { state: "success", description: "1 story matches what's approved" } as const;
    for (const asked of [() => app.postStatus(REPOSITORY, SHA, status, "https://review.test/"), () => app.openPullRequests(REPOSITORY), () => app.hasCommit(REPOSITORY, SHA), () => app.isPublic(REPOSITORY), () => app.accessOf(REPOSITORY, "7")])
      await expect(asked()).rejects.toThrow("GitHub wouldn't give a token for 42: 422");
    expect(minted).toEqual([]);
  });

  test("keeps each repository's token for it alone, even from another listed under the same name", async () => {
    const { minted } = github();
    const app = githubApp({ appId: "1", privateKey });
    expect(await app.hasCommit(REPOSITORY, SHA)).toBe(true);
    await expect(app.hasCommit({ ...REPOSITORY, id: "43" }, SHA)).rejects.toThrow("GitHub wouldn't give a token for 43: 422");
    expect(minted).toEqual(["token-1"]);
  });

  test("names a repository in no error, since each is logged, but by its ID", async () => {
    const hidden = { id: "42", owner: "acme", name: "hush-hush" };
    const app = githubApp({ appId: "1", privateKey });
    /** GitHub with everything up to a request working, and that one refused. */
    const refusing = (refused: RegExp) =>
      vi.stubGlobal("fetch", async (url: string) => {
        if (refused.test(url)) return new Response(null, { status: 503 });
        return Response.json(url.endsWith("/installation") ? { id: 1 } : { token: "t" });
      });
    const said: string[] = [];
    for (const refused of [/\/installation$/, /\/access_tokens$/, /\/repos\/acme\/hush-hush(?!\/installation)/]) {
      for (const asked of [() => app.postStatus(hidden, SHA, { state: "success", description: "" }, ""), () => app.openPullRequests(hidden), () => app.hasCommit(hidden, SHA), () => app.isPublic(hidden), () => app.accessOf(hidden, "7")]) {
        refusing(refused);
        said.push(await asked().then(() => "nothing", (error: Error) => `${error.message} ${error.cause ?? ""}`));
      }
    }
    expect(said).not.toContain("nothing");
    expect(said.join("\n")).not.toMatch(/acme|hush/);
  });

  test("fails when GitHub refuses a token it just gave, asking for one only once more", async () => {
    const { minted, revoked } = github();
    const app = githubApp({ appId: "1", privateKey });
    revoked.add("token-1").add("token-2");
    await expect(app.hasCommit(REPOSITORY, SHA)).rejects.toThrow(`GitHub couldn't say whether it has ${SHA}: 401`);
    expect(minted).toEqual(["token-1", "token-2"]);
  });

  test("never says a repository's name in an error, though the runtime's own does, since each is logged", async () => {
    const app = () => githubApp({ appId: "1", privateKey });
    const said = async (work: Promise<unknown>) => {
      const error = await work.then(() => null, (thrown: unknown) => thrown as Error);
      expect(error).toBeInstanceOf(Error);
      return `${error!.stack} ${String(error!.cause)}`;
    };
    for (const answer of [() => Promise.reject(new TypeError("Too many redirects. https://api.github.com/repos/diffplug/selfie")), async () => new Response("diffplug/selfie moved")]) {
      vi.stubGlobal("fetch", vi.fn(answer));
      for (const work of [() => app().isPublic(REPOSITORY), () => app().accessOf(REPOSITORY, "7"), () => app().hasCommit(REPOSITORY, SHA), () => app().openPullRequests(REPOSITORY), () => app().postStatus(REPOSITORY, SHA, { state: "success", description: "" }, "")]) {
        expect(await said(work())).not.toMatch(/diffplug\/|Too many redirects/);
      }
    }
  });
});
