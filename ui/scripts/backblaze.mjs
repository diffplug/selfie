// Sets up the bucket that the nightly copies are kept in, and gives the backup Worker its key:
//
//   B2_MASTER_KEY_ID=… B2_MASTER_KEY=… node scripts/backblaze.mjs
//
// It locks every new file for 30 days, which nobody can undo, and has each deleted after that. The key can only add
// files to that bucket. Safe to run again, which gives the Worker a new key. See OPERATIONS.md -> Nightly copies.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { B2_MASTER_KEY_ID, B2_MASTER_KEY } = process.env;
if (!B2_MASTER_KEY_ID || !B2_MASTER_KEY) throw new Error("Set B2_MASTER_KEY_ID and B2_MASTER_KEY.");
const bucketId = /^B2_BUCKET_ID = "(\w+)"/m.exec(readFileSync("wrangler.backup.toml", "utf8"))?.[1];
if (bucketId === undefined) throw new Error("wrangler.backup.toml has no B2_BUCKET_ID. Run this from ui/.");

const answered = async (what, response) => {
  const body = await response.json();
  if (!response.ok) throw new Error(`B2 answered ${response.status} to ${what}: ${body.code}, ${body.message}`);
  return body;
};
const session = await answered(
  "signing in",
  await fetch("https://api.backblazeb2.com/b2api/v3/b2_authorize_account", { headers: { authorization: `Basic ${Buffer.from(`${B2_MASTER_KEY_ID}:${B2_MASTER_KEY}`).toString("base64")}` } }),
);
const { accountId } = session;
const call = async (name, body) =>
  answered(name, await fetch(`${session.apiInfo.storageApi.apiUrl}/b2api/v3/${name}`, { method: "POST", headers: { authorization: session.authorizationToken }, body: JSON.stringify({ accountId, ...body }) }));

const bucket = await call("b2_update_bucket", {
  bucketId,
  bucketType: "allPrivate",
  defaultRetention: { mode: "compliance", period: { duration: 30, unit: "days" } },
  // The last is for the parts of a file that was never finished, which nothing else would delete.
  lifecycleRules: [{ fileNamePrefix: "", daysFromUploadingToHiding: 30, daysFromHidingToDeleting: 1, daysFromStartingToCancelingUnfinishedLargeFiles: 1 }],
});
const retention = bucket.fileLockConfiguration?.value?.defaultRetention;
if (retention?.mode !== "compliance" || retention.period?.duration !== 30 || retention.period?.unit !== "days") throw new Error("B2 didn't keep the default retention. Does the bucket have Object Lock on?");
console.log(`${bucket.bucketName} locks each new file for 30 days, and deletes it after.`);

const { applicationKeyId, applicationKey } = await call("b2_create_key", { keyName: "selfie-backup-worker", bucketId, capabilities: ["writeFiles", "readFileRetentions"] });
// By its standard input, so that neither is ever on a command line.
const secret = (name, input) => execFileSync("pnpm", ["exec", "wrangler", "secret", "put", name, "--config", "wrangler.backup.toml"], { input, stdio: ["pipe", "inherit", "inherit"], shell: process.platform === "win32" });
secret("B2_KEY_ID", applicationKeyId);
secret("B2_KEY", applicationKey);
console.log(`Gave selfie-backup the key ${applicationKeyId}. Delete any older selfie-backup-worker key in Backblaze.`);
