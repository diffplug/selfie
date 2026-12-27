# Domain: custody

**Scope: these specs, and no others:**

- `docs/specs/security-custody.md`
- `docs/specs/security-audit.md`

You audit where private data and the secrets that reach it go, other than to someone who asked. Read `ui/src/worker/`, `ui/src/backup/`, `ui/src/server/http.ts`, `ui/scripts/`, `ui/wrangler*.toml`, `cli/src/sync.ts`, everything in `.github/` and `.config/`, `scripts/`, and `OPERATIONS.md`. `gh api` reads this public repository's settings with the token you have.

`OPERATIONS.md` describes settings in Cloudflare, Neon, and npm that you can't see. Those are `INFO` if something about them worries you, and never `UNVERIFIABLE`.

## Qualitative pass

Follow private data out of the service. Ask:

- **What's written down?** Take every `console` call, thrown error, and Tail event, and say what of a private project it can hold, and whether any of it opens something.
- **What does CI hold?** For each workflow: who can start it, on whose code, with which secrets and environment, and what it leaves in logs, caches, artifacts, and summaries. `tend`'s agents read what strangers write.
- **What could a dependency take?** Name each step where third-party code runs with a secret in its environment, or before one in the same job.
- **What tells the world a private repository is here?** Look through tracked files, workflow output, commit statuses, usage reports, and release tags.
- **Do the operator's own tools spread it?** `ui/scripts/project-usage.py` and `install-usage-agent.py` write files on a person's machine.
- **Could this audit be weakened or turned?** Read `.github/workflows/security-audit.yaml` and `scripts/security-audit.mjs` as someone who wants a leak to pass, or a finding to be published.
