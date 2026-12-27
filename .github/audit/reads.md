# Domain: reads

**Scope: these specs, and no others:**

- `docs/specs/security-reads.md`

You audit every way the service answers a request. Read all of `ui/src/worker/` and `ui/src/server/`, `ui/src/backup/copy.ts`, which a project's object runs, `ui/wrangler.toml`, `store/src/adapters/`, and what they call in `store/src/core/`. `ui/src/server/local.ts` serves a person's own machine, and matters only where the Worker shares its code.

## Qualitative pass

Be the attacker `docs/specs/security.md` describes, and try to learn something about a private project. Ask:

- **Is there a route that skips the gate?** List every route the Worker mounts, in the order Hono matches them, for every method, and name what gates each. Try a path that's escaped, doubled, empty, or in other capitals, that the gate and the handler could read differently.
- **What does a refusal give away?** Compare a hidden project's answer with a missing one's, for each kind of request, and for each thing that can fail on the way: GitHub, the adapter, the registry in Postgres, D1, a Durable Object, R2, a missing binding.
- **Can one project reach another?** Start with a token, a pass, a batch ID, and an image hash of project A, and follow each through every lookup for project B, down to the SQL and the R2 key.
- **What outlives access?** For each cookie, pass, cache, and header, say how long it's good after access ends, and whether anything extends it.
- **What does a project's own branch code get?** It runs in the browser of whoever reviews it, at an origin that must be its build's alone, on a site it shares with every other's.
- **What can another site's page do** with a signed-in viewer's browser: frame, embed, fetch, time, or navigate?
