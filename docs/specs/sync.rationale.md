# Sync: why

## Routes

**Why a body is counted as it arrives.** A sender may say nothing of a body's length, sending it in pieces, so a length checked only where it's given bounds nothing, and a body read whole before it's measured costs what it sent. Parsing costs more than the text: in Node 26, 4 MiB of `[0,0,…]` held 20 MiB once parsed, and 4 MiB of `[{},{},…]` 89 MiB. A body that holds only hashes and SHAs takes at most 128 KiB, room for 1,000 of a SHA-256 repository's 64-character SHAs, so a route anyone may ask, such as `decisions/reached`, costs a Worker at most about 3 MiB to parse. 16 MiB is room for the largest list any other route takes, 100,000 of a review's decision targets at about 110 bytes each, and the sync routes that take it need a token that may upload or decide.

**Why a request is bounded in what it asks blob storage.** Blob storage answers for one key at a time, and each answer is a request to R2. [Cloudflare's limits](https://developers.cloudflare.com/workers/platform/limits/) give one invocation of a Worker 1,000 requests of Cloudflare's own services on the free plan, R2 and D1 among them, and 10,000 by default on the paid one, read 2026-12 and not measured: local `workerd` doesn't enforce it. A request that asked about every file of a built Storybook, or every changed pair of a batch, would fail the push of a built Storybook of more than 1,000 files, or of a change to more than 1,000 stories, every time it was tried. 500 pairs to a page leaves room for the SQL that finds them. A page costs that SQL again, which a batch of fewer changed pairs than that never pays twice.

**Why an old CLI still works.** One from before pages sends no `after` and reads no `next`, so it sends the records of the first page alone. The rest are worked out by whoever reads them, as any record nobody pushed is ([Pushing and pulling](#pushing-and-pulling)).

## What a store takes

**Why the server takes a client's hash.** It first decoded every image to check its hash, so that a hash named one image everywhere. That guards against someone who can upload, and they're already trusted with more: approving and uploading both take write access (`docs/specs/access.md` → Who can do what), the server can't tell a real render from a forged one, and blobs are per project, so nothing crosses to another. The attack it stopped is someone with write access showing a reviewer a false picture under another image's hash. They could approve the real one themselves.

It also cost a lot. A Worker can't run `sharp`, and hashing whole pixels in Wasm wouldn't fit tall pages in its 128 MB: `@jsquash/webp` 1.5.0 decoded real images correctly in local `workerd`, but one 2400×9898 peaked at 531 MB of process memory, in a prototype that never returned any. Hashing rows as they decode would have meant writing a WebP decoder of our own.

What's given up: wrong bytes under a hash stay, a browser won't notice, and a pull fails on them with nothing to fix them yet. A sender's check before upload catches an honest client's corruption, for about 13 ms an image at 2×.

**Why a derived blob isn't read.** A record says what two images' differences are, which only something that decodes them could check, and the server can't. Checking its shape alone would tie the server to the client's version, and gain nothing, since whoever can upload one can already approve the images it's about. Each reader checks what it reads with `readRecord`, and works out what it can't use (`docs/specs/store.rationale.md` → Derived blobs). 64 KiB is about 9 times the largest record measured, of 16 hunks at about 7 KB. At 200 to a read, an answer holds at most 12.5 MiB of records, which its strings and its JSON each hold again, still well within a Worker's 128 MB.

**Why a Storybook file is checked as it streams.** Unlike an image's, a file's hash is of its bytes, so checking it is cheap, and it stops one file standing in for another. But a server takes 64 MB, a Worker has 128 MB, and gzip can hold far more than it's sent as, so decompressing a file whole to hash it could run a Worker out. Web Crypto hashes only bytes held whole, so the check hashes each piece as it decompresses, by `node:crypto`, which a Worker has with `nodejs_compat`, and holds only what was sent.

**Why not a batch from a dirty tree.** Its images may show work that's in no commit, which on a public repository would publish it.

**Why the batch goes before its images.** Images went first in the first design, since a batch refers to them. But a batch is refused for its commit, and an image isn't, so a forgotten `git push` would have uploaded everything to be told no, and left those images where anyone holding a hash could read them. Sending the batch first costs nothing, since it refers to no image until its renders.

**Why the server checks the commit.** The client could check, but a check on the client doesn't hold for every client, and this one exists to stop something leaking. It's also the simplest answer to what anonymous viewers may see of unpushed work: anyone can already see what GitHub has.

**Why the server names a decision's author.** The local `actor` is whatever Git's config says, and on the server, that would be anyone's claim about who approved something. The push is authenticated, so that's who is known to be vouching for it.

## Pushing and pulling

**Retry-After.** A remote, or a gateway in front of it, that answers 429 or 503 with `Retry-After` is saying when a request can pass. Tries at the CLI's own pace, 1 s and then 4 s later, landed inside that window and were refused again, so a push failed against a remote that would have taken it a few seconds later. A wait longer than 30 s is a block, not a pause, and a push sitting through it looks hung, so it fails at once and says how long, as the D1 REST adapter does (`docs/specs/store.md`). A `Retry-After` given as a date is taken as absent, as there: Cloudflare gives seconds, and a date read against a laptop's or runner's clock turns a skew of a minute into a block.

**A remote with no route for records.** A new CLI meets an old Worker whenever CI updates first, and an old Worker answers a route it doesn't have with `not-found`. Records are a cache a browser can work out for itself, so a push that couldn't send them has still done its job. An old CLI meeting a new Worker sends no records, which is the same as a pair nobody pushed.

**A built Storybook the remote won't take.** A built Storybook keeps every file of the build, so one large static asset or source map is enough to pass what a server takes, and nothing in the build would change that on the next push. A batch, its images, decisions and status refer to no file of it, and a batch with no built Storybook is already what a push of one never kept here sends, so failing the push would cost a commit its status for the sake of its stories' links.

**Decisions rather than a batch.** A pull used to fetch one commit's goldens, a whole batch that CI had to make. What a review reads is decisions, so those are what it brings, which also means no walk for a commit to hold to.

**The base, and not every batch.** Nobody renders the default branch on a laptop, since CI does, so a branch there had no base to be told apart from until it was pushed. A pull brings that one batch, which is what `approvedSinceOf` would look for, rather than a batch per commit. It's never the one at the commit pulled, since a batch there takes its base from further back, and since what a push sends by default is at HEAD, so a pulled base isn't sent back as if it were recorded here. The first page of renders isn't in the answer, so a second pull, finding the batch here, asks for nothing more.

**Back through the second approval.** Older decisions can't change what a story reads as, since its reference is its newest approval. The second is there because an approval made on a batch isn't what that batch compares with, so that batch falls back on the one before. An approval of the same batch and image again, such as one held under two environments of a kind, is the same reference, so the cutoff goes past it ([renders.rationale.md](renders.rationale.md) → One approval in two environments).

## Commands

**Post-quantum key exchange only.** The NSA advisory of 2026-12-01 suggests 256-bit elliptic curves, X25519 among them, may be broken or weakened. A token that crosses a connection protected by X25519 alone could be read later from a recording made now, and the writer and upload tokens last until someone rotates them. `X25519MLKEM768` keeps X25519 and adds ML-KEM, so it's no weaker than X25519 alone.

A Node that can do it already offers it first, so with no group set it's what `app.selfie.dev` agrees to, through Cloudflare: tested 2026-12-03 from Node 24.23.0 and 26.13.1, and a recorder can't talk a TLS 1.3 handshake down from it. Allowing nothing else is for the rest: a self-hosted remote, or a proxy that inspects TLS, that can't do it would otherwise take the token under X25519 alone, and nobody would know. That refusal is the point, chosen over a push that quietly works. A handshake that fails under it is the same every time, so trying it again would only wait.

TLS 1.3 because a group is all that limits, and TLS 1.2 has key exchanges that agree none: RSA key transport, and finite-field Diffie-Hellman. A server that speaks only TLS 1.2, with an RSA certificate, would otherwise take the token under either. A server that speaks TLS 1.3 never falls back to them.

**No redirects.** Fetch drops a bearer token when it follows a redirect to another origin, so a push through an origin that moved arrives there without its token, and is refused as `not-allowed`, which reads as a bad token. Sending the token on would let any server it reaches name where it goes next. Failing names where the remote went, for the person to set it, if that's the server they mean.
