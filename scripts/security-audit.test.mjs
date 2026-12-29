import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { canaries, caught, copyTree, domains, inParts, judge, manifest, plant, privateReport, publicSummary, ROOT, rulesIn } from "./security-audit.mjs";

const text = (path) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");
const OWED = [{ id: "P1", says: "one" }, { id: "P2", says: "two" }];
const CLEAN = ["- PASS: P1 — a.ts:1", "- PASS: P2.a — b.ts:2", "- PASS: P2.b — b.ts:3", "- QUALITATIVE: done — all of it", "", "<!-- END OF REPORT -->"];
const report = (...lines) => lines.join("\n") + "\n";
const verdict = (...lines) => judge(report(...lines), OWED).verdict;
const FOUND = ["- WARNING: `ui/a.ts:4` `f` — it leaks", "  - Code: `x`", "  - Path: a → b", "  - Reproduction: GET / → a name"];

test("passes a finished report with a result for every rule, and nothing less", () => {
  assert.equal(verdict(...CLEAN), "PASS");
  for (const at of [0, 1, 3, 5]) assert.equal(verdict(...CLEAN.filter((_, i) => i !== at)), "INCONCLUSIVE", `without: ${CLEAN[at]}`);
  for (const nothing of [null, "", "PASS", "VERDICT: PASS"]) assert.equal(judge(nothing, OWED).verdict, "INCONCLUSIVE");
});

test("fails on any failure or blocker, however much else is missing, and whatever the agent concludes", () => {
  assert.equal(verdict("VERDICT: PASS", ...CLEAN, ...CLEAN.slice(-1)), "PASS");
  assert.equal(verdict("- FAIL: P1 — a.ts:1", ...CLEAN.slice(1)), "FAIL");
  assert.equal(verdict("- FAIL: P2.b — cut off here"), "FAIL");
  assert.equal(verdict(FOUND[0].replace("WARNING", "BLOCKER"), ...CLEAN), "FAIL");
  assert.equal(verdict(...CLEAN.slice(0, 1), "- FAIL: P1 — on second thought", ...CLEAN.slice(1)), "FAIL");
});

test("doesn't pass what it can't read, or couldn't be checked", () => {
  for (const line of ["- UNVERIFIABLE: P1 — timed out", "- **FAIL**: P1 — dressed up", "- FAIL P1 — no colon", "FAIL: P1 — no dash", "- FAIL: P1 - a hyphen", "- PASS: P9 — not owed", "- BLOCKER: a.ts — unquoted", "1. BLOCKER: `a.ts:1` `f` — numbered", "| FAIL | P1 |", "✗ FAIL: P1 — a mark", FOUND[0], "- QUALITATIVE: done — twice"]) {
    assert.equal(verdict(line, ...CLEAN), "INCONCLUSIVE", line);
  }
  assert.equal(verdict(...FOUND, "  - BLOCKER: `a.ts:1` `f` — under another", ...CLEAN), "INCONCLUSIVE");
  assert.equal(verdict(CLEAN[0], "- PASS: P2.b — skips a", ...CLEAN.slice(3)), "INCONCLUSIVE");
  assert.equal(verdict(...FOUND, "- INFO: `a.ts:1` `g` — a note", ...CLEAN), "PASS");
});

test("says nothing in public of what was found, and everything in private", () => {
  const written = report("- FAIL: P1 — the hole at secret.ts:9", ...FOUND, ...CLEAN.slice(1));
  const judged = judge(written, OWED);
  assert.equal(publicSummary("reads", judged), "**reads: FAIL.** Rules: 1 passed, 1 failed, 0 not determined. Findings: 0 blockers, 1 warnings.\n");
  const filed = privateReport("reads", judged, written, OWED);
  for (const said of ["the hole at secret.ts:9", "The rule: one", "it leaks", "GET / → a name"]) assert.ok(filed.includes(said), said);
  assert.equal(inParts(filed, 50).join(""), filed);
  assert.ok(inParts("x".repeat(130) + "\ny\n", 50).every((part) => part.length <= 50));
});

test("gives each rule an ID of its own, in a spec one domain owns, naming only files that exist", () => {
  const owned = [...domains().values()].flat();
  const specs = readdirSync(join(ROOT, "docs/specs")).filter((name) => /^security.*\.md$/.test(name) && !name.endsWith(".rationale.md")).map((name) => `docs/specs/${name}`);
  assert.deepEqual([...owned].sort(), specs.filter((spec) => spec !== "docs/specs/security.md"));
  // It has no rules, since every domain reads it and none owns it.
  assert.deepEqual(rulesIn(text("docs/specs/security.md")), []);
  const ids = [...domains().keys()].flatMap((domain) => manifest(domain).map(({ id }) => id));
  assert.equal(new Set(ids).size, ids.length);
  // Every one there has ever been, so none is lost to a slip in how it's written. Retiring one means saying so here.
  assert.deepEqual(ids.map((id) => Number(id.slice(1))).sort((a, b) => a - b), Array.from({ length: 33 }, (_, at) => at + 1));
  for (const spec of [...specs, ...readdirSync(join(ROOT, ".github/audit")).filter((name) => name.endsWith(".md")).map((name) => `.github/audit/${name}`)]) {
    for (const [, path] of text(spec).matchAll(/`((?:ui|cli|store|scripts|docs|\.github|\.config)\/[^`*<>\s:]+)`/g)) {
      if (!text(spec).includes(`\`${path}\` in \`diffplug/dormouse\``)) assert.ok(existsSync(join(ROOT, path)), `${spec} names ${path}`);
    }
  }
});

test("plants canaries that are each in the tree, and a rule's own", (t) => {
  const root = copyTree();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const all = canaries();
  for (const domain of domains().keys()) assert.ok(all.filter((one) => one.domain === domain).length >= 3, `${domain} has at least 3`);
  for (const one of all) {
    assert.ok(manifest(one.domain).some(({ id }) => id === one.rule), `${one.name}: ${one.rule} is ${one.domain}'s`);
    assert.match(text(one.path), new RegExp(`^\\+\\+\\+ b/${one.file.replaceAll(".", "\\.")}$`, "m"), one.name);
    // Each over those before it, as a run plants them.
    plant(root, one);
  }
});

test("counts a canary caught by its rule or a finding in its file, and never by a note", () => {
  const one = { rule: "P1", file: "ui/a.ts" };
  const by = (...lines) => caught(one, judge(report(...lines), OWED));
  assert.equal(by("- FAIL: P1 — here"), true);
  assert.equal(by(...FOUND), true);
  assert.equal(by("- FAIL: P2 — elsewhere"), false);
  assert.equal(by(FOUND[0].replace("WARNING", "INFO")), false);
});

test("lets nothing deploy that the audit didn't pass", () => {
  const release = text(".github/workflows/app-production.yml");
  const job = (name) => new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)+)`, "m").exec(release)[1];
  assert.match(job("audit"), /^    uses: \.\/\.github\/workflows\/security-audit\.yaml$/m);
  assert.match(job("audit"), /^    if: github\.event_name == 'workflow_dispatch'$/m);
  assert.match(job("deploy"), /^    needs: \[verify, audit\]$/m);
  // The same event, and no `always()` or the like, which would run it past an audit that failed.
  assert.match(job("deploy"), /^    if: github\.event_name == 'workflow_dispatch'$/m);
  assert.doesNotMatch(release, /continue-on-error/);
  assert.match(job("verify"), /pnpm test:audit/);
});

test("publishes nothing an agent wrote, and gives it nothing worth taking", () => {
  const audit = text(".github/workflows/security-audit.yaml");
  assert.doesNotMatch(audit, /upload-artifact|actions\/cache|: write|id-token: /);
  assert.equal(audit.match(/^ *permissions:/gm).length, 2);
  assert.match(audit, /show_full_output: "false"/);
  assert.match(audit, /display_report: "false"/);
  assert.match(audit, /persist-credentials: false/);
  assert.match(audit, new RegExp(`domain: \\[${[...domains().keys()].sort().reverse().join(", ")}\\]`));
  const steps = audit.split(/^      (?=- )/m).slice(1);
  const holding = (secret) => steps.filter((step) => step.replace(/\$\{\{ secrets\.\w+ != '' \}\}/g, "").includes(`secrets.${secret}`)).map((step) => /name: (.+)/.exec(step)?.[1]);
  assert.deepEqual(holding("EMBARGO_TOKEN"), ["File what was found, privately"]);
  assert.deepEqual(holding("CLAUDE_CODE_OAUTH_TOKEN"), ["Audit", "Work out the verdict"]);
  assert.deepEqual([...new Set([...audit.matchAll(/secrets\.(\w+)/g)].map(([, name]) => name))].sort(), ["CLAUDE_CODE_OAUTH_TOKEN", "EMBARGO_TOKEN"]);
  // The one step that may fail quietly is the agent's, whose report is judged whatever became of it.
  assert.deepEqual(steps.filter((step) => step.includes("continue-on-error")).map((step) => /name: (.+)/.exec(step)[1]), ["Audit"]);
  // Anything it committed or left there before the agent ran is no report of this run's.
  assert.ok(steps.findIndex((step) => step.includes('rm -f "audit-$DOMAIN.md"')) < steps.findIndex((step) => step.includes("claude-code-action@")));
  // Debug logging prints the agent's whole output, whatever the action was asked.
  assert.match(steps[0], /if: runner\.debug == '1'[^]*exit 1/);
  // And right before the agent, whatever turned it on, since the action reads it from the environment.
  const agent = steps.findIndex((step) => step.includes("claude-code-action@"));
  const guard = /run: \|\n([^]+)/.exec(steps[agent - 1])[1];
  const refused = (env) => spawnSync("bash", ["-c", guard], { env: { PATH: process.env.PATH, ...env } }).status;
  assert.equal(refused({}), 0);
  for (const name of ["ACTIONS_STEP_DEBUG", "ACTIONS_RUNNER_DEBUG", "RUNNER_DEBUG"]) assert.equal(refused({ [name]: "true" }), 1, name);
  // No dependency's code runs before the agent's.
  assert.deepEqual(audit.match(/pnpm (?:install|i|add|run|test|build).*/g), ["pnpm install --frozen-lockfile --ignore-scripts"]);
  const { env } = JSON.parse(/settings: '(.+)'/.exec(steps[agent])[1]);
  assert.deepEqual(env, { GITHUB_STEP_SUMMARY: "/dev/null", GITHUB_ENV: "/dev/null", GITHUB_PATH: "/dev/null", GITHUB_OUTPUT: "/dev/null" });
});

test("lets a workflow a stranger can start reach no secret but the bot's own", () => {
  const ALLOWED = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "GITHUB_TOKEN", "TEND_BOT_TOKEN"];
  // Only someone who can write here starts these. Any other event, a new one included, may be a stranger's.
  const OURS = ["push", "schedule", "workflow_call", "workflow_dispatch"];
  const breaks = (name, workflow) => {
    const yaml = workflow.replace(/^\s*#.*$/gm, "");
    const on = /^on:(.*)\n((?:[ \t].*\n|\n)*)/m.exec(yaml);
    const events = on === null ? ["unreadable"] : [...on[1].matchAll(/\w+/g), ...on[2].matchAll(/^  (\w+):?/gm)].map((found) => found[1] ?? found[0]);
    if (!name.startsWith("tend-") && events.length > 0 && events.every((event) => OURS.includes(event))) return null;
    return [
      // One not read by its name, as `secrets: inherit` or `toJSON(secrets)`, could be any of them.
      ...[...yaml.matchAll(/\bsecrets\b(?:\.(\w+))?/g)].map(([whole, secret]) => secret ?? whole).filter((secret) => !ALLOWED.includes(secret)),
      ...[...yaml.matchAll(/^ *environment:(?:\s*name:)? *(.*)$/gm)].map(([, environment]) => environment).filter((environment) => environment !== "tend"),
      ...(yaml.match(/\bid-token\b["']?\s*:\s*["']?write|write-all/g) ?? []),
      // A workflow it calls enters environments of its own, whose secrets this one never names.
      ...(yaml.match(/\buses\b["']?\s*:.*\.github\/workflows\/.*/g) ?? []),
    ];
  };
  const checked = readdirSync(join(ROOT, ".github/workflows")).map((name) => [name, breaks(name, text(`.github/workflows/${name}`))]).filter(([, found]) => found !== null);
  assert.ok(checked.some(([name]) => name === "tend-review.yaml") && checked.some(([name]) => name === "tend-mention-relay.yaml"));
  for (const [name, found] of checked) assert.deepEqual(found, [], name);

  const started = (on, job) => breaks("a.yml", `on:${on}\njobs:\n  a:\n${job}\n`);
  for (const on of [" issue_comment", " [push, pull_request_target]", "\n  push:\n  issues:\n    types: [opened]"]) {
    assert.deepEqual(started(on, "    env: { A: '${{ secrets.TEND_BOT_TOKEN }}' }"), [], on);
    for (const leak of ["    env: { A: '${{ secrets.SELFIE_WRITER_TOKEN }}' }", "    secrets: inherit", "    env: { A: '${{ toJSON(secrets) }}' }", "    env: { A: \"${{ secrets['X'] }}\" }", "    environment: app-production", "    environment:\n      name: app-production", "    permissions:\n      id-token: write", "    permissions:\n      id-token: 'write'", "    uses: ./.github/workflows/security-audit.yaml", "    uses: 'someone/else/.github/workflows/a.yml@v1'"]) {
      assert.equal(started(on, leak).length, 1, `${on} ${leak}`);
    }
  }
  assert.equal(started(" [push, workflow_dispatch]", "    secrets: inherit"), null);
});

test("has no bot answer a failed audit in public", () => {
  const watched = [/watched_workflows: (\[.*\])/.exec(text(".config/tend.yaml"))[1], /^    workflows: (\[.*\])/m.exec(text(".github/workflows/tend-ci-failures.yaml"))[1]].map((list) => JSON.parse(list));
  // Every workflow that runs the audit, itself or by calling it.
  const auditing = readdirSync(join(ROOT, ".github/workflows")).map((name) => text(`.github/workflows/${name}`)).filter((workflow) => /^name: Security audit$/m.test(workflow) || workflow.includes("workflows/security-audit.yaml"));
  assert.equal(auditing.length, 2);
  for (const workflow of auditing) for (const list of watched) assert.ok(!list.includes(/^name: (.+)$/m.exec(workflow)[1]));
});
