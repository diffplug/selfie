import { generateKeyPairSync } from "node:crypto";
import { sign } from "hono/jwt";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { actionsTokens } from "../src/worker/actions-tokens.ts";

const AUDIENCE = "https://app.selfie.dev";
const START = 1_800_000_000;
const pair = (kid: string) => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = (key: typeof privateKey) => ({ ...key.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" });
  return { secret: jwk(privateKey), published: jwk(publicKey) };
};
const [first, second, stranger] = [pair("first"), pair("second"), pair("first")];
const CLAIMS = { iss: "https://token.actions.githubusercontent.com", aud: AUDIENCE, iat: START, nbf: START - 300, exp: START + 300, repository_id: "42", repository: "diffplug/selfie", event_name: "push" };
const OURS = { id: "42", named: { owner: "diffplug", name: "selfie" } };
const tokenWith = (claims: Record<string, unknown> = {}, { secret } = first) => sign(JSON.parse(JSON.stringify({ ...CLAIMS, ...claims })) as typeof CLAIMS, secret as unknown as string);

let published: unknown[] | null;
let asked: string[];
let clock: number;
beforeEach(() => {
  published = [first.published];
  asked = [];
  clock = START * 1000;
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return published === null ? new Response(null, { status: 503 }) : Response.json({ keys: published });
  });
});
afterEach(() => void vi.unstubAllGlobals());
const checking = () => actionsTokens(AUDIENCE, () => clock);

it("says which repository's job a token is, reading GitHub's keys once an hour", async () => {
  const tokens = checking();
  for (const event_name of ["push", "workflow_dispatch", "schedule", "merge_group"]) expect(await tokens.repositoryOf(await tokenWith({ event_name }))).toEqual(OURS);
  expect(asked).toEqual(["https://token.actions.githubusercontent.com/.well-known/jwks"]);
  clock += 60 * 60_000;
  expect(await tokens.repositoryOf(await tokenWith({ exp: START + 4000 }))).toEqual(OURS);
  expect(asked).toHaveLength(2);
});

it.each([
  ["made for another service", { aud: "https://github.com/diffplug" }],
  ["made for this one and another", { aud: [AUDIENCE, "https://elsewhere.test"] }],
  ["for no one", { aud: undefined }],
  ["from another issuer", { iss: "https://token.actions.githubusercontent.com.evil.test" }],
  ["that has run out", { exp: START }],
  ["that never runs out", { exp: undefined }],
  ["not good yet", { nbf: START + 1 }],
  ["that doesn't say from when it's good", { nbf: undefined }],
  ["naming no repository", { repository_id: undefined }],
  ["naming a repository by anything but its ID", { repository_id: "diffplug/selfie" }],
  ["of a pull request, whose code may be a fork's", { event_name: "pull_request" }],
  ["of a pull request, run with the repository's own access", { event_name: "pull_request_target" }],
  ["of a workflow that another set off", { event_name: "workflow_run" }],
  ["that doesn't say what started it", { event_name: undefined }],
])("refuses a token %s", async (_what, claims) => {
  expect(await checking().repositoryOf(await tokenWith(claims))).toBeNull();
});

it("takes a name only if it's one GitHub could have given, and the token without it", async () => {
  for (const repository of [undefined, 42, "selfie", "a/b/c", "a/..", "../a", "a/b?c", "a/b%2f", "a b/c"]) expect(await checking().repositoryOf(await tokenWith({ repository })), String(repository)).toEqual({ id: "42", named: null });
  expect(await checking().repositoryOf(await tokenWith({ repository: "Some-one/.a_b.c" }))).toEqual({ id: "42", named: { owner: "Some-one", name: ".a_b.c" } });
});

it("refuses a token GitHub didn't sign, however it's put together", async () => {
  const tokens = checking();
  const good = await tokenWith();
  const [header, payload, signature] = good.split(".") as [string, string, string];
  const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const forged = [
    await tokenWith({}, stranger),
    `${header}.${encoded({ ...CLAIMS, repository_id: "43" })}.${signature}`,
    `${encoded({ alg: "none", typ: "JWT", kid: "first" })}.${payload}.`,
    // Signed with the published key as if it were a shared secret.
    await sign(CLAIMS, first.published.n!, "HS256").then((token) => `${encoded({ alg: "HS256", typ: "JWT", kid: "first" })}.${token.split(".").slice(1).join(".")}`),
    `${header}.${payload}`,
    `${good}.`,
    "a-writers-token",
    "..",
    "",
  ];
  for (const token of forged) expect(await tokens.repositoryOf(token), token).toBeNull();
  expect(await tokens.repositoryOf(good)).toEqual(OURS);
});

it("finds a key GitHub has added, but asks for one nobody published at most once a minute", async () => {
  const tokens = checking();
  expect(await tokens.repositoryOf(await tokenWith())).toEqual(OURS);
  const later = await tokenWith({}, second);
  for (let times = 0; times < 3; times++) expect(await tokens.repositoryOf(later)).toBeNull();
  expect(asked).toHaveLength(1);
  published = [first.published, second.published];
  clock += 60_000;
  expect(await tokens.repositoryOf(later)).toEqual(OURS);
  // And one it has dropped is good for no more than the hour.
  published = [second.published];
  clock += 60 * 60_000;
  expect(await tokens.repositoryOf(await tokenWith({ exp: START + 9000 }))).toBeNull();
});

it("fails, and refuses nobody, when GitHub's keys can't be read, and asks about nothing that isn't such a token", async () => {
  published = null;
  const tokens = checking();
  expect(await tokens.repositoryOf("a-writers-token")).toBeNull();
  expect(asked).toEqual([]);
  const token = await tokenWith();
  await expect(tokens.repositoryOf(token)).rejects.toThrow("503");
  published = [first.published];
  expect(await tokens.repositoryOf(token)).toEqual(OURS);
});
