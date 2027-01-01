// The pages where someone adds their own repository, with no script. Apart from the Worker, so their stories render them
// without the rest of it. See docs/specs/cloud.md -> Adding a project.
import { html, raw } from "hono/html";
import { MARK, STYLE } from "./sign-in-page.ts";

/** Where GitHub asks which repositories the App may see, and then sends whoever chose back to `/new`. */
const INSTALL = "https://github.com/apps/selfie-snapshot-testing/installations/new";

const ADDING_STYLE = raw(`<style>
  main.adding { width: min(480px, 100%); }
  .adding section { margin-bottom: 16px; padding: 16px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; text-align: left; }
  .adding form { padding: 0; background: none; border: 0; border-radius: 0; }
  .adding h2 { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
  .adding p { margin: 0 0 12px; }
  .adding p a { color: inherit; }
  .adding .muted { color: var(--muted); }
  .adding ul { margin: 0; padding: 0; list-style: none; }
  .adding li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; border-top: 1px solid var(--line); }
  .adding li:first-child { border-top: 0; }
  .adding li span { overflow-wrap: anywhere; }
  .adding li button { width: auto; height: 32px; padding: 0 12px; }
  .adding li a { padding: 6px 12px; color: inherit; }
  .adding .named { display: flex; gap: 8px; }
  .adding .named button { width: auto; padding: 0 16px; }
  .adding input {
    flex: 1; min-width: 0; height: 40px; padding: 0 12px;
    background: var(--canvas); color: var(--ink); border: 1px solid var(--line); border-radius: 6px; font: inherit;
  }
  .adding input:focus-visible { outline: 2px solid var(--focus); outline-offset: -1px; }
  .adding .install {
    display: flex; align-items: center; justify-content: center; height: 40px;
    color: var(--ink); border: 1px solid var(--line); border-radius: 6px; font-weight: 600; text-decoration: none;
  }
</style>`);

/** Why a repository wasn't added. The first says no more than it can to someone who may not administer it. */
export type AddingProblem = "not-yours" | "not-a-name" | "private" | "none-there" | "deleted";

const PROBLEMS: Record<AddingProblem, string> = {
  "not-yours": "Selfie can’t add that repository. Check its name, that the GitHub App is installed on it, and that you’re an admin of it.",
  "not-a-name": "Give a repository’s owner and name, as in octocat/hello-world.",
  private: "Selfie takes only public repositories for now. Private ones are coming.",
  deleted: "That repository’s project was deleted in the last few days, and is still being erased. You can add it again, with nothing in it, once that’s done.",
  "none-there": "GitHub named no repository there that you’re an admin of. If you know there’s one, give its name below.",
};

export interface AddingView {
  /** Those of the installation someone has just come from, that they administer. One that's renamed is hosted, under a name it no longer has. */
  readonly repositories: readonly { readonly owner: string; readonly name: string; readonly isPrivate: boolean; readonly isHosted: boolean; readonly isRenamed?: boolean }[];
  readonly problem: AddingProblem | null;
  /** What they gave, to put right. */
  readonly given: string;
}

/** A page of what someone may do here, in cards with forms. */
export const page = (title: string, body: unknown) => html`<!doctype html>
  <html lang="en">
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    ${STYLE}${ADDING_STYLE}
    <body>
      <main class="adding">
        ${MARK}
        <h1>${title}</h1>
        ${body}
        <p class="about"><a href="https://selfie.dev">selfie.dev</a></p>
      </main>
    </body>
  </html>`;

export const addingPage = ({ repositories, problem, given }: AddingView) =>
  page(
    "Add a repository",
    html`${problem === null ? "" : html`<p class="failed" role="alert">${PROBLEMS[problem]}</p>`}
      ${repositories.length === 0
        ? ""
        : html`<section>
            <h2>Your repositories</h2>
            <ul>
              ${repositories.map(
                ({ owner, name, isPrivate, isHosted, isRenamed }) => html`<li>
                  <span>${owner}/${name}</span>
                  ${isRenamed
                    ? html`<form method="post" action="/new"><button name="repository" value="${owner}/${name}" aria-label="Update the name of ${owner}/${name}">Update name</button></form>`
                    : isHosted
                    ? html`<a href="/${owner}/${name}" aria-label="Open ${owner}/${name}">Open</a>`
                    : isPrivate
                      ? html`<span class="muted">Private, not yet</span>`
                      : html`<form method="post" action="/new"><button name="repository" value="${owner}/${name}" aria-label="Add ${owner}/${name}">Add</button></form>`}
                </li>`,
              )}
            </ul>
          </section>`}
      <section>
        <h2>${repositories.length === 0 ? "1. Install the GitHub App" : "Install the GitHub App on more"}</h2>
        <p class="muted">It puts a status on each commit, and reads commits and open pull requests. It can’t change your code.</p>
        <a class="install" href="${INSTALL}">Choose repositories on GitHub</a>
      </section>
      <section>
        <h2><label for="repository">${repositories.length === 0 ? "2. Add the repository" : "Or add one by name"}</label></h2>
        <p class="muted">You need to be an admin of it. Anyone can see what’s rendered from a public repository. If one that’s here was renamed or moved, give its new name, and it keeps everything it has.</p>
        <form method="post" action="/new" class="named">
          <input id="repository" name="repository" value="${given}" placeholder="owner/name" autocomplete="off" autocapitalize="off" spellcheck="false" required />
          <button>Add</button>
        </form>
      </section>
      <p class="about">Free while Selfie is in beta. <a href="/account">Your account</a></p>`,
  );

export const invitationPage = (asked: boolean) =>
  page(
    asked ? "You’ve asked to join" : "Selfie is by invitation",
    html`${asked
      ? html`<section><p style="margin: 0">We’ll invite you as soon as there’s room. Come back to this page then, and it will let you add a repository.</p></section>`
      : html`<section>
          <p>Selfie is in beta, and lets a few people in at a time. Ask, and we’ll invite this GitHub account when there’s room.</p>
          <form method="post" action="/new"><button name="ask" value="1">Ask to join</button></form>
        </section>`}
      <p class="about"><a href="/account">Your account</a></p>`,
  );
