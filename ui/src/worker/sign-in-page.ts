// The page that signs the writer in through GitHub, with no script. Its own module, so its stories
// render it without the rest of the Worker.
import { html } from "hono/html";

export const signInPage = (next: string, failed: boolean, code: string | null) => html`<!doctype html>
  <html lang="en">
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Sign in to Selfie</title>
    <body style="font:16px system-ui;max-width:420px;margin:15vh auto;padding:0 16px">
      <h1 style="font-size:22px">Sign in to Selfie</h1>
      ${failed ? html`<p role="alert" style="color:#b35900">GitHub didn't sign you in. Try again.${code === null ? "" : html`<br />Error code: ${code}`}</p>` : ""}
      <form method="post">
        <input type="hidden" name="next" value="${next}" />
        <button style="font-size:16px;padding:8px 16px">Sign in with GitHub</button>
      </form>
    </body>
  </html>`;
