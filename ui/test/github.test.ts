import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { githubApp } from "../src/worker/github.ts";

const REPOSITORY = { id: "42", owner: "diffplug", name: "selfie" };
const SHA = "a".repeat(40);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });

/** GitHub as the App sees it: each installation token it mints, and which of them it still takes. */
function github(repository: unknown = { id: 42, private: false }) {
  const minted: string[] = [];
  const revoked = new Set<string>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const { pathname } = new URL(url);
      const token = new Headers(init.headers).get("authorization")!.slice("Bearer ".length);
      if (pathname === "/repos/diffplug/selfie/installation") return Response.json({ id: 1 });
      if (pathname === "/app/installations/1/access_tokens") {
        minted.push(`token-${minted.length + 1}`);
        return Response.json({ token: minted.at(-1) }, { status: 201 });
      }
      if (revoked.has(token)) return Response.json({ message: "Bad credentials" }, { status: 401 });
      if (pathname === `/repos/diffplug/selfie/commits/${SHA}`) return Response.json({ sha: SHA });
      if (pathname === `/repos/diffplug/selfie/statuses/${SHA}`) return Response.json({}, { status: 201 });
      if (pathname === "/repos/diffplug/selfie" && repository !== null) return Response.json(repository);
      if (pathname === "/repos/diffplug/selfie/pulls") return Response.json([]);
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

  test("fails when GitHub refuses a token it just gave, asking for one only once more", async () => {
    const { minted, revoked } = github();
    const app = githubApp({ appId: "1", privateKey });
    revoked.add("token-1").add("token-2");
    await expect(app.hasCommit(REPOSITORY, SHA)).rejects.toThrow(`GitHub couldn't say whether it has ${SHA}: 401`);
    expect(minted).toEqual(["token-1", "token-2"]);
  });
});
