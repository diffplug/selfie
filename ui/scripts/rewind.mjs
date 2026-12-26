// Takes one registered project's database back to an earlier moment, or undoes having done so:
//
//   SELFIE_OPERATOR_TOKEN=… node scripts/rewind.mjs <repository id> 2026-12-26T18:00:00Z
//   SELFIE_OPERATOR_TOKEN=… node scripts/rewind.mjs <repository id> --undo <bookmark>
//
// See OPERATIONS.md -> Rewinding a project.
const [id, when, bookmark, ...rest] = process.argv.slice(2);
const token = process.env.SELFIE_OPERATOR_TOKEN;
const undoing = when === "--undo";
if (!/^\d+$/.test(id ?? "") || !when || undoing !== (bookmark !== undefined) || rest.length > 0) throw new Error("Give a repository's ID, and a UTC time or --undo <bookmark>.");
if (!token) throw new Error("Set SELFIE_OPERATOR_TOKEN.");

const response = await fetch(`https://app.selfie.dev/api/operator/projects/${id}/rewind`, {
  method: "POST",
  // A redirect could take the token elsewhere.
  redirect: "error",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify(undoing ? { undo: bookmark } : { time: when }),
});
const body = await response.json();
if (!response.ok) throw new Error(`${response.status}: ${body.error?.message}${body.error?.id ? ` (error code ${body.error.id})` : ""}`);
const held = (what) => (what === null ? "couldn't be read" : `${what.batches} batches, ${what.renders} renders, ${what.decisions} decisions`);
console.log(`Before: ${held(body.before)}\nAfter:  ${held(body.after)}\nTo undo this: node scripts/rewind.mjs ${id} --undo ${body.undo}`);
if (body.problem !== null) throw new Error(`It didn't finish: ${body.problem}`);
