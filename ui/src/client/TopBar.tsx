// The top bar, on every page: what's being looked at, and what to do about it. A screen knows both, so it fills them in.
import { CheckCircleFillIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, GitBranchIcon, GitPullRequestIcon, StopIcon, XIcon } from "@primer/octicons-react";
import { Heading, IconButton, Link } from "@primer/react";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import logo from "../../../branding/logo-icon.svg";
import type { BatchContext, BatchView, ListedStory, OpenPullRequest, RenderBatch, RenderState, StoriesView } from "../shared/api.ts";
import type { StoryNavigation } from "./filter.ts";
import { useRejected } from "./rejected.ts";
import { AppLink, followLink, go, navigate, storiesPath } from "./router.tsx";
import { BUTTON, LEAST_SQUARES, lineOf, SQUARE, SQUARE_GAP, standingOf, windowAround, windowKeeping, type Standing } from "./strip.ts";
import { Sha, StateMark } from "./words.tsx";

interface Slots {
  readonly facts: HTMLElement | null;
  readonly actions: HTMLElement | null;
}
const SlotsContext = createContext<Slots>({ facts: null, actions: null });

/** The bar, over the page that fills it. */
export function TopBar({ children }: { readonly children: ReactNode }) {
  const [facts, setFacts] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ facts, actions }), [facts, actions]);
  return (
    <SlotsContext.Provider value={slots}>
      <header className="selfie-header">
        <Heading as="h1" className="selfie-brand">
          <AppLink href={storiesPath()} muted aria-label="Selfie: every story" title="Every story">
            <img src={logo} width={28} height={28} alt="" />
            <span className="selfie-brand-word">Selfie</span>
          </AppLink>
        </Heading>
        <div className="selfie-bar-facts" ref={setFacts} />
        <div className="selfie-bar-actions" ref={setActions} />
      </header>
      {children}
    </SlotsContext.Provider>
  );
}

/** Puts this in the top bar for as long as the screen that says it is up. */
export function InTopBar({ slot, children }: { readonly slot: keyof Slots; readonly children: ReactNode }) {
  const target = useContext(SlotsContext)[slot];
  return target === null ? null : createPortal(children, target);
}

/** What's being looked at: the pull request, or where none is known, the branch. */
export function Subject({ pullRequest, branch }: { readonly pullRequest: OpenPullRequest | null; readonly branch: string | null }) {
  if (pullRequest === null) {
    return (
      <span className="selfie-bar-subject">
        <GitBranchIcon />
        <strong title={branch ?? undefined}>{branch ?? "No branch"}</strong>
      </span>
    );
  }
  const { url, number, title } = pullRequest;
  return (
    <Link muted className="selfie-bar-subject" href={url} title={`#${number} ${title}, on GitHub`}>
      <GitPullRequestIcon />
      <strong>{title}</strong>
      <span className="selfie-muted">#{number}</span>
    </Link>
  );
}

/** The two sides of a batch's comparison: its commit, and what its history has approved, or a base if that's what's shown. */
export function Compared({ batch, context, base }: { readonly batch: Pick<RenderBatch, "gitSha" | "branch" | "dirty">; readonly context: BatchContext | null; readonly base?: Pick<RenderBatch, "gitSha" | "branch"> | undefined }) {
  const head = context?.head === batch.gitSha ? ", which is HEAD" : "";
  const against = base === undefined ? "what its history has approved" : `what ${base.branch} rendered at ${base.gitSha}, approved or not`;
  return (
    <span className="selfie-bar-detail" title={`The images of ${batch.gitSha}${head}${batch.dirty ? ", with uncommitted changes" : ""}, compared with ${against}`}>
      {context?.pullRequest != null && batch.branch !== null && (
        <>
          <code>{batch.branch}</code> at{" "}
        </>
      )}
      <Sha sha={batch.gitSha} />
      {batch.dirty && " + uncommitted"} vs{" "}
      {base === undefined ? (
        "approved"
      ) : (
        <>
          <code>{base.branch}</code> at <Sha sha={base.gitSha} />
        </>
      )}
    </span>
  );
}

/** The hosted Storybook, on every story and each one's page: its commit and branch, and whether it's clean. */
export function StorybookFacts({ view }: { readonly view: Pick<StoriesView, "head" | "branch" | "storybookUrl" | "setup"> }) {
  return <span className="selfie-bar-detail">{storybookSays(view)}</span>;
}

function storybookSays({ head, branch, storybookUrl, setup }: Parameters<typeof StorybookFacts>[0]["view"]): ReactNode {
  if (head === null) return branch === null ? <>No commits yet</> : <>No commits yet on <code>{branch}</code></>;
  const at = (
    <>
      <Sha sha={head} />
      {branch === null ? ", HEAD" : <>, HEAD of <code>{branch}</code></>}
    </>
  );
  if (storybookUrl === null) return <>No built Storybook for {at}</>;
  if (setup?.staleBuild) return <>Built Storybook may be out of date for {at}</>;
  return (
    <>
      Built Storybook {setup?.builtBeforeHead === true ? "from before" : "for"} {at}
      {(setup?.uncommitted.length ?? 0) > 0 && ", with uncommitted changes"}
    </>
  );
}

const DIFFERING = ["changed", "added", "removed", "failed"] as const satisfies readonly RenderState[];

/** How many stories differ, by how. */
export function Totals({ counts }: { readonly counts: BatchView["counts"] }) {
  return (
    <span className="selfie-bar-totals">
      {DIFFERING.map((state) =>
        counts[state] === 0 ? null : (
          <span key={state}>
            <StateMark state={state} /> {counts[state].toLocaleString()}
          </span>
        ),
      )}
    </span>
  );
}

/** How much of a batch still waits on someone, leaving out what's rejected, which waits on the agent. */
export function Left({ view, undecided }: { readonly view: Pick<BatchView, "counts" | "blockers">; readonly undecided: number }) {
  if (undecided > 0) return <span className="selfie-bar-left">{undecided.toLocaleString()} undecided</span>;
  if (view.blockers.length > 0) return <span className="selfie-bar-left">None undecided</span>;
  return (
    <span className="selfie-bar-left" data-done>
      <CheckCircleFillIcon /> {DIFFERING.every((state) => view.counts[state] === 0) ? "Nothing differs" : "All approved"}
    </span>
  );
}

const STANDING_WORDS: Readonly<Record<Standing, string>> = { undecided: "undecided", approved: "approved", rejected: "rejected", failed: "can't be approved until it's fixed", none: "no decision needed" };
const STANDING_ICONS: Readonly<Record<Standing, ReactNode>> = { undecided: null, approved: <CheckIcon size={12} />, rejected: <XIcon size={12} />, failed: <StopIcon size={12} />, none: null };

/** How each is drawn on a line. Each has a height of its own, so none is told from another by color alone. */
const ON_THE_LINE: Readonly<Record<Standing, { readonly color: string; readonly height: number }>> = {
  none: { color: "var(--borderColor-muted)", height: 1 },
  undecided: { color: "var(--borderColor-emphasis)", height: 2 },
  approved: { color: "var(--bgColor-success-emphasis)", height: 4 },
  failed: { color: "var(--bgColor-neutral-emphasis)", height: 7 },
  rejected: { color: "var(--bgColor-danger-emphasis)", height: 10 },
};

/** A line's drawing, as a background for each standing on it. */
function drawn(standings: readonly Standing[], width: number): string {
  const runs = lineOf(standings, width);
  return Object.entries(ON_THE_LINE)
    .flatMap(([standing, { color, height }]) => {
      const stops = runs.filter((run) => run.standing === standing).map(({ from, to }) => `transparent ${from}px, ${color} ${from}px ${to}px, transparent ${to}px`);
      return stops.length === 0 ? [] : `linear-gradient(to right, ${stops.join(", ")}) 0 50% / 100% ${height}px no-repeat`;
    })
    .join(", ");
}

interface SequenceProps {
  /** Every story in the list, whatever it's narrowed to, in its order. */
  readonly stories: readonly ListedStory[];
  readonly at: number;
  readonly hrefOf: (story: string) => string;
  readonly navigation: Pick<StoryNavigation, "previous" | "next">;
}

function Step({ to, href }: { readonly to: "previous" | "next"; readonly href: string | null }) {
  const [icon, label, key] = to === "previous" ? ([ChevronLeftIcon, "Previous story", "k"] as const) : ([ChevronRightIcon, "Next story", "j"] as const);
  return <IconButton variant="invisible" size="small" icon={icon} aria-label={label} keybindingHint={key} disabled={href === null} onClick={() => go(href)} />;
}

const PITCH = SQUARE + SQUARE_GAP;

/** How the squares slide, and with them the mark on the line, in `styles.css`. */
const SLIDE = { duration: 250, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };

/** Slides the squares from where they were to where they are, so it's seen which way they went, and how far. Null is before they're anywhere. */
function useSlide(start: number | null, count: number) {
  const track = useRef<HTMLSpanElement>(null);
  const was = useRef(start);
  const sliding = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = start;
    if (before === null || start === null || before === start || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // From wherever a slide still going has got to, and from no further than there are squares drawn to slide past.
    const going = parseFloat(getComputedStyle(track.current!).translate) || 0;
    const from = Math.max(-count, Math.min(count, start - before + going / PITCH)) * PITCH;
    sliding.current?.cancel();
    sliding.current = track.current!.animate([{ translate: `${from}px` }, { translate: "0px" }], SLIDE);
  }, [start, count]);
  return track;
}

/**
 * Keeps a press on a square from focusing it, since Primer takes the outline and shadow off what a pointer focused, and
 * those say which square is selected. Focus leaves wherever it was, as any press elsewhere has it, so the page's keys work.
 */
function pressUnfocused(event: MouseEvent): void {
  event.preventDefault();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

/**
 * A square for every story if there's room, or else a line over all of them, with the squares around this one under it.
 * All but the buttons is for a pointer only: the list beside the page has the same stories, in words, for a keyboard and a screen reader.
 */
function Sequence({ stories, at, hrefOf, navigation: { previous, next } }: SequenceProps) {
  const rejected = useRejected();
  const standings = useMemo(() => stories.map(({ story, render }) => standingOf(story, render, rejected)), [stories, rejected]);
  const strip = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const row = strip.current!;
    const measure = () => setWidth(row.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  const total = stories.length;
  const room = Math.max(0, width - 2 * BUTTON);
  const fits = total * PITCH <= room;
  const line = useMemo(() => (fits ? null : drawn(standings, width)), [fits, standings, width]);
  const count = Math.min(total, Math.max(LEAST_SQUARES, Math.floor(room / PITCH)));
  // Held from story to story, once there's a width to say how many fit.
  const [held, setHeld] = useState<number | null>(null);
  const start = held === null ? windowAround(at, count, total) : windowKeeping(held, at, count, total);
  if (width > 0 && held !== start) setHeld(start);
  const track = useSlide(width > 0 ? start : null, count);
  // As many again on each side, out of sight, for a slide to bring in.
  const first = Math.max(0, start - count);
  // What the pointer is on, and how far along the strip, until the page goes to another story, which may slide the squares.
  const [pointed, setPointed] = useState<{ readonly index: number; readonly x: number; readonly from: number } | null>(null);
  const point = (event: MouseEvent<HTMLElement>, index: number, x: number) => {
    // A browser says the pointer moved when what's under it did, as in a slide.
    if (event.movementX === 0 && event.movementY === 0) return;
    if (pointed?.index !== index || pointed.x !== x || pointed.from !== at) setPointed({ index, x, from: at });
  };
  const middleOf = (square: HTMLElement) => {
    const { left, width: wide } = square.getBoundingClientRect();
    return Math.round(left + wide / 2 - strip.current!.getBoundingClientRect().left);
  };
  const unpoint = () => setPointed(null);
  const under = (event: MouseEvent<HTMLElement>) => {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
    return Math.min(total - 1, Math.max(0, Math.floor((x / width) * total)));
  };
  const lens = Math.max(6, Math.round((width * count) / total));
  return (
    <span className="selfie-strip-sequence" ref={strip} data-fits={fits || undefined}>
      {width > 0 && line !== null && (
        <span className="selfie-strip-line" aria-hidden style={{ width, background: line }} onClick={(event) => navigate(hrefOf(stories[under(event)]!.story))} onMouseMove={(event) => point(event, under(event), Math.round(((under(event) + 0.5) / total) * width))} onMouseLeave={unpoint}>
          <span className="selfie-strip-lens" style={{ width: lens, translate: `${Math.round(((width - lens) * start) / (total - count))}px` }} />
        </span>
      )}
      <span className="selfie-strip-row">
        <Step to="previous" href={previous} />
        <span className="selfie-strip-squares" aria-hidden onMouseDown={pressUnfocused} onMouseLeave={unpoint} style={{ width: Math.max(0, count * PITCH - SQUARE_GAP) }}>
          <span ref={track} className="selfie-strip-track" style={{ marginLeft: (first - start) * PITCH }}>
            {(width > 0 ? stories.slice(first, start + 2 * count) : []).map(({ story }, index) => (
              <a key={story} tabIndex={-1} href={hrefOf(story)} data-standing={standings[first + index]} aria-current={first + index === at ? "page" : undefined} onMouseMove={(event) => point(event, first + index, middleOf(event.currentTarget))} onClick={(event) => followLink(event, hrefOf(story))}>
                {STANDING_ICONS[standings[first + index]!]}
              </a>
            ))}
          </span>
        </span>
        <Step to="next" href={next} />
      </span>
      {pointed !== null && pointed.from === at && pointed.index < total && (
        <span className="selfie-strip-label" aria-hidden style={{ "--at": `${pointed.x}px`, "--strip": `${width}px` } as CSSProperties}>
          <strong>{stories[pointed.index]!.story}</strong>
          <span className="selfie-muted">
            {stories[pointed.index]!.render?.state ?? "not rendered"}, {STANDING_WORDS[standings[pointed.index]!]}
          </span>
        </span>
      )}
    </span>
  );
}

/** The strip's sizes, for `styles.css`. */
const STRIP_SIZES = { "--square": `${SQUARE}px`, "--square-gap": `${SQUARE_GAP}px`, "--strip-button": `${BUTTON}px`, "--strip-slide": `${SLIDE.duration}ms ${SLIDE.easing}` } as CSSProperties;

/** On a story: what's being looked at, and the way through the stories it's one of. */
export function StoryBar({
  subject,
  compared,
  left,
  stories,
  story,
  hrefOf,
  navigation,
}: {
  readonly subject: ReactNode;
  readonly compared: ReactNode;
  readonly left?: ReactNode;
  readonly stories: readonly ListedStory[];
  readonly story: string;
  readonly hrefOf: (story: string) => string;
  readonly navigation: Pick<StoryNavigation, "previous" | "next" | "list">;
}) {
  const at = stories.findIndex((entry) => entry.story === story);
  return (
    <InTopBar slot="facts">
      <div className="selfie-bar-stack">
        {subject}
        <span className="selfie-bar-under">{compared}</span>
      </div>
      <div className="selfie-strip" style={STRIP_SIZES}>
        <Sequence stories={stories} at={at} hrefOf={hrefOf} navigation={navigation} />
        <span className="selfie-bar-under">
          <Heading as="h2" className="selfie-bar-story" title={story}>
            {story}
          </Heading>
          <AppLink muted href={navigation.list} title="Up to the list (U)">
            {at === -1 ? `Not one of these ${stories.length.toLocaleString()}` : `${(at + 1).toLocaleString()} of ${stories.length.toLocaleString()}`}
          </AppLink>
          {left}
        </span>
      </div>
    </InTopBar>
  );
}
