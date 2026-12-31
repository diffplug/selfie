# Security audit: rationale

> Informative companion to [security-audit.md](security-audit.md), keyed by its headings. Nothing here is normative.

## Cut down from Dormouse's

Dormouse's audit has five domains, an orchestrator, a public status issue, a findings ledger with timed disclosure, encrypted transcripts, a second vendor's model, and a published recall score. It guards a terminal on other people's machines. This guards one promise in one Worker, so it keeps what made that audit trustworthy, and leaves what made it public.

**No orchestrator.** Most of Dormouse's orchestration contract exists because one agent waits on others inside one session, and has ended its turn early and lost their work. Here each domain is its own job, and the workflow is what waits.

**No skip, and weekly rather than nightly.** What's deployed changes only on a release, which is audited every time. The weekly run is for what changes without one: GitHub's settings, and the model.

**No transcript.** It would have to be encrypted to be an artifact here. The private issue holds every line that matters to a verdict.

## Verdicts

An agent asked whether everything passed tends to say so. Dormouse has had a report open with `VERDICT: PASS` above its own undetermined line, so the verdict comes from the lines, and a rule nobody answered is as bad as one nobody could.

## Running it by hand

**Reading an outside change first.** Both run that tree's own code, and an agent that reads it and may run any command, as whoever started them, with every login and file they have.
