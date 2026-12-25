// The page that signs the writer in through GitHub, the one that sends anyone else on, and the one for a project
// that isn't there to be seen, with no script.
// Their own module, so the sign-in page's stories render it without the rest of the Worker.
import { html, raw } from "hono/html";

/**
 * These pages' styles, in the review page's Primer colors for day and night, written out here: their
 * policy lets them load nothing, so their styles, their mark, and GitHub's are all in the document.
 */
const STYLE = raw(`<style>
  :root {
    color-scheme: light dark;
    --canvas: #f6f8fa; --card: #fff; --line: #d1d9e0; --ink: #1f2328; --muted: #59636e;
    --button-hover: #32383f; --on-button: #fff; --focus: #0969da;
    --warn: #fff8c5; --warn-line: #d4a72c66;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --canvas: #010409; --card: #0d1117; --line: #3d444d; --ink: #f0f6fc; --muted: #9198a1;
      --button-hover: #d1d9e0; --on-button: #1f2328; --focus: #1f6feb;
      --warn: #bb800926; --warn-line: #bb800966;
    }
  }
  * { box-sizing: border-box; }
  body {
    display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 16px;
    background: var(--canvas); color: var(--ink);
    font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
  }
  main { width: min(340px, 100%); margin-bottom: 12vh; text-align: center; }
  .mark { width: 56px; height: 56px; }
  h1 { margin: 12px 0 20px; font-size: 24px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.25; }
  form { padding: 16px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; }
  .failed { margin: 0 0 16px; padding: 8px 12px; background: var(--warn); border: 1px solid var(--warn-line); border-radius: 6px; text-align: left; }
  button {
    display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; height: 40px;
    /* A border forced colors can paint, where they replace the fill with the page's own. */
    background: var(--ink); color: var(--on-button); border: 1px solid transparent; border-radius: 6px; cursor: pointer;
    font: inherit; font-weight: 600;
  }
  button svg { width: 16px; height: 16px; fill: currentColor; }
  /* A hover is a mouse's. On a touch screen it would stay on after the tap. */
  @media (hover: hover) and (pointer: fine) { button:hover { background: var(--button-hover); } }
  @media (prefers-reduced-motion: no-preference) {
    /* It starts fast, so the press answers at once. */
    button { transition: 100ms cubic-bezier(0.23, 1, 0.32, 1); transition-property: transform, background-color; }
    button:active { transform: scale(0.97); }
  }
  button:focus-visible, a:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .about { margin: 16px 0 0; color: var(--muted); font-size: 12px; }
  .about a { color: inherit; }
</style>`);

/** A copy of `branding/logo-icon.svg`. Its rim is the page's text color, which turns it light at night as the file's own rule does. */
const MARK = raw(`<svg class="mark" viewBox="0 0 64 64" aria-hidden="true">
  <defs><clipPath id="screen"><rect x="17.8" y="4.8" width="28.4" height="54.4" rx="5.2"/></clipPath></defs>
  <g transform="rotate(-8 32 32)">
    <g clip-path="url(#screen)">
      <rect x="16" y="3" width="32" height="58" fill="#bfd9f0"/>
      <path d="M28.2 35.8 H35.8 L37.2 42.4 H26.8 Z" fill="#16191e"/>
      <path d="M16.4 47.6 L19.2 40.6 L26.2 39.2 L28.6 41.8 H35.4 L37.8 39.2 L44.8 40.6 L47.6 47.6 Z" fill="#dcd6c9" stroke="#1f2328" stroke-width="2.1" stroke-linejoin="round"/>
      <path d="M22.2 21.2 L26 15.4 H38 L41.8 21.2 L41.8 28.8 L37.8 35.2 L34.8 37 H29.2 L26.2 35.2 L22.2 28.8 Z" fill="#e5e0d5" stroke="#1f2328" stroke-width="2.1" stroke-linejoin="round"/>
      <path d="M27.4 15.7 H36.6 L35.5 21.5 H28.5 Z" fill="#2563eb"/>
      <rect x="24.2" y="23" width="15.6" height="7" rx="2.4" fill="#16191e"/>
      <circle cx="28.4" cy="26.5" r="1.65" fill="#ffd60a"/>
      <circle cx="35.6" cy="26.5" r="1.65" fill="#ffd60a"/>
      <rect x="16" y="46.6" width="32" height="14.4" fill="#16191e"/>
      <circle cx="32" cy="53.1" r="3.3" fill="#fff"/>
    </g>
    <circle cx="32" cy="8.8" r="1.5" fill="#1f2328"/>
    <rect x="16.5" y="3.5" width="31" height="57" rx="6.5" fill="none" stroke="currentColor" stroke-width="3"/>
  </g>
</svg>`);

/** Octicons' `mark-github`, at 16. */
const GITHUB = raw(
  `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"/></svg>`,
);

export const signInPage = (next: string, failed: boolean, code: string | null) => html`<!doctype html>
  <html lang="en">
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Sign in to Selfie</title>
    ${STYLE}
    <body>
      <main>
        ${MARK}
        <h1>Sign in to Selfie</h1>
        <form method="post">
          ${failed ? html`<p class="failed" role="alert">GitHub didn't sign you in. Try again.${code === null ? "" : html`<br />Error code: ${code}`}</p>` : ""}
          <input type="hidden" name="next" value="${next}" />
          <button>${GITHUB}Sign in with GitHub</button>
        </form>
        <p class="about"><a href="https://selfie.dev">selfie.dev</a></p>
      </main>
    </body>
  </html>`;

/** For a project that doesn't exist and one that can't be seen alike, so it never says which. `next` is what was asked for. */
export const noProjectPage = (next: string, code: string) => html`<!doctype html>
  <html lang="en">
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>No such project</title>
    ${STYLE}
    <body>
      <main>
        ${MARK}
        <h1>No such project, or you can’t see it</h1>
        <p class="about"><a href="/sign-in?next=${encodeURIComponent(next)}">Sign in</a> if it’s private.</p>
        <p class="about">Error code: ${code}</p>
      </main>
    </body>
  </html>`;

/** What someone who isn't the writer gets after signing in: on to `to` at once, with a link there for a browser that won't refresh. */
export const sentOnPage = (to: string) => html`<!doctype html>
  <html lang="en">
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0; url=${to}" />
    <title>Selfie</title>
    ${STYLE}
    <body>
      <main>
        ${MARK}
        <h1>Selfie's cloud isn't open to everyone yet</h1>
        <p class="about"><a href="${to}">Join the list at selfie.dev</a></p>
      </main>
    </body>
  </html>`;
