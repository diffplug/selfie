# UI rationale

Evidence and reasoning for `docs/specs/ui.md`, keyed by its headings.

## Package

- **Why the differ is in the UI, with no platform.** A browser that can diff a pair itself needs no diff image from a server, and the CLI already takes `selfie-ui/hunks` and `selfie-ui/crosscuts`, so the one differ lives here. Without Node it can't use `node:crypto` or `Buffer`, and without the DOM a Web Worker and a Worker can load it. It takes Web-standard types as the store's core does, since it imports the store's types.
- **Why the CLI depends on the UI.** `selfie ui` has to start the server, so `selfie-cli` needs `selfie-ui`. The Hono app must not import `selfie-cli`, whose library reaches Git, Docker, and the filesystem, and which a Worker can't load. So the app states what it needs as `ReviewSource`, in its own package, and `cli/src/ui.ts` implements it. TypeScript checks that the library's results fit the wire types at that one file.
- **Why the library's types come from the UI.** `selfie-cli` already depends on `selfie-ui`, so `import type` from it adds no cycle and loads nothing, and the types then have one definition. A second copy would only have been checked at `cli/src/ui.ts`.
- **Why `isDecidable` and `isImageHash` are in the store.** The client and the routes can't import `selfie-cli`, and a value from `selfie-ui` would load Hono into `selfie review`. The store's core is platform-free, and tree-shaking keeps the rest of it out of the client's bundle, which shrank slightly when this moved.
- **Why `--dev` doesn't restart the server on an edit.** A restart would stop a render the page started, and `selfie` alone would build the Storybook again.
- **Why `dist/` is built by `prepare`, and by `pnpm test`.** `vite build` takes about 0.2 s here, against about 0.9 s for the package's typecheck, so it slows neither an install nor a test run noticeably, and a fresh checkout works. Building inside `selfie ui` would need Vite at runtime, and the `ui-not-built` error still covers an install with scripts turned off.
- **Why the protections are in `app.ts`.** A login-protected Worker replaces the allowed hosts, and mustn't lose same-origin writes or the page's headers by replacing a single guard along with them.
- **Why `hono/secure-headers`.** It can say the exact policy, which `cli/test/ui-*.test.ts` checks string for string. Its other defaults (`Cross-Origin-Opener-Policy`, `Origin-Agent-Cluster`, and a few legacy ones) are harmless here. `Strict-Transport-Security` is turned off, since browsers ignore it over plain HTTP and a hosted edge will decide it.
- **Why no router or state package.** There are four routes, and one piece of shared state, a batch's `BatchView`. `router.tsx` and `useBatch` together are about 150 lines, and a router would add more than that to the bundle and the dependency list.

## ReviewSource

- **Error codes:** a message alone can't be found again: the same words come from many requests, and what a person remembers is rarely exact. A code made for one error is in what they saw and in exactly one log line, so they can say it and the log answers. Every error gets one, refusals too, since a refusal someone didn't expect is often the clue. App production keeps only these lines, with no line for every request (`OPERATIONS.md` → Logs).

## Routes

- **Why targets are taken exactly.** `decide` also takes patterns, where `*` matches anything, and a story's ID comes from a project's built Storybook. An ID `a*` passed as a pattern also approves `ab`, which the reviewer never saw. `cli/test/ui-*.test.ts` checks this with those two IDs.
- **Why a request names hashes.** A decision belongs to a name and a hash, so naming them says what the reviewer saw. A newer approval can change what a batch is compared with, and so its differences, while a page is open. `stale-decision` is the difference between a confused screen and a wrong approval.
- **Why bulk has no route of its own.** A server-side "all" would approve whatever is there at that moment, and the dialog would describe something else.
- **Why `selfie ui`'s server never works out a record.** The Worker can't, so a page has to work out what's missing anyway. A local server that did would be a second path, used every day, that the cloud never takes. Records come from `selfie review`, which keeps one for each changed pair it exports. Agreed with the owner in `docs/plans/diffs.md` → Decisions.
- **Why reading records is a POST.** It changes nothing, but a batch's pairs are about 260 bytes each, and 200 of them are too many for a URL. A page asks for a batch's records at once, rather than a request a pair, as looking for crosscuts once did, which on one pull request's batch was 143.

- **Why a render's progress is polled.** There's one small object to read, at one render at a time, and only while a page is waiting on it, so a route costs less than a stream the server would have to hold open and tear down. An answer of `null` alone wouldn't do, since the client reads a JSON `null` as a bad response, which is why it's `{ progress }`.
- **Why a render's progress has times, not durations.** A duration is stale by however long its answer took, so a page starting from each one would sometimes step back a second. A timestamp lets the page count on its own. The server only renders from a local page, so they share a clock, and a hosted source says `canRender: false`.

## Recomputing

- **Why only `focus`.** Returning to a tab fired both `visibilitychange` and `focus`, which was two reads each time, measured in a browser. `focus` alone fires for a tab and for a window.
- **Why abort, and at an action's answer too.** A read sent while a decision is on its way can reflect the store before it, and arrive after it. Aborting it when the answer lands discards exactly that one.

## Kept

**Why the server keeps it, on someone's own machine.** A browser keeps `localStorage` by origin, and `selfie ui` takes a port the system gives it each run, so a restart left every note in an origin nothing would open again. A server is always there for a local page, so it keeps them instead, in a database a restart of the server finds. It's in Selfie's home, and only this person's, so nobody else on the machine can read it or put words in what gets pasted to an agent, as anyone could in a shared temporary folder. It's beside the stores, not in one, since a store is what every process and every push reads, where none of this belongs.

**Why one store for every project.** It's what the cloud has: one origin, one `localStorage`, every project's pages and every branch's under it, apart only by their keys. Locally, a store per worktree's folder kept parallel worktrees apart by the file, with keys that named no project or branch, so anything that spans pull requests, which the cloud can do, couldn't be built or tried locally. With the same keys in one store, it works locally as it will in the cloud. A fixed port for every `selfie ui`, so a browser's own `localStorage` would do, would need one process routing to the rest, which is hidden state for a person to wonder about. A database file needs nothing running.

**Why the project's directory's name.** It's already the project's identity on this machine: every worktree and every clone of a repository, by SSH or HTTPS, opens the same directory, and one with no origin gets one by its Git directory, which its worktrees share. It's only `[a-z0-9-]`, so it fits a key, and it holds no path or credential. Two worktrees are never on one branch, since Git won't check a branch out twice, so the branch in a notes key keeps their notes apart as the folder used to.

**Why SQLite.** A person running `selfie` and an agent running `selfie ui <batch>` are two servers, and every project's are too, all writing one store, and a change made on a value that another write replaced in the meantime loses that write. A lock directory (#203) was left behind by a server that died holding it, and taking a stale one over raced (#217). Files can't do better: a filesystem has no compare-and-swap on one file, and reclaiming version names loses writes. A SQLite transaction holds the write lock from its read to its commit, the OS releases that lock when a process dies, and nothing is ever seen half written, on Windows, macOS, and Linux alike. `node:sqlite` needs nothing installed, and the CLI already opens `store.db` with it.

**Why a quota.** One store for everything grows with every project's notes, and every page's read of what changed sends it all, so it has a limit as a browser's does, and the same one, so what fits locally fits in the cloud. Forgetting is never refused, as a browser never refuses `removeItem`, so a full store can always be made smaller.

**Why the version.** A page reads every 2 seconds, and the store holds every project's keys, so sending them all each time would be the whole store, twice a second, for each page open. The version changes in the transaction that changes a value, so the same number is the same contents, and reading `user_version` is all a read costs while nothing changes.

**Why it used to be tables.** Notes were in `store.db`, with tables for handing them to a waiting agent, and for a folder's newest batch. Copying replaced the handing over (`docs/specs/feedback.rationale.md` → The shelf), and the newest batch is the newest on the folder's branch, so what's left is what a page wants back after a reload.

**Why a change is made again, never held whole.** A page's notes for a place are one key, so adding a note sends the whole list. A page whose first read failed has an empty list, and sending it with one note added would replace every note the server had for that place. A list the server refused, held whole over what each read brings, would do the same to whatever another tab added in the meantime, at the next change that's kept. Made again on each read, a change that isn't kept lands on what the server has, whatever that is. The store's transaction is between servers, on the value the page sent, so it doesn't make this any less needed.

**Why a change made twice is made once.** A change counts as not kept whenever its answer doesn't come, and a connection that drops after the server kept it, or an answer cut off, loses the answer of one that was kept. Made again on what the next read brings, it lands on a value that already has it, and adding a note there a second time would list it twice, and the next change kept would save the copy for the agent.

**Why the old files are moved.** Before the store, each worktree's pages kept a file in the project's directory, and its notes were under `selfie:notes:`, which named no project or branch. Starting there is the one moment the worktree's branch is known, so that's when its notes can be named as the page now names them. A worktree nobody starts again keeps its file until someone deletes it, a few kilobytes.

**Why notes are joined, and nothing unmoved is deleted.** Two files can name one notes key: two clones of a repository on the same branch share a scope, and an old file names no branch, so two worktrees first started on one branch after the upgrade both move theirs under it. Skipping a key the store had, and then deleting the file, lost the second's notes. Notes are joined as a page joins a change made again (Why a change made twice is made once), so the second's notes are added and none is listed twice. Another key with another value is the store's already, which a page may have set since, so it stays, and the file keeps it rather than lose it unsaid. The file keeps only that, so a note moved once and then removed on the page isn't moved again at the next start.

## Screens

**Acting on an answer where it was asked.** A first render can take minutes while it downloads the pinned browser, and accepting a crosscut in the cloud is several database requests, and the page stays live meanwhile, inviting someone to pick another story. An answer acted on wherever the page has gone since would take them from the story they picked to the first one, or, as moving on replaces the URL, from the list back to a story, with the list's place in history gone.

**Why the strip holds what's decided.** The way into a review is the `undecided` filter, and a strip of just what that lists would close up under someone's pointer on every approval, and never show progress. Holding every story that differs, squares turn green in place, and how far along the review is shows at a glance.

**Why the squares stay put.** With the story on screen always in the middle, a clicked square jumped out from under the pointer and every other one changed place at once, so nothing showed that the click had landed, or that the story that opened was the one clicked.

**Why deciding skips what's decided.** Accepting crosscuts approves stories all over the list, so what's left is scattered among them. Going to the next in the list landed on approved stories, one after another. It goes around the end because someone may start from any square, which leaves undecided ones behind them.

**Why a story reads as approved before its answer.** Until then its square stayed gray and it stayed in the `undecided` filter, for seconds in the cloud, as if the key had done nothing, and going around the end came back to it. Every story's list is read separately after the answer, so there it's held until that read is done too.

**Why the loudest story colors a pixel.** With 2,000 stories in 650 pixels, each pixel is about three. Coloring by most of them would hide one rejection among many approvals, and that one is what someone is looking for. This way green over a pixel always means nobody is needed there, at the cost of a large batch looking worse than it is.

**Why approving doesn't wait.** In the cloud a decision compares the batch twice, and reading one dormouse batch, which is one of those comparisons, took 0.8 to 3.7 seconds on 2026-12-15, so every approval held the next image back by seconds, while `j` showed it in under 40 ms, since it's loaded ahead. A decision that doesn't go through is rare, and by its answer someone is on another story, so it's said on every page, with the way back. Before, `a` pressed while one was on its way approved nothing, which was the same wait again for anyone deciding faster than the server.

**Repeated changes, in the browser.** A header that grew 15 rows made all 124 stories of one batch change, and each had to be looked at for whatever else was in it. Of 146 distinct hunks there, 28 were in at least 3 stories, the minimum then, and those accounted for all of 83 images. Whether accepting one should outlive a batch, or be something a team shares, is what **Scope: hunks** in `docs/specs/renders.md` is for. Nothing here narrows that, since a store only ever hears of an approval of a whole image.

**Why two stories.** A crosscut was first offered only at 3 stories, on the grounds that looking at 2 is about as quick as accepting one. But 2 stories with the same change, one after the other in the list, read as one change, and offering nothing looked like the page had missed it, which undermines trust in every crosscut it does offer.

**Saying what it couldn't look at.** Looking cost a request per pair's diff and two images each, so a batch of 143 changed stories made over 400 requests. Signed in to the cloud, each once asked the auth adapter who was asking, its rate limit refused some, and 34 stories were left out of every crosscut without a word while the progress bar said done (`docs/specs/access.md` → Who can do what). That's fixed at the server, and a batch's records are now one request, but a record the page works out still fetches two images, fitting fetches more, and anything that refuses a few in a burst would do the same, and a crosscut that's missing stories looks no different from one that isn't. A 404 or an image that won't decode is never tried again, since it won't change, but it's still counted.

**A pair's record, read or worked out.** A record is everything a page needs of a pair but its highlight: a list's stats, a story's hunks, and hunk keys. Reading one per pair was a request each, and a review's stats were by story and only on someone's own machine, so the cloud's list had none. Now a page reads every record it wants in one request, and works out only what's missing, with the same differ and `recordOf` as Node, so either is the same record.

- **Why one read for all of them.** What's asked for in the same turn of the page's event loop goes in one `derived/read`, which is how a list's records and the story on screen's come together. Looking for crosscuts asks for every pair at once for the same reason, though it works the differ through them one at a time.
- **Why a 404 counts as holding none.** A Worker from before records has no such route, and answers it as any unknown route, with `not-found`. A record is a cache of two images the page can fetch anyway, so `fetchDerived` answers that none are held, and the page works them all out. Any other refusal is a refusal, and is tried again like any request.
- **Why the local page writes back, and the cloud's doesn't.** `selfie ui`'s server never works one out (`docs/plans/diffs.md` → Decisions), so a pair no review exported, such as one an approval since made, would be worked out on every visit. Kept as the page sent it, the next page reads it, as it would one `selfie review` kept. In the cloud, keeping one would let anyone who can view a project write to it, so it waits for the access check to say who may (`docs/specs/access.md` → Who can do what). What's kept there comes from `selfie push`.
- **Why a list asks ahead.** On a story's page the list still wants every changed pair's stats, and with no records held that's the whole batch through the differ. Asked ahead, each waits behind whatever's on screen, so the story in front of someone has its stats and highlight first.
- **How long it takes.** Measured 2026-11-30 on an M-series Mac in Chromium, against `selfie ui` on a synthetic batch of 140 changed stories at 1280×1800, as PR #108's 143: 70 with one change, 26 each within a level of it, and 44 with a change of their own. From navigation to the batch page with every list row's stats and the crosscut offered, of 96 stories, 26 of which fit it, with the images in the browser's cache:

  | | Records held | No records held | Before, by diff and two images a pair |
  |---|---|---|---|
  | Requests for diffs or records | 1 read | 1 read, then 140 written back | 140 diffs |
  | Images decoded | 54, to fit stragglers | 54 on the page, and 280 in the Web Worker | About 190 for keys, and those 54 again |
  | Records in hand | 140 to 340 ms | 4.7 to 6.1 s | 3.1 to 5.2 s, keys in hand |
  | Crosscuts found | 0.86 to 1.05 s | 5.5 to 7.1 s | 3.8 to 6.0 s |

  Working out a record took about 35 to 43 ms a pair, one at a time in the one Web Worker. That's slower than before, which diffed in Node, four at a time, and decoded on the page, but locally it's once: the next visit reads the records the page wrote back, which were byte for byte the ones `selfie review` keeps for the same pairs. Fitting the 26 stragglers, from their decoded images on the page's thread, took the 0.6 to 0.9 s after the records, which was left there. On one story's page of that batch, its stats were on screen 0.2 to 0.3 s after navigating and its highlight by 0.3 s, held or not, so the mask isn't kept (`docs/plans/diffs.md` → Decisions).

**Why say what was approved earlier.** A merged pull request's commit reads as nothing differing, since its approvals are what it's compared with, which is right for what blocks it and hides what it did. It's found on the page, instead of on the batch that was approved, since that's where a link from a commit lands, and nothing else leads from a later commit to an earlier batch.

**Why say what changed since the base, approved or not.** Someone following a commit's status from GitHub wants to know what it changed. What's left to decide on is something else: it leaves out what was approved on an earlier commit, and takes in whatever its base never approved. A decision on a row goes to the batch's own row for the same image, since that's what the store decides on, and a row approved on another batch has nothing left to decide here.

**Why say what was inherited.** Otherwise each branch from a base with undecided changes asks about them as if it made them, and nobody can tell from the page that it changed nothing.

**Why raw hunks, and by pixels.** A group is only a choice of what to show together, and its box holds whatever's between its hunks, so the same change could group differently beside something else. Position isn't compared, since a band that closes up sits at a different height on each page. A hash and not pixels held in memory, since a whole page's change on each of 568 stories would hold gigabytes. SHA-256, since this approves images, and a weaker hash would let a crafted image pass as a change someone accepted.

**Why a key is over RGB.** A pair's keys must be the same whether Node made them from what `sharp` decodes or a browser from what a canvas does, so one can keep them for the other, so they're over bytes both have. Every image is opaque RGB (`docs/specs/store.md` → Image identity), and Node never has an alpha channel, so a browser drops the one a canvas gives. Keys from before were over RGBA, so a browser forgot which crosscuts it had accepted once, which takes back no approval. Web Crypto's SHA-256, the same function the store hashes images with, is in Node, browsers, and Workers.

**Why check a browser's decode.** A canvas can disagree with `sharp`: on a WebP that holds alpha its header says it hasn't (`docs/specs/store.rationale.md` → Image decoding), or when a browser adds noise to what a canvas reads back, against fingerprinting. Either would give keys that match no other browser's or Node's, and fit stragglers to pixels the image doesn't have. Hashing what was decoded, as the store does, proves it's the image. Measured 2026-11-30 on an M-series Mac, per image, reading back from a canvas, dropping alpha, and hashing: 1200×900 took 5 ms in Chromium and 8 ms in WebKit, 1200×2400 took 16 and 17 ms, and 2400×9898 took 136 and 167 ms. That's from one to two times what decoding the image took, and nearly all of it is reading back, since SHA-256 of a 1200×900 image took 1 ms. Each image a straggler is fitted from costs it on the page's own thread, and each a record is worked out or a diff is drawn from costs it in the differ's Web Worker. Chromium and WebKit both decoded every PNG measured to its hash.

**The diff, drawn in the browser.** A diff image from a server is of whatever pair was uploaded or diffed there, and costs a request and a cache for every pair, while the two images on screen are already the truth. So the page runs the differ on those, and a highlight is always of what's shown (`docs/plans/diffs.md`).

- **Why the Web Worker decodes, paints, and encodes too, and not only diffs.** Reading back a 2400×9898 image from a canvas took 136 ms in Chromium and 167 ms in WebKit, and painting it is a pass over every pixel, so doing either on the page would stop scrolling and keys for longer than diffing does. The page only decodes the PNG it gets back.
- **Why a PNG, and not the mask.** The diff layer is an `<img>`, like the layers either side of it, so it's scaled, smoothed, and kept exactly as the server's PNG was. In Chromium and WebKit, every fixture pair's PNG decoded to the same bytes as the one Node paints, and a screenshot of each of 152 stories differed from one taken before by no more than two screenshots of the same build differ by.
- **Why a strip at a time, and one pair at a time.** A 2400×9898 image is 71 MB as RGB and 95 MB on a canvas. Painting 1024 rows at a time keeps the painted RGB from being held whole beside the canvas, and one pair at a time keeps a page that asks for several, as moving quickly through stories does, from decoding them all at once. What's on screen is drawn before what's asked for ahead, as the next story is, and of each the newest first, since that's nearest where someone is. One asked for ahead joins what's on screen once someone moves to it, so moving quickly never leaves the story in front of them waiting on the next one's diff, which is up to a second on a tall pair. The last pair's images and mask are kept, about 166 MB for that pair, since redrawing a story with accepted crosscuts comes right after its own highlight, and otherwise decoded and diffed it all again. The golden is kept too, since explaining the hunks left again takes the redrawn golden's pixels.
- **Why the current image until it's drawn.** The images are what someone came to see, and a highlight is a hint on them, so nothing waits on it. Sizing the diff layer by the current image means it doesn't re-center a stacked view when the highlight lands.
- **How long it takes.** Measured 2026-11-30 on an M-series Mac, from asking the Web Worker to the highlight decoded and on screen, the median of the last three of four runs, after a first that was up to a third slower, with a new Web Worker and nothing cached, and with the pairs in turn, so none was the pair the Web Worker kept:

  | Pair | Chromium | WebKit |
  |---|---|---|
  | 1200×2400, two hunks recolored | 99 ms | 99 ms |
  | 2400×9898, two hunks recolored | 566 ms | 800 ms |
  | 2400×9898, rows below the heading moved down 30 px | 999 ms | 1,200 ms |

  On the tall fixture story's real page, 1200×2400, the highlight was on screen about 100 ms after the current image in Chromium, and about 140 ms after it in WebKit. In Node, the differ took 46 ms on the recolored 2400×9898 pair and 520 ms on the moved one, and painting from 46 to 200 ms, so most of the rest is decoding, checking, and encoding. Drawing the kept pair again, as a redraw with accepted crosscuts does, took 49 ms for 1200×2400 in both, and 215 ms in Chromium and 282 to 299 ms in WebKit for 2400×9898.

**Why bundle crosscuts that go together.** A home button added to a toolbar, in 7 stories of one batch, 2027-01, was two crosscuts: the icon it took the place of, and the address bar it pushed along, exactly 12 identical columns apart, which is the fewest the differ cuts at. Neither made sense alone, and no story was finished until both were accepted. Raising that minimum would join them, but would also join changes that only happen to be near, and a hunk that's in no crosscut is worse than two crosscuts. So they're joined only in what's offered, where every story agrees that they go together. Growing never merges two, since those are different pixels for the same place, and a bundle is different places.

**Why grow a crosscut, and not merge them.** One logo change on 143 stories, 2026-11, was 4 crosscuts by its pixels: 134 stories with it on the page, 4 under a dialog's backdrop, 4 in dark mode, and 1 under another dialog whose backdrop was a level off in one channel, `228,233,237` against `227,233,237`. That last story was too few to offer, and a person could see no difference. Comparing each straggler with the crosscuts of its size costs a comparison per pair, and the crosscuts are few, where comparing every group with every other is the square of how many there are. A comparison stops at the first pixel that's further off, which is usually the first row. Comparing to a crosscut's own pixels, and never to what's joined it, keeps a chain of near matches from drifting a level at a time. A crosscut's pixels are held to compare with, so a hunk past `MAX_FIT_AREA` groups only exactly, as a whole page's change on many stories would otherwise hold too much. Accepting still redraws each story from its own image, so the tolerance decides only what's grouped, and never what's approved.

**Why look on every page of a batch.** Someone who opens a story from a link, or from the list, should hear that its change is offered as a crosscut, and moving on once the last is accepted needs to know what's left wherever that happens. Reading records costs nothing more, since a list already asks for every changed pair's, but fitting stragglers decodes images, so it's done once per batch, and only the batch's page draws again for each percent.

**Why move on by itself.** On #108, one crosscut was in 33 of 34 changed stories. Accepting it left a line saying it was accepted, and nothing to say one story was left or which, so the way on was a button three sections down. Going through crosscuts and then stories is one review, and stopping between them read as being done.

**Why whole images to go through a crosscut's stories.** A crosscut's pixels are the same in every story by definition, so its crop can't tell one from another. What can be wrong is where it landed and what's around it, as when a change that's right on most pages is on top of something on one. Only one is open at a time, since 28 pairs of whole images would be a very long page.

**Why it needs no second search for hunks.** Everything outside a hunk matches, which is what makes hunks correct at all, so with some redrawn, what's different is exactly where the rest are. What each of those is can change, though: a button that moved sideways is two hunks, one that lost it and one that gained it, both `moved`, and redrawing only one leaves the other a plain change against a golden with no button, or a second button. So the hunks left are explained again against the redrawn golden, which also gives their counts, bounding box, and diff image. `cli/test/crosscuts.test.ts` shows it on the real differ, by comparing again for every combination. Where the hunks are was also compared pixel by pixel in a browser, on all 83 of that batch's finished images, through canvas and PNG.

- **Why moves and spacing are a filter, not a pass.** On one real layout shift, 59 of 134 stories had nothing else in them. Looking through them one at a time is the cost the label should save, and `kind` must not decide for anyone (`cli.rationale.md`), so the filter lets a person see just those, glance over the thumbnails, and approve what's shown.
- **Why a list even for one hunk.** A whole-image approval is the case of one hunk, so the screen shouldn't have two shapes, and a person learns one way of looking.
- **Why a flip holds the hunk still.** Once something above a hunk has changed height, the hunk is at a different place in each image, and a flip shows the page jump and nothing about the hunk. The 9-slice already knows which boxes correspond, so the scroll follows them. It's only while looking at a hunk, since flipping with none costs no scroll.
- **Why stacking recenters.** A real change in the end-to-end Storybook, 278 pixels at the two ends of a 1186×30 box, showed nothing at all at the box's center at 8×. The first changed pixel always shows one.
- **Why `firstChanged` is in `PixelDiff`.** The diff loop already visits every pixel, and only the server has the pixels at no extra cost. It adds one field to `selfie review`'s document.
- **Why fit is a zoom with one image.** There's nothing to set beside it, so "side by side" and "stacked" would name things that don't exist, but seeing the whole page at once is still the first thing wanted, so that view stays and is named for what it does. It's the same state as side by side, so going on to a changed story finds it as it was.
- **Why two kinds of size.** 1× was one CSS pixel at first, so that an image wouldn't be half the width on some screens and not others. Actual size now gives that consistent size, and a person looking for one wrong pixel needs to know what a pixel on their screen is, which only device pixels can say. A 1× image on a 2× display is half its actual width at 1×, and that's the point of choosing it.
- **Why the layers stay stacked.** A reviewer finding a 1 px change flips between two images and watches for what moves, which only works with no shift and no flash. Each layer's key is its name and URL, so moving to another story can't show the last story's image while its own loads, which could otherwise get the wrong image approved.
- **Why thumbnails, given they cost a read each.** They're lazy, and 30 load on opening a 512 row list. They let someone scan for the one that's different, which pixel counts don't.

**Live stories.** Closed by default since a page per side is a lot to load for what most reviews don't need. They lay out at the rendered viewport and scale to fit, since a story laid out at half the width could look nothing like its image. Each side has its own size, since a story can declare one at one commit and not the other. A batch's own are a map of the few stories with a size of their own, beside the one size, since nearly every row would hold the same thing. A reference's are on its row, since each row's reference can be from another batch. They aren't frozen, as a render is, so they can differ from an image without anything being wrong, which the screen says. Each story gets a new frame, since moving one frame along would add to the browser's history, and Back would walk through stories in it.

**A story taking the keyboard.** Measured on Dormouse's terminal story, 2026-11: it focuses itself as it loads, so every key on the page went into the story, and pressing `m` did nothing. The page can't tell a story not to, so it takes focus back, unless the pointer is over the frame, which is what a click there means.

**Storybook's own icons in the list.** Everything else here is Primer and Octicons, but this list is a picture of Storybook's sidebar, so it uses what that does: `@storybook/icons` (MIT), with the colors its sidebar was measured using, 2026-11. An approximation looked close, and still wasn't the thing people recognize.

**`/` is every story.** It used to go to the newest batch at HEAD, or stop at "No batches yet", which is where a first batch landed, with nothing to do there. A story is there to look at before any batch exists, so that's the place to start, and a batch is a step reached from it.

**A checklist, not an error from `selfie`.** A person's first `selfie` in a repository usually has no built Storybook. Stopping with an error leaves them with a sentence to act on and no page, and then they have to start it again. Each line is only ever a fact the server can read, so the same list explains a new commit with nothing rendered at it, and there's no "first batch" to remember. A built Storybook that isn't ignored by Git is worth naming: it marks every render as uncommitted, and was found by trying this on a new repository.

**What "clean" can mean.** A built Storybook may not have been made by Selfie, so nothing records what it came from. Comparing its time with when HEAD last moved, from the reflog, catches a commit or checkout since it was built, which the commit's own time wouldn't for moving to an older commit. It can't catch changes that were there during a build and then reverted, which is why it's a time and not a guarantee.

**A rename is only said.** Storybook gives a story its ID from its title and name, so moving one reads as one removed and one added. An identical image is good evidence and not proof, so it changes what a person reads and not what's recorded: the image still needs approving under its new name, and the old name's removal does too. A rename that also changed pixels reads as an added and a removed, since no comparison is made across names.

**A sidebar, as in Storybook.** With the list as a page of its own, moving between stories meant going back to it, and a person who knows Storybook looks left for them. It takes the table's columns with it, so a row says only a story's state and any caveat, and a story's page says the rest.

**Every story, on the same page.** Separate pages for renders and for a live Storybook would be two products to learn, and every feature would need building twice. So the list merges what's been rendered, and a story's page is simply its batch's. It reads batches newest first and stops once each story has an answer, since each costs a comparison. If a story's never been rendered, that's every batch at the commit, which is the cost to watch.

**Rendering here.** Most iterating is on one story, and 1.7 s was measured for one story of Dormouse's 568 in the pinned container, 2026-11, so asking from the page is about as quick as looking away. It doesn't build, so an agent or person rebuilds, and what's rendered is whatever is hosted. A filtered batch can't say what's been removed, so Render the rest can't either, once it's a subset: only a whole batch from a clean build can. Every story at once is the one case worth treating as a whole batch.

- **Why a render's rate starts at its first story.** What comes before it happens once, and a first render's image download can take minutes, so a rate that counted those would stay too slow for the whole render. A real render of 139 stories had 0.7 s before its first story with the image already there, and took about 30 s after it.
- **Why no estimate for 3 seconds.** Up to 6 stories start at once, so at first either none has finished or several have together, and a rate from that says little about the rest.
- **Why the batch being saved is said.** An estimate of `0:00 left` would stay on screen for as long as storing takes, which was about 6 s of a 36 s render of 139 stories, and would read as stuck.

## Keyboard

- **Why ignore repeats.** With `a` moving on to the next story, a held key would approve one image every few milliseconds. `j` and `k` lose little by it.
- **Why no arrow keys.** They scroll the stacked viewport, which is how it pans from the keyboard.

## Stories

**What reviewing itself found, the first time.** 59 stories in about 8 s, and two renders matched on all 59. A change to the batch screen's list and headings flagged exactly the 18 batch screen stories and left the other 41 unchanged, and 5 of the 18 were `size-differs`, because a heading or row moving changed the page's height. The stories first showed dark mode broken, which was the preview missing what `ui/index.html` sets, and not the app: a stable image isn't a correct one, so look at them.

**Waiting for `data-pending`.** Selfie's renderer waits for Storybook to say a story has rendered and played, then for the network to be quiet, for images, and for fonts. A diff drawn in a Web Worker after that is none of these, so a screenshot could be taken before or after it lands. Storybook's `afterEach` runs after it says the story's done, which is what the renderer waits for, so the wait is in `mount`, which every story goes through before its play function, and which a project's preview may replace.

**Whole pages in a frame.** A page with its own stylesheet and scripts can't be a component under the app's shell, and Storybook's own page is its root's `index.html`, so each is a document of its own in a frame. The renderer waits for a frame's images too, but only after the play function, which is too late: the frame's height is measured from the page, so the play function waits for its images, lazy ones included, and fonts first. The frame starts at the viewport's height because the site sizes things in `vh`: grown first, a `min-height: 100vh` page would lay out as tall as the frame. Root-absolute paths in `welcome.html` and `404.html` are why the site is at Storybook's root and not under a folder.

## Accessibility

axe-core 4.10.3 was run on the no batches, no commits, batch, filtered batch, accept, side by side, stacked, and shortcuts screens in a real browser. It found one issue, a link in text told apart only by color. Primer's `inline` underlines one only under `data-a11y-link-underlines="true"`, so `ui/index.html` sets that on the body. Primer's own components passed.

**A render's progress.** A live region is read whenever it changes, so one around text that ticks every second would talk over itself and everything else. Primer's `Banner` isn't a live region, so the ticking text is there to read on request, and a hidden status says it's started, and then says the same text as it stands every 30 seconds. It's always on the page, since a status is only announced when what's in it changes.

## Scale

Measured in headless Chromium through Playwright on a Mac, on a copy of the end-to-end store, against a batch of 541 stories with 512 listed, all added, and its batch directory pruned:

| What | Measured |
|---|---|
| Opening the batch, to the table on screen | 130 ms |
| Elements on the page | 10,941 |
| Image requests before scrolling | 29 |
| Image requests after scrolling 9,000 px | 136 |
| A keystroke in the filter, to the next frame | 14 to 25 ms |
| 10 presses of `j` | 67 ms |
| Approve 512 at once, to the words on screen changing | 367 ms |

Comparing before and after the reduction in comparisons, each from the same copy of the store and median of several, with SQL requests counted at the adapter, one of which is one D1 request:

| What | Before | After |
|---|---|---|
| The server's work for approving one | 11 requests, 4 comparisons, 32 ms | 6 requests, 2 comparisons, 26 ms |
| The server's work for bulk approving 512 | 11 requests, 4 comparisons, 36 ms | 6 requests, 2 comparisons, 28 ms |
| One approve-and-next, with a first diff | 15 requests | 10 requests |
| Opening `/` with a batch to open | 2 requests, 36 ms | 1 request, 5 ms |
| Approving one, in a browser, to the next story on screen | 68 ms | 66 ms |
| Bulk approving 512, in a browser, to the screen recomputed | 324 ms | 322 ms |
| Regaining focus | 2 reads | 1 read |

So locally these change what a request costs a hosted store, not what a reviewer feels: SQLite is a few milliseconds, and the rest of a decision's time is Git, and React rendering.

- **Why no virtualized list.** These numbers leave nothing for one to fix, and a real table keeps find-in-page and screen readers working. It's worth revisiting at far more than 541 rows.
- **Why no `content-visibility` on rows.** Primer's table makes each row a subgrid, and containment breaks that: in a browser, with it on `tbody tr`, every cell of every row collapsed to the first column's left edge, at 24 px. Focus return and `j` and `k` still worked, and it saved about 50 ms of main-thread time on opening 512 rows, which isn't a reason to take a table apart.

