// The pages where a repository's admin deletes its project, with no script. See docs/specs/cloud.md -> Deleting a project.
import { html } from "hono/html";
import { ERASED_AFTER_DAYS } from "./deletions.ts";
import { page } from "./sign-up-page.ts";

interface Named {
  readonly owner: string;
  readonly name: string;
}

export const deletePage = ({ owner, name, mistyped }: Named & { readonly mistyped: boolean }) =>
  page(
    "Delete this project",
    html`${mistyped ? html`<p class="failed" role="alert">That isn’t this project’s name, so nothing was deleted.</p>` : ""}
      <section>
        <p>This deletes everything Selfie holds of <strong>${owner}/${name}</strong>: its images, built Storybooks, batches, and approvals. It touches nothing on GitHub.</p>
        <p>It’s gone from here at once, and erased in ${ERASED_AFTER_DAYS} days. Backups of its batches and approvals are gone within 35 days.</p>
        <h2><label for="repository">Type ${owner}/${name} to delete it</label></h2>
        <form method="post" class="named">
          <input id="repository" name="repository" autocomplete="off" autocapitalize="off" spellcheck="false" required />
          <button>Delete</button>
        </form>
      </section>
      <p class="about"><a href="/${owner}/${name}">Back to the project</a></p>`,
  );

export const notAdminPage = ({ owner, name }: Named) =>
  page(
    "Delete this project",
    html`<section><p style="margin: 0">Only an admin of ${owner}/${name} on GitHub can delete its project, and GitHub doesn’t say that you’re one.</p></section>
      <p class="about"><a href="/${owner}/${name}">Back to the project</a></p>`,
  );

export const deletedPage = ({ owner, name }: Named) =>
  page(
    "Project deleted",
    html`<section>
        <p>Selfie no longer shows ${owner}/${name}, and erases it in ${ERASED_AFTER_DAYS} days.</p>
        <p>Its CI will fail when it next uploads, so take Selfie out of its workflow, and stop requiring the <code>selfie</code> status. Then you can uninstall the GitHub App.</p>
        <p style="margin: 0">Deleted by mistake? <a href="https://github.com/diffplug/selfie/issues">Tell us</a> within ${ERASED_AFTER_DAYS} days, and we can bring it back.</p>
      </section>`,
  );
