// The pages where someone signs out, or deletes their account, with no script. See docs/specs/access.md -> Deleting an account.
import { html } from "hono/html";
import { page } from "./sign-up-page.ts";

export const accountPage = () =>
  page(
    "Your account",
    html`<section>
        <form method="post" action="/sign-out"><button>Sign out</button></form>
      </section>
      <section>
        <h2>Delete your account</h2>
        <p>Selfie keeps your GitHub account’s ID, name, picture, and email, your sessions, and whether you’re invited. This deletes all of it at once, and signs you out everywhere. Backups of it are gone within 30 days.</p>
        <p>Projects stay, with who added them and who approved what in them. A repository’s admin can delete its project, from the page of its limits.</p>
        <form method="post" action="/account"><button name="delete" value="1">Delete my account</button></form>
      </section>`,
  );

export const accountDeletedPage = () =>
  page(
    "Account deleted",
    html`<section><p style="margin: 0">Your name, picture, email, sessions, and invitation are deleted. A project still says who added it and who approved what in it, until it’s deleted. GitHub still lists Selfie among the <a href="https://github.com/settings/apps/authorizations">apps you’ve authorized</a>, where you can revoke it.</p></section>`,
  );
