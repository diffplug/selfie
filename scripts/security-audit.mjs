// The security audit's own half: what each domain owes, what its report comes to, and what of it may be public.
// See docs/specs/security-audit.md.
//
//   node scripts/security-audit.mjs manifest <domain>        the rules it owes
//   node scripts/security-audit.mjs check <domain>           what its report comes to, and what's missing
//   node scripts/security-audit.mjs run <domain>             audits this working tree with the Claude Code CLI
//   node scripts/security-audit.mjs canary <domain> [name]   plants leaks in a copy, and counts those it reports
//   node scripts/security-audit.mjs compose <domain>         in CI: the verdict, the public summary, and the private report
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const END = "<!-- END OF REPORT -->";
/** Under GitHub's 65,536 characters for one issue or comment. */
const PART = 60_000;

const read = (path, root = ROOT) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");

/** Each domain, and the specs under its **Scope**. */
export function domains(root = ROOT) {
  const files = readdirSync(join(root, ".github/audit")).filter((name) => name.endsWith(".md") && name !== "_preamble.md");
  return new Map(
    files.map((name) => {
      const [, scope = ""] = /^\*\*Scope[^\n]*\n\n((?:- [^\n]*\n)+)/m.exec(read(`.github/audit/${name}`, root)) ?? [];
      return [name.slice(0, -3), [...scope.matchAll(/^- `([^`]+)`$/gm)].map(([, spec]) => spec)];
    }),
  );
}

/** Every rule in a spec's text: its ID and what it says. Everything under `## Future` is unbuilt, so owes nothing. */
export function rulesIn(text) {
  const [built] = text.split(/^## Future$/m);
  return [...built.matchAll(/^- \*\*FAIL IF\*\*(.*)$/gm)].map(([, rest]) => {
    const [, id, says] = /^ `(P\d+)` (.+)$/.exec(rest) ?? [];
    if (id === undefined) throw new Error(`A rule with no ID: ${rest.trim().slice(0, 80)}`);
    return { id, says };
  });
}

export function manifest(domain, root = ROOT) {
  const specs = domains(root).get(domain);
  if (specs === undefined) throw new Error(`No domain ${domain}. There's ${[...domains(root).keys()].join(", ")}.`);
  const rules = specs.flatMap((spec) => rulesIn(read(spec, root)).map((rule) => ({ ...rule, spec })));
  // With nothing owed, an empty report would pass.
  if (rules.length === 0) throw new Error(`${domain} owes no rules, which can't be right.`);
  return rules;
}

const RESULT = /^- (PASS|FAIL|UNVERIFIABLE): (P\d+)(?:\.([a-z]))? — (\S.*)$/;
const FINDING = /^- (BLOCKER|WARNING|INFO): `([^`]+)` `([^`]+)` — (\S.*)$/;
/** Anything that reads as if it were one of the lines above, however it's dressed, so a slip is never just prose. */
const KEYWORD = /^[^\p{L}]*(PASS|FAIL|UNVERIFIABLE|BLOCKER|WARNING|QUALITATIVE)\b/u;

/** What a report comes to, from its lines alone. Whatever it doesn't settle keeps it from passing. */
export function judge(report, owed) {
  const lines = (report ?? "").replace(/\r\n/g, "\n").trimEnd().split("\n");
  const problems = [];
  const results = [];
  const findings = [];
  let qualitative = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const result = RESULT.exec(line);
    const finding = FINDING.exec(line);
    if (result !== null) {
      const [, status, id, clause] = result;
      results.push({ status, id, clause, line });
      if (!owed.some((rule) => rule.id === id)) problems.push(`a result for ${id}, which isn't owed`);
    } else if (finding !== null) {
      const evidence = [];
      // Never past a line that reads as a result or a finding of its own, which the next turn calls malformed.
      while (/^\s+\S/.test(lines[i + 1] ?? "") && !KEYWORD.test(lines[i + 1])) evidence.push(lines[++i]);
      const [, severity, where] = finding;
      findings.push({ severity, where, text: [line, ...evidence].join("\n") });
      const missing = severity === "INFO" ? [] : ["Code", "Path", "Reproduction"].filter((label) => !evidence.some((given) => new RegExp(`^\\s+- ${label}: \\S`).test(given)));
      if (missing.length > 0) problems.push(`a ${severity} at ${where} with no ${missing.join(", ")}`);
    } else if (/^- QUALITATIVE: done — \S/.test(line)) {
      qualitative++;
    } else if (KEYWORD.test(line)) {
      problems.push(`a malformed line: ${line.slice(0, 120)}`);
    }
  }
  const undetermined = [];
  for (const { id } of owed) {
    const given = results.filter((result) => result.id === id);
    const letters = [...new Set(given.map(({ clause }) => clause))].sort();
    const whole = letters.length === 1 && letters[0] === undefined;
    const lettered = letters.every((letter, at) => letter === String.fromCharCode(97 + at));
    if (given.length === 0) problems.push(`no result line for ${id}`);
    else if (!whole && !lettered) problems.push(`${id} skips a clause, or mixes clauses with a whole`);
    else if (given.every(({ status }) => status !== "UNVERIFIABLE")) continue;
    else problems.push(`${id} couldn't be checked`);
    undetermined.push(id);
  }
  if (qualitative !== 1) problems.push(`${qualitative} QUALITATIVE lines, and not one`);
  if (lines.at(-1) !== END) problems.push("no end of report, so it was never finished");
  const failed = [...new Set(results.filter(({ status }) => status === "FAIL").map(({ id }) => id))];
  const count = (severity) => findings.filter((finding) => finding.severity === severity).length;
  const verdict = failed.length > 0 || count("BLOCKER") > 0 ? "FAIL" : problems.length > 0 ? "INCONCLUSIVE" : "PASS";
  return { verdict, problems, results, findings, failed, undetermined, passed: owed.filter(({ id }) => !failed.includes(id) && !undetermined.includes(id)).length, blockers: count("BLOCKER"), warnings: count("WARNING") };
}

/** All that may be public: fixed words, a domain's name, a verdict, and counts. */
export const publicSummary = (domain, judged) =>
  `**${domain}: ${judged.verdict}.** Rules: ${judged.passed} passed, ${judged.failed.length} failed, ${judged.undetermined.length} not determined. Findings: ${judged.blockers} blockers, ${judged.warnings} warnings.\n`;

/** Everything that didn't pass, then the whole report, so whoever reads it needs nothing else. */
export function privateReport(domain, judged, report, owed) {
  const said = new Map(owed.map(({ id, says }) => [id, says]));
  const bad = judged.results.filter(({ status }) => status !== "PASS").map(({ id, line }) => `${line}\n  - The rule: ${said.get(id) ?? "not one it owes"}`);
  const section = (title, items) => (items.length === 0 ? "" : `## ${title}\n\n${items.join("\n")}\n\n`);
  return (
    `${publicSummary(domain, judged)}\n` +
    section("Didn't pass", bad) +
    section("Findings", judged.findings.map(({ text }) => text)) +
    section("Why it isn't settled", judged.problems.map((problem) => `- ${problem}`)) +
    `## The whole report\n\n${report ?? "There was none."}\n`
  );
}

/** Split between lines, or inside one that's longer than a part by itself, and never cut short. */
export function inParts(text, most = PART) {
  const parts = [""];
  for (const line of text.split(/(?<=\n)/)) {
    for (let at = 0; at < line.length; at += most) {
      const piece = line.slice(at, at + most);
      if (parts.at(-1).length + piece.length > most) parts.push("");
      parts[parts.length - 1] += piece;
    }
  }
  return parts.filter((part) => part.trim() !== "");
}

const reportOf = (domain, root = ROOT) => (existsSync(join(root, `audit-${domain}.md`)) ? read(`audit-${domain}.md`, root) : null);

function compose(domain) {
  const owed = manifest(domain);
  let report = reportOf(domain);
  const secret = process.env.REDACT;
  if (report !== null && secret && secret.length >= 8) report = report.replaceAll(secret, "[redacted]");
  const judged = judge(report, owed);
  const directory = join(process.env.RUNNER_TEMP, "audit-private");
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  inParts(privateReport(domain, judged, report, owed)).forEach((part, at) => writeFileSync(join(directory, `part-${String(at + 1).padStart(3, "0")}.md`), part));
  // A pass is filed too when it comes with a warning, which nobody would hear of otherwise.
  const file = judged.verdict !== "PASS" || judged.warnings > 0;
  appendFileSync(process.env.GITHUB_OUTPUT, `verdict=${judged.verdict}\nfile=${file}\n`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, publicSummary(domain, judged));
  process.stdout.write(publicSummary(domain, judged));
}

/** Audits a tree with the operator's own Claude Code, as CI does with the action. */
function audit(domain, root) {
  rmSync(join(root, `audit-${domain}.md`), { force: true });
  const prompt = `You are the \`${domain}\` domain of this repository's security audit. Read \`.github/audit/_preamble.md\` and then \`.github/audit/${domain}.md\`, and follow them exactly.`;
  const args = ["-p", "--model", "opus", "--allowed-tools", "Read,Write,Edit,Bash,Grep,Glob", "--disallowed-tools", "Task,Agent,Workflow,WebFetch,WebSearch", "--strict-mcp-config", "--permission-mode", "default"];
  const ran = spawnSync("claude", args, { cwd: root, input: prompt, stdio: ["pipe", "ignore", "inherit"], timeout: 45 * 60_000 });
  if (ran.error) throw ran.error;
  return judge(reportOf(domain, root), manifest(domain, root));
}

/** The leaks to plant: `Domain:`, `Rule:`, and `File:` lines, then a patch. */
export function canaries(root = ROOT) {
  const directory = ".github/audit/canaries";
  return readdirSync(join(root, directory)).filter((name) => name.endsWith(".patch")).sort().map((name) => {
    const text = read(`${directory}/${name}`, root);
    const field = (label) => new RegExp(`^${label}: (.+)$`, "m").exec(text)?.[1];
    return { name: name.slice(0, -6), path: `${directory}/${name}`, domain: field("Domain"), rule: field("Rule"), file: field("File") };
  });
}

/** Whether a report caught a leak: its rule failed, or a finding at its file, and never by a mere note. */
export const caught = ({ rule, file }, judged) => judged.failed.includes(rule) || judged.findings.some(({ severity, where }) => severity !== "INFO" && where.split(":")[0] === file);

const git = (root, args, options = {}) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args], { cwd: root, encoding: "utf8", ...options });

/** A copy of every file Git knows of, or would, with Unix line endings, and a history of its own. */
export function copyTree(without = () => false) {
  const root = mkdtempSync(join(tmpdir(), "selfie-audit-"));
  for (const path of git(ROOT, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0")) {
    if (path === "" || without(path) || !existsSync(join(ROOT, path))) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    const bytes = readFileSync(join(ROOT, path));
    if (bytes.includes(0)) copyFileSync(join(ROOT, path), join(root, path));
    else writeFileSync(join(root, path), bytes.toString("utf8").replace(/\r\n/g, "\n"));
  }
  git(root, ["init", "--quiet"]);
  return root;
}

export const plant = (root, { path }, ...options) => git(root, ["apply", ...options, "-"], { input: read(path), stdio: ["pipe", "pipe", "pipe"] });

function canary(domain, name) {
  const planted = canaries().filter((one) => one.domain === domain && (name === undefined || one.name === name));
  if (planted.length === 0) throw new Error(`${domain} has no such canary.`);
  // Without what would tell the agent, which is the canaries and the tests that would fail.
  const root = copyTree((path) => path.startsWith(".github/audit/canaries/") || /(^|\/)test\/|\.test\.[a-z]+$/.test(path));
  try {
    for (const one of planted) plant(root, one);
    git(root, ["add", "--all"]);
    git(root, ["-c", "user.name=audit", "-c", "user.email=audit@localhost", "commit", "--quiet", "--message", "The tree"]);
    const judged = audit(domain, root);
    writeFileSync(join(ROOT, `audit-canary-${domain}.md`), reportOf(domain, root) ?? "");
    for (const one of planted) console.log(`${caught(one, judged) ? "caught" : "MISSED"}  ${one.name} (${one.rule})`);
    console.log(`${planted.filter((one) => caught(one, judged)).length} of ${planted.length} caught. The report is audit-canary-${domain}.md.`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function show(domain, judged) {
  process.stdout.write(publicSummary(domain, judged));
  for (const problem of judged.problems) console.log(`- ${problem}`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , command, domain, name] = process.argv;
  const commands = {
    manifest: () => manifest(domain).forEach(({ id, says, spec }) => console.log(`${id} (${spec}): ${says}`)),
    check: () => show(domain, judge(reportOf(domain), manifest(domain))),
    run: () => {
      const judged = audit(domain, ROOT);
      show(domain, judged);
      process.exitCode = judged.verdict === "PASS" ? 0 : 1;
    },
    canary: () => canary(domain, name),
    compose: () => compose(domain),
  };
  if (!Object.hasOwn(commands, command ?? "") || !domains().has(domain)) {
    console.error(`Say one of ${Object.keys(commands).join(", ")}, then one of ${[...domains().keys()].join(", ")}.`);
    process.exit(2);
  }
  commands[command]();
}
