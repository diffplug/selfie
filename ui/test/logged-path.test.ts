import { expect, it } from "vitest";
import { loggedPath } from "../src/server/http.ts";

const HASH = "a".repeat(64);
const BATCH = "0b8f1c1e-1111-4222-8333-444455556666";

it.each([
  [`/acme/secret/api/batches/${BATCH}/decisions`, `/<owner>/<name>/api/batches/${BATCH}/decisions`],
  ["/42/stories/stories/a-story", "/<owner>/<name>/stories/…"],
  ["/acme", "/<owner>"],
  ["/new", "/new"],
  ["/new/secret", "/<owner>/<name>"],
  ["/account", "/account"],
  ["/account/secret", "/<owner>/<name>"],
  ["/acme/secret/delete", "/<owner>/<name>/delete"],
  ["/assets-co/secret", "/<owner>/<name>"],
  ["/API/repositories/acme/secret", "/<owner>/<name>/…/…"],
  ["/api/repositories/acme/stories", "/api/repositories/<owner>/<name>"],
  ["/api/api/repositories/acme/secret", "/api/api/repositories/…/…"],
  ["/x/api/repositories/acme/secret", "/<owner>/<name>/repositories/…/…"],
  ["/api%252Frepositories//acme%2Fsecret", "/api/repositories/<owner>/<name>"],
  [`/api/projects/42/images/${HASH}`, `/api/projects/42/images/${HASH}`],
  [`/42/built-storybooks/${HASH}/secret.js`, `/42/built-storybooks/${HASH}/…`],
  [`/42/1766000000-${HASH}/built-storybooks/${HASH}/`, `/42/<pass>/built-storybooks/${HASH}`],
  [`/42/x1766000000%252D${HASH}/built-storybooks`, "/<owner>/<name>/built-storybooks"],
  ["/api/a%0AError 7K3MQ9XP: made up", "/api/…"],
  ["/", "/"],
])("logs %s as %s", (path, logged) => expect(loggedPath(path)).toBe(logged));
