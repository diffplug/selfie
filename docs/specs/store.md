# Store

> Status: built — the store core, image checks and decoding, WebP storage with PNG as its fallback, kept built Storybooks, its local SQLite and filesystem adapters, and the D1 binding, D1 REST, and R2 adapters exist. Questions stay open; see `## Future`.
>
> - See `docs/specs/glossary.md` for image, image hash, image key, and store.
> - Owns image identity, image decoding, image keys, hash collisions, and how built Storybooks are kept. The built Storybook order belongs to `docs/specs/system.md`. Batches, decisions, and approvals belong to `docs/specs/renders.md`.

## Image identity

Source of truth: `store/src/core/pam.ts`, `store/src/core/image-hash.ts`.

- **Must handle only fully opaque images. Transparency is never allowed.** An image is 8-bit RGB with no alpha channel in every interface, hash, and stored form (rationale).
- **Must compute the image hash over a complete PAM file, header included, with one canonical header form**, so identical bytes at 100×200 and 200×100 are different images, and one set of pixels has one hash. The form is `P7\nWIDTH <w>\nHEIGHT <h>\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n`, with `<w>` and `<h>` as plain decimals, followed by the pixels as RGB row by row. The hash is SHA256, written as lowercase hex.
- **Must hash decoded RGB pixels with a width and height, never an encoded file**, so the source encoding cannot reach the hash. A file is decoded first, per [Image decoding](#image-decoding).
- **Must treat an image hash as naming one image only among clients that are honest and working**, since `ReceivingStore.receiveImage` takes a file under the hash it's sent with ([Storage](#storage), `docs/specs/sync.md` → What a store takes).
- **Must exchange images between stores by image hash, never by image key.** The store's API takes and returns image hashes; the key it returns is only for that store's own rows.

## Image decoding

Source of truth: `store/src/core/image-file.ts`, `store/src/adapters/sharp-codec.ts`; the contract for what `checkImageFile` refuses is `store/test/contract/image-check-contract.ts`, which `store/test/png.test.ts` runs in Node and `store/test/workerd/image-check.workerd.test.ts` runs in workerd. Decoding is tested in `store/test/png.test.ts` and `store/test/webp.test.ts`.

`checkImageFile` reads a file's headers and structure. `decodeImage` runs it, then reads the body through an `ImageCodec`.

- **Must accept exactly a non-interlaced 8-bit PNG in RGB, or in RGBA whose every alpha is 255, which is dropped.** Every source encoding of the same pixels decodes to the same RGB, where an encoding means row filters, compression, and how `IDAT` chunks split the data.
- **Must refuse everything else with an `ImageDecodeError` that names what it refused, and never flatten alpha**, since flattening would give different images one hash. That includes any other alpha, grayscale, palette, 16-bit, below 8 bits, and interlaced (rationale).
- **Must allow only `IHDR`, then `IDAT`, then `IEND`, with nothing after, and refuse any other chunk**, even harmless metadata, since `sharp` applies a color profile to the pixels without saying so (rationale).
- **Must refuse a PNG or WebP over 100,000,000 pixels before decoding it.**
- **Must accept a WebP only in its simple lossless form:** `RIFF`, `WEBP`, then one `VP8L` chunk with nothing after, version 0, and the alpha bit clear. It refuses a lossy or extended WebP, including any metadata or color profile.
- **Must refuse a file whose body doesn't decode, never repair it.** A codec may ignore image data past the last row, which can't change the pixels.
- **Must check a codec's answer against the header.**
- **Must take no library and no platform API for `checkImageFile`**, since it runs in Node and in Workers, and the contract runs in both as part of `pnpm test`.
- **Must decode only through an injected `ImageCodec`**, since a decoder is native. `sharpCodec` is the Node one. A Worker has none, and doesn't decode (`docs/specs/sync.md` → What a store takes).

A WebP's alpha bit is only a hint, so a file with it clear may still hold alpha, and hashes as opaque (rationale).

## Image keys

Source of truth: `store/src/core/hash-keys.ts` and `store/src/core/store.ts`.

- **Must assign the image's positive key when its hash truncated to the safe positive integer range is unclaimed.** The range is 1 to 2^53 − 1, and the truncated value is the hash's first 53 bits, read big-endian (rationale).
- **Must assign the next monotonic negative key, starting at −1, when the truncated value is claimed by a different image or is 0.** A negative key is what marks a collision; there is no separate collision table.
- **Never give an image the key 0**, which `decisions.image_key` holds for a story being gone.
- **Must return the existing key when the same image is inserted again**, including an image holding a negative key.
- **Must look up the hash by integer primary key and confirm the full hash.** Only a zero prefix or a prefix held by another hash needs a search among negative keys. **Never maintain a separate index on the full hash** (rationale).
- **Must keep the full hash as its 32 bytes, in `images(key, hash)`, `built_storybooks(key, hash)`, and `built_storybook_files(key, hash)`, and take and return it as lowercase hex**, as a commit's SHA is (`docs/specs/renders.md` → Schema).
- **Never reuse or reassign an image key within a store.** The store has no delete. The next negative key derives from the lowest key present, so a delete must not let that key be reused.
- **Must insert each image in a single SQL statement, with no read-then-write across statements**, so concurrent inserts of the same or colliding images leave one key per image, without relying on batch atomicity.

## Storage

Source of truth: `store/src/core/store.ts`, `store/src/core/image-file.ts`; tests in `store/test/store.test.ts` and `store/test/collision-fixture.test.ts`.

- **Must keep image bytes in blob storage, never in SQL**, since D1 caps a row at 2 MB. A blob holds an image file, which `Store.getImage` returns ready to serve, and `Store.getPixels` decodes.
- **Must keep the file format behind `store/src/core/image-file.ts`, and never let it reach the hash or a key**, since compressed bytes differ between tools and the format may change.
- **Must take a file's hash from decoding it, and keep a new PNG as a lossless WebP** (rationale), through `putImage` and `putImages`. A WebP it's handed stays as the exact bytes given.
- **Must keep a PNG whose width or height is over 16,383**, WebP's limit, so an image of any size the decoder accepts can be stored.
- **Must decode the WebP and compare its hash before storing it, and store nothing if they differ**, so what's stored always decodes to the pixels that were hashed.
- **Must encode only an image not yet stored**, so an unchanged image costs no encoding. **May write at most 4 images at once within a group**, each holding a whole image while it encodes.
- **Must keep the first bytes stored for a hash.** A later encoding of the same pixels changes nothing, and neither does a retry that finds an orphan. Concurrent first puts may leave either one. Through `Store.putImage`, both decode to the same pixels.
- **Must make a blob state its own format in its first bytes**, so a store can hold more than one format, with no schema change. `imageMediaType` reads it.
- **Must key blobs by image hash, never by image key.** The key is `images/<image hash>`; the [R2 adapter](#r2-adapter) adds the project.
- **Must write image bytes before the metadata row that refers to them**, since blob storage and SQL share no transaction: a failure can orphan bytes but never leave a row without bytes.
- **Must treat bytes with no row as not stored**, so an orphan is never served as an image.
- **Must say which of a set of images it lacks, with `Store.missingImages`, in one SQL request for up to 5,000**, so another store need only send those (`docs/specs/sync.md`).
- **Must refuse, before storing anything, bytes that aren't the image they're sent as**, when `putImage` is given the hash another store knows it by.
- **Must offer `ReceivingStore.receiveImage`, which stores a file's exact bytes under the hash it's sent with, after `checkImageFile` and without decoding it**, in one SQL request. `ReceivingStore` needs no codec and has nothing that reads pixels, and `Store` extends it with what does. Given a `Usage`, it, `BuiltStorybooks`, and `RenderBatches` count what they take in the same request, in a table `usage` that's empty in any other store (`docs/specs/cloud.md` → Limits), which needs an adapter that runs one request as one transaction. `DerivedBlobs`, which has no rows, counts just before it keeps one.
- **Must offer `Store.getCheckedImage`, which decodes a stored file and refuses it if it isn't the image its hash names**, for sending to another store.
- **Must offer a bulk put that groups image inserts, at most 100 per SQL request**, so storing many images doesn't spend one API request each. `Store.putImages` writes each group's bytes before its rows.
- **Must look up each group's hashes in one statement, and do nothing more for a hash with a row**: no blob call and no insert, since bytes are always written first. Everything else inserts as [Image keys](#image-keys) says, so a concurrent insert stays safe.
- **Must test collisions two ways:** an injected hash function for the logic, and a committed pair of real images whose hashes collide at 53 bits. The test recomputes both hashes from the committed images. `pnpm find-collision` regenerates the pair, separately from the test run.

## Built Storybooks

Source of truth: `store/src/core/built-storybooks.ts`; tests in `store/test/built-storybooks.test.ts`. A built Storybook is named by `storybookHash` (`docs/specs/render.md` → Render identity).

- **Must keep a built Storybook's files by the hash of their exact bytes as built**, at `built-storybook-files-gzip/<sha256>`, so builds that share a file share its bytes, and a rebuilt directory costs only what changed (rationale).
- **Must keep each file gzipped, never naming it by its gzip**, so a file goes from a sender to a browser as it's kept, and two senders' gzip of the same file, which can differ, still share one name (rationale). `BuiltStorybooks.putGzippedFile` keeps what a sender gzipped as it came, under the hash its caller's hashing finds of what it holds, since a browser can't hash a stream (`docs/specs/sync.md` → What a store takes).
- **Must write a file's bytes before its row in `built_storybook_files(key, hash)`, and treat bytes with no row as not kept**, as [Storage](#storage) does an image's, so a row always means the bytes exist. `putFile` writes neither for a file with a row.
- **Must say which of a set of files it lacks, with `BuiltStorybooks.missingFiles`, from that table alone, never blob storage, each once, in the order given**, so asking about every file of a built Storybook is one SQL request, where blob storage takes a request for each (rationale).
- **Must write a built Storybook's files, then one blob listing them, at `built-storybooks/<hash>`, then its row in `built_storybooks(key, hash)`**, so a built Storybook with that row is whole, and nothing serves one that's only partly written. `BuiltStorybooks.has` reads the table alone, and never blob storage (rationale). **The first list stays** (rationale).
- **Must give a built Storybook, and each file, its key by the rules of [Image keys](#image-keys)**, with one statement shared by all three tables.
- **Must look up a file only by its whole path within a built Storybook**, never reaching a file system, so nothing in a path can climb out of it.
- **Must say which kept built Storybook rendered a batch, in `render_batches.storybook_key`, set once it's kept, and null if it never was**, since that's a fact about what was rendered, and nothing about a batch may depend on a file outside the store. Reserved: it's in the store rather than the CLI's local tables for **Scope: cloud-deploy** (`docs/specs/ui.md` → Not built).

## Derived blobs

Source of truth: `store/src/core/derived-blobs.ts`; tests in `store/test/derived-blobs.test.ts`. What's kept in one is `docs/specs/system.md` → A pair's record.

A derived blob is what something worked out from two images, kept so nobody works it out twice. `DerivedBlobs` holds them, and is all a store keeps of a diff (`docs/specs/system.md` → Diffs and grouping).

- **Must key a derived blob by both image hashes and a tag, at `derived/<current>/<golden>/<tag>`**, so anything comparing those two images shares it, and a new kind or version is a new tag, with no schema change.
- **Must take as a tag only lowercase letters and digits, in words joined by `-`, starting with a letter, at most 32 characters**, such as `diff-1`, and refuse anything else, or anything but two image hashes, before blob storage sees it.
- **Never read a derived blob's bytes.** The store keeps them as given, and hands them back as kept. Whether they mean anything is their reader's to decide (rationale).
- **Must make everything put under one tag for one pair interchangeable**, as [Adapters](#adapters) requires of every key, which holds since a tag changes whenever the same pair could give something different.
- **Must read many at once, and check many at once, in the order asked, at most six at a time**, with `DerivedBlobs.getEach` and `hasEach`, since a Worker holds at most six connections open, R2's among them, and more would only wait.

## Adapters

Source of truth: `store/src/core/sql.ts`, `store/src/core/blob.ts`, `store/src/adapters/`; the contract suite is `store/test/contract/`.

The store core runs unchanged locally and in the cloud, the way Hono does for HTTP. It reaches the platform only through two async interfaces:

| Interface | Operations | Adapters |
|---|---|---|
| SQL | Run one SQLite-dialect statement, or several in one request with no atomicity across them | Local SQLite, [D1 binding](#d1-binding-adapter), [Durable Object](#durable-object-adapter), [D1 REST](#d1-rest-adapter) |
| Blob | Put, get, and check for bytes by key | Filesystem, [R2](#r2-adapter) |

- **Never import a platform API into the store core**, such as `node:fs` or a Cloudflare type. Only adapters may, and the core uses Web-standard types. Typecheck enforces this: `store/src/core` compiles with no Node types.
- **Must limit the SQL interface to what every adapter supports**, so a statement that works locally also works on D1. It refuses transaction and `ATTACH` statements, and offers one transaction, `Sql.transact`, whose statements are all sent at once.
- **Must run `transact`'s statements so that all take effect or none do, or leave it out**, as the D1 REST adapter does, whose API doesn't promise it. Only changing the schema needs it (`docs/specs/renders.md` → Changing the schema).
- **Must resolve an empty batch to no rows in the SQL interface, and never pass one to an adapter**, since D1 refuses one.
- **Must check every statement and blob key in the interfaces, above the adapters**, so no adapter can skip a check. An adapter only executes, and the store accepts only the checked `Sql` and `Blobs`.
- **Must enforce the 100 bound parameter limit in the SQL interface for every adapter**, so an oversized query fails locally rather than only on D1. A numbered parameter counts as SQLite counts it: `?101` needs 101 parameters, and a reused `?1` counts once.
- **Must enforce the 100,000 byte statement limit in the SQL interface for every adapter**, for the same reason (rationale).
- **Must use only numbered or anonymous parameters, never named ones**, since D1 does not support named parameters.
- **Must bind exactly the parameters a statement uses, each a string or a finite number**, since SQLite silently binds a missing parameter to NULL.
- **Must have every SQL adapter enforce foreign keys**, as D1 always does, so that local SQLite refuses what D1 would. The SQLite adapter sets `PRAGMA foreign_keys = ON` on each connection.
- **Must let separate SQLite connections open the same file at once, even one that does not exist yet**, since commands that start together each open the store.
- **Must run one statement at a time**, since `node:sqlite` silently ignores everything after the first.
- **Never allow a comment after a statement's closing semicolon**, since real D1 fails on it where local SQLite runs it (rationale). A comment before the semicolon is fine on both.
- **Must mark a statement idempotent only if running the whole request it's sent in again, after that may already have run, returns the same rows and changes nothing further.** An adapter may resend a request after a failure that leaves its outcome unknown only if every statement in it is so marked, and then resends all of it. Everything the store sends is marked but a migration's statements, which are never resent, and `Usage.addFile`, which counts again if sent again. The image insert returns the key the first batch assigned, per [Image keys](#image-keys). `Usage`'s other statements count nothing twice only because they go in the same request as what they count, which runs again as one transaction.
- **Must write SQL that gives the same result whether a parameter arrives as a number or a string**, since the D1 REST API documents its parameters as strings. Integer parameters are wrapped in `CAST(?1 AS INTEGER)`.
- **Must make blob put idempotent**, so a retry or a concurrent put of the same image is safe, whichever encoding each one holds.
- **Must make a blob complete at its key or absent from it, never partial**, including after a crash mid-write.
- **Must keep blob keys to lowercase letters, digits, `.`, `_`, `-`, and `/` separators, with each segment starting with a letter or digit**, so every adapter can hold every key and none can escape its directory.
- **Must run one contract test suite against every adapter**, including concurrent inserts through separate connections, so a new adapter is correct when it passes. A new adapter supplies a factory. Its concurrent inserts must really overlap: an adapter whose driver blocks its thread, as `node:sqlite` does, supplies separate threads. An adapter metered per request may group each connection's inserts into batches, and must then also show single inserts from separate connections interleaving on the database.

Neon stays outside these interfaces: accounts are Postgres and only ever in the cloud (`docs/specs/system.md` → Cloud data).

## D1 binding adapter

Source of truth: `store/src/adapters/d1-binding.ts`; tests in `store/test/workerd/d1-binding.workerd.test.ts`.

- **Must reach a project's D1 through the Worker's binding**, as the cloud does (`docs/specs/cloud.md` → Projects). The adapter states the binding's shape itself, so nothing imports a Cloudflare type.
- **Must run the SQL contract and `docs/specs/renders.md`'s against the binding inside workerd**, as part of `pnpm test`, since workerd's local D1 needs no network or credentials.

## Durable Object adapter

Source of truth: `store/src/adapters/durable-object.ts`; tests in `store/test/workerd/durable-object.workerd.test.ts`. The cloud reaches each registered project's database through it (`docs/specs/cloud.md` → The registry).

It reaches the SQLite of a Durable Object, which is one project's database, made by being named (rationale). One half runs inside the object, and the other in the Worker that asks it.

- **Must run one request's statements as one transaction**, as D1 does, so `transact` is `execute`.
- **Must run the SQL contract, `docs/specs/renders.md`'s, and its migrations' against it inside workerd**, as part of `pnpm test`, and check there that it enforces foreign keys.
- **Must resend, once and through a new stub, only a failure Cloudflare marks `retryable`, and only if every statement is marked idempotent**, since a release may restart the object, and a request may have run with only its answer lost.
- **Must say the rows each request read and wrote, and the database's size**, as Cloudflare bills them, to its `used` option. Reserved: nothing in the Worker passes `used` yet; it's for `docs/specs/cloud.md` → The rest of the registry, a registered project's usage counted as its own.
- **Must state the storage's shape itself**, so nothing in `store/src` imports a Cloudflare type.

## D1 REST adapter

Source of truth: `store/src/adapters/d1-rest.ts`; tests in `store/test/d1-rest.test.ts` and, against real D1, `store/test/d1-rest.real.test.ts` and `store/test/workerd/d1.real.workerd.test.ts`.

- **Must reach D1 through the D1 REST API, with Web-standard APIs only**, so it runs in a Worker and in Node. Typecheck enforces this as it does for the core, and `store/test/workerd/d1.real.workerd.test.ts` runs it inside workerd. Nothing outside the tests uses it: the cloud reaches a project's D1 through the [D1 binding adapter](#d1-binding-adapter).
- **Must send one `execute` as one REST request**, since every project shares one limit of 1,200 Cloudflare API requests per 5 minutes per user. No documented D1 limit sits on top of it, and a client cannot see what remains of it (rationale).
- **Must back off and resend on HTTP 429, whatever the statements are**, since exceeding the limit blocks all API calls for 5 minutes and a 429 means the request never ran. It waits as long as `Retry-After` asks, or else a jittered doubling delay.
- **Never wait out a block.** A 429 asking for longer than the longest allowed wait fails at once, reporting the wait.
- **Must resend after a failure with an unknown outcome only if every statement is marked idempotent**, since the request may have committed with only its response lost. A network failure, a timeout, a 5xx, an unreadable response, and the errors [D1's docs](https://developers.cloudflare.com/d1/observability/debug-d1/) say to retry all count as unknown. If it cannot resend, it fails saying the statements may have taken effect.
- **Must fail at once on any other failure**, such as a SQL error or a bad token, with D1's message.
- **Must bound every retry and every attempt**: a limit on attempts, a limit on any one wait, and a timeout on each request.
- **Never put the token in an error or in anything a log could print.**
- **Must keep tests against real D1 opt-in**, so `pnpm test` runs offline with no credentials. `pnpm test:d1` runs the contract in Node, and `docs/specs/renders.md`'s after it, and sends about 495 requests against the shared limit, so never loop it. `pnpm test:d1:render-batches`, in `store/`, runs only the second, at about 90. `pnpm test:d1:workerd` runs inside workerd, with the whole store over this adapter and the [R2 adapter](#r2-adapter), and stops at a budget of 30. Run one at a time, of either, since all batches share one database.

## R2 adapter

Source of truth: `store/src/adapters/r2.ts`; tests in `store/test/workerd/r2.workerd.test.ts`.

- **Must access R2 through a Worker binding, never the Cloudflare API**, so image traffic doesn't count against the Cloudflare API limit ([D1 REST adapter](#d1-rest-adapter)). The adapter states the binding's shape itself, so nothing imports a Cloudflare type.
- **Must key cloud blobs by project and image hash**, never by image key, and never shared across projects. The object key is `projects/<project>/<blob key>`, so the same image in two projects is two objects.
- **Must refuse a project identifier that isn't one blob key segment**, as [Adapters](#adapters) defines a segment, so it holds no `/` and no project's prefix can lie inside another's. A blob key can't climb out of its prefix, by the same rule.
- **Must give a project an identifier that never passes to another project**, since the identifier is all that separates their objects. Reserved: a project's identifier is its GitHub repository ID (`docs/specs/access.md` → GitHub App).
- **Must erase a project by `eraseProject`, which deletes everything under its prefix and nothing else** (`docs/specs/cloud.md` → Deleting a project).
- **Must treat R2's per-key write limit as a concurrent put, not a failure.** R2 allows [one write per second per key](https://developers.cloudflare.com/r2/platform/limits/) and throws error 10058 for more. If a blob is then at the key, the put is done, since everything put at a key is interchangeable (`BlobStorage.put`). If not, it resends after a jittered doubling delay, a bounded number of times, then fails with R2's error. Any other error fails at once.
- **Must run the blob contract against the real binding inside workerd, never a mock or a Node-side proxy**, as part of `pnpm test`, since workerd's local R2 needs no network or credentials. Local R2 does not enforce the per-key write limit, so tests raise error 10058 over the binding. No test has run against real R2.

## Future

**Scope: store**

### Open questions

- **Removing what's kept.** Nothing removes a kept image or built Storybook, so a local store only grows, by what a built Storybook changes. Decide what may go, since a batch or a decision can still refer to it. A derived blob refers to nothing, and nothing refers to one, so an old tag's can go by prefix whenever its tag is replaced, though nothing does that yet.
