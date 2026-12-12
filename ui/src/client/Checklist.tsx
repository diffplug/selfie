// Where this commit and its Storybook stand, on the way to a render, on the page people land on.
import { AlertFillIcon, CheckCircleFillIcon, CircleIcon } from "@primer/octicons-react";
import { Banner, Button, Stack, Text } from "@primer/react";
import { useEffect, type ReactNode } from "react";
import type { StoriesView, StorySetup } from "../shared/api.ts";
import type { RenderingState } from "./hooks.ts";
import { plural } from "../shared/plural.ts";
import { anyStoryPath, AppLink, navigate, batchPath } from "./router.tsx";
import { Sha, shortSha } from "./words.tsx";

const MOVES_ON = "this page moves on by itself";

/** A row of a `selfie-checklist`: its icon, which has to say in words what it means, and then what it says. */
export function ChecklistRow({ icon, title, strong, muted = false, children }: { icon: ReactNode; title: ReactNode; strong: boolean; muted?: boolean; children?: ReactNode }) {
  return (
    <li className="selfie-checklist-item">
      {icon}
      <Stack gap="condensed">
        <Text className={muted ? "selfie-muted" : undefined} weight={strong ? "semibold" : "normal"}>
          {title}
        </Text>
        {children}
      </Stack>
    </li>
  );
}

function Item({ mark, title, children }: { mark: "done" | "warn" | "todo" | "later"; title: ReactNode; children?: ReactNode }) {
  const icon =
    mark === "done" ? (
      <CheckCircleFillIcon className="selfie-checklist-done" aria-label="Done" />
    ) : mark === "warn" ? (
      <AlertFillIcon className="selfie-checklist-warn" aria-label="Look at this" />
    ) : (
      <CircleIcon className={mark === "later" ? "selfie-muted" : undefined} aria-label="Not yet" />
    );
  return (
    <ChecklistRow icon={icon} title={title} strong={mark === "todo" || mark === "warn"} muted={mark === "later"}>
      {children}
    </ChecklistRow>
  );
}

function NoBuiltStorybook({ setup: { storybookDir, buildCommand } }: { setup: StorySetup }) {
  return (
    <Stack gap="condensed">
      <Text as="p">
        Selfie shows and renders stories from a built Storybook, and there isn't one at <code>{storybookDir}</code>.
      </Text>
      <Text as="p">
        This project builds it with <code>{buildCommand}</code>. Run that, and {MOVES_ON}.
      </Text>
      <Text as="p" className="selfie-muted">
        If it builds somewhere else, set <code>storybookDir</code> in <code>selfie.config.json</code>, and start <code>selfie</code> again.
      </Text>
    </Stack>
  );
}

function Uncommitted({ head, setup: { uncommitted, storybookDir } }: { head: string; setup: StorySetup }) {
  const named = uncommitted.slice(0, 3);
  const others = uncommitted.length - named.length;
  return (
    <Banner
      variant="warning"
      title="There are uncommitted changes"
      description={
        <>
          {named.map((file, at) => (
            <span key={file}>
              {at > 0 && ", "}
              <code>{file}</code>
            </span>
          ))}
          {others > 0 && ` and ${others.toLocaleString()} more`}. Selfie marks renders made with uncommitted changes. Approvals still count from <code>{shortSha(head)}</code>, even if the images include those changes.
          {uncommitted.some((file) => file.startsWith(`${storybookDir}/`)) && (
            <>
              {" "}
              Your built Storybook is one of them: add <code>{storybookDir}</code> to <code>.gitignore</code>.
            </>
          )}
        </>
      }
    />
  );
}

export function StaleBuild({ setup }: { setup: StorySetup }) {
  return (
    <Banner
      variant="warning"
      title="Rebuild before rendering"
      description={
        <>
          The checkout changed since this Storybook was built. Run <code>{setup.buildCommand}</code> in another terminal.
          If the existing build is still current, restart Selfie with <code>selfie --no-build</code>.
        </>
      }
    />
  );
}

function StorybookItem({ view, setup }: { view: StoriesView; setup: StorySetup | null }) {
  const count = plural(view.stories.length, "story", "stories");
  if (view.storybookUrl === null) return <Item mark="todo" title="No built Storybook">{setup !== null && <NoBuiltStorybook setup={setup} />}</Item>;
  if (view.stories.length === 0) {
    return (
      <Item mark="todo" title="Built Storybook with no stories">
        {setup !== null && (
          <Text as="p">
            Write a story in a <code>.stories</code> file and build it again with <code>{setup.buildCommand}</code>, and {MOVES_ON}.
          </Text>
        )}
      </Item>
    );
  }
  if (setup === null || view.head === null) return <Item mark="done" title={`Built Storybook with ${count}`} />;
  const { builtBeforeHead, uncommitted } = setup;
  if (setup.staleBuild) {
    return (
      <Item mark="warn" title={`Built Storybook may be out of date, with ${count}`}>
        <StaleBuild setup={setup} />
        {uncommitted.length > 0 && <Uncommitted head={view.head} setup={setup} />}
      </Item>
    );
  }
  if (!builtBeforeHead && uncommitted.length === 0) return <Item mark="done" title={`Built Storybook on a clean checkout with ${count}`} />;
  const whatsOff = [builtBeforeHead && "from before this commit", uncommitted.length > 0 && "on a checkout with uncommitted changes"].filter(Boolean).join(", ");
  return (
    <Item mark="warn" title={`Built Storybook ${whatsOff}, with ${count}`}>
      {builtBeforeHead && (
        <Text as="p">
          Build it again with <code>{setup.buildCommand}</code>, and {MOVES_ON}. A render now would show the older build.
        </Text>
      )}
      {uncommitted.length > 0 && <Uncommitted head={view.head} setup={setup} />}
    </Item>
  );
}

function RendersItem({ view, setup, renders }: { view: StoriesView; setup: StorySetup | null; renders: RenderingState }) {
  const rendered = view.stories.filter((entry) => entry.render !== null).length;
  // A render missing or known to be out of date, which is what's left to fan out to.
  const rest = view.stories.filter(({ render }) => render === null || render.fromHostedStorybook === false);
  const first = view.stories[0];
  const stale = view.stories.filter(({ render }) => render?.fromHostedStorybook === false).length;
  if (first === undefined || view.head === null) return <Item mark="later" title="No renders yet" />;
  // A render can take minutes, so someone may have opened another page while it ran, and that one stays.
  const renderFirst = async () => {
    const asked = window.location.pathname;
    if ((await renders.render([first.story])) !== null && window.location.pathname === asked) navigate(anyStoryPath(first.story));
  };
  // The rest alone records a filtered batch, and this records a whole one.
  const renderAll = (
    <Button disabled={renders.rendering > 0} onClick={() => void renders.render(view.stories.map(({ story }) => story))}>
      Render all {view.stories.length.toLocaleString()}
    </Button>
  );
  if (rendered === 0) {
    if (setup?.staleBuild) return <Item mark="later" title="No renders yet" />;
    return (
      <Item mark="todo" title="No renders yet">
        <Text as="p">
          Rendering a story keeps its image with this commit, so there's something to write a note on, and to compare your next change with. It approves nothing.{" "}
          {setup?.usesDocker === false ? "It renders in this machine's browser." : "It renders in a pinned browser in Docker, and the first render downloads that, which can take a few minutes."}
        </Text>
        {renders.can ? (
          <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
            <Button variant="primary" disabled={renders.rendering > 0} onClick={() => void renderFirst()}>
              Render {[...(first.title === "" ? [] : first.title.split("/")), first.name].join(" / ")}
            </Button>
            {renderAll}
            <Text className="selfie-muted">Or pick a story, and look at it running first.</Text>
          </Stack>
        ) : (
          <Text as="p">
            <code>selfie render</code> renders them all.
          </Text>
        )}
      </Item>
    );
  }
  return (
    <Item
      mark={rest.length === 0 ? "done" : "todo"}
      title={`${rendered.toLocaleString()} of ${plural(view.stories.length, "story", "stories")} rendered${stale > 0 ? `, ${stale.toLocaleString()} from another built Storybook` : ""}`}
    >
      <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
        {renders.can && rest.length > 0 && (
          <Button variant="primary" disabled={renders.rendering > 0} onClick={() => void renders.render(rest.map(({ story }) => story))}>
            {`Render the rest (${rest.length.toLocaleString()})`}
          </Button>
        )}
        {renders.can && renderAll}
        {view.newestBatchId !== null && <AppLink href={batchPath(view.newestBatchId)}>Review the newest batch</AppLink>}
      </Stack>
    </Item>
  );
}

export function Checklist({ view, renders, recheck }: { view: StoriesView; renders: RenderingState; recheck: () => void }) {
  const { head, branch, setup } = view;
  // What's next, or a fix to what it warns of, happens in a terminal or an editor.
  const waiting = setup !== null && (head === null || view.storybookUrl === null || view.stories.length === 0 || setup.staleBuild || setup.builtBeforeHead || setup.uncommitted.length > 0);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(recheck, 2000);
    return () => clearInterval(timer);
  }, [waiting, recheck]);
  return (
    <ul className="selfie-checklist" aria-label="Where this commit stands">
      {head === null ? (
        <Item mark="todo" title={branch === null ? "No commits yet" : <>No commits yet on branch <code>{branch}</code></>}>
          <Text as="p">A render is kept with the commit it came from. Make one, and {MOVES_ON}.</Text>
        </Item>
      ) : (
        <Item
          mark="done"
          title={
            <>
              At commit <Sha sha={head} />
              {branch !== null && <> on branch <code>{branch}</code></>}
            </>
          }
        />
      )}
      <StorybookItem view={view} setup={setup} />
      <RendersItem view={view} setup={setup} renders={renders} />
    </ul>
  );
}
