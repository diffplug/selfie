import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Nothing in these tests may reach for a Cloudflare account.
process.env.WRANGLER_SEND_METRICS = "false";

/** A top-level setting of the deployed Worker's `wrangler.toml`, so the tests run in the runtime it does. */
const wrangler = readFileSync(new URL("wrangler.toml", import.meta.url), "utf8");
function deployed(key: string): string {
  const value = new RegExp(`^${key} = (.+)$`, "m").exec(wrangler)?.[1];
  if (value === undefined) throw new Error(`wrangler.toml has no top-level ${key}`);
  return value;
}

export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: { name: "node", include: ["test/**/*.test.ts"], exclude: ["test/workerd/**"] },
      },
      {
        extends: true,
        plugins: [
          cloudflareTest({
            // Local D1 and R2 only. Wrangler's config isn't given, so no account or login is involved.
            remoteBindings: false,
            // Only for its Durable Object. The tests make the app themselves.
            main: "./src/worker/project-object.ts",
            miniflare: {
              compatibilityDate: JSON.parse(deployed("compatibility_date")) as string,
              compatibilityFlags: JSON.parse(deployed("compatibility_flags")) as string[],
              r2Buckets: ["BLOBS"],
              d1Databases: ["DB"],
              durableObjects: { PROJECTS: { className: "ProjectObject", useSQLite: true } },
              // Otherwise Miniflare downloads request metadata when it starts.
              cf: false,
            },
          }),
        ],
        test: { name: "workerd", include: ["test/workerd/**/*.test.ts"] },
      },
    ],
  },
});
