// What a project has used of its limits, where the status of a commit that wasn't checked for them links. With no script,
// and apart from the Worker, as `sign-up-page.ts` is. See docs/specs/cloud.md -> Limits.
import { html, raw } from "hono/html";
import type { Used } from "selfie-store";
import { inFull, nextMonth, sizeOf, whyPaused, type Limits } from "./limits.ts";
import { MARK, STYLE } from "./sign-in-page.ts";

const LIMITS_STYLE = raw(`<style>
  main.limits { width: min(480px, 100%); }
  .limits h1 { overflow-wrap: anywhere; }
  .limits section { padding: 4px 16px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; text-align: left; }
  .limits dl { margin: 0; }
  .limits dl div { padding: 12px 0; border-top: 1px solid var(--line); }
  .limits dl div:first-child { border-top: 0; }
  .limits dt { font-weight: 600; }
  .limits dd { margin: 0; color: var(--muted); font-variant-numeric: tabular-nums; }
  .limits progress { display: block; width: 100%; height: 8px; margin: 8px 0 0; accent-color: var(--focus); }
</style>`);

export interface LimitsView {
  readonly owner: string;
  readonly name: string;
  readonly used: Used;
  readonly limits: Limits;
  readonly pausedByOperator: boolean;
  readonly now: number;
}

export const limitsPage = ({ owner, name, used, limits, pausedByOperator, now }: LimitsView) => {
  const why = whyPaused(used, limits, pausedByOperator, now);
  const row = (what: string, held: number, limit: number, said: (count: number) => string) => html`<div>
    <dt>${what}</dt>
    <dd>${said(held)} of ${said(limit)}<progress value="${Math.min(held, limit)}" max="${Math.max(limit, 1)}" aria-label="${what}"></progress></dd>
  </div>`;
  return html`<!doctype html>
    <html lang="en">
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Limits of ${owner}/${name}</title>
      ${STYLE}${LIMITS_STYLE}
      <body>
        <main class="limits">
          ${MARK}
          <h1>${owner}/${name}</h1>
          ${why === null ? "" : html`<p class="failed" role="alert">${why}. Meanwhile new commits get a red status, since nothing checks them. Everything already here stays, and can still be approved.</p>`}
          <section>
            <dl>
              ${row("Renders this month", used.renders, limits.rendersPerMonth, inFull)} ${row("New files this month", used.files, limits.filesPerMonth, inFull)}
              ${row("Stored", used.bytes, limits.storedBytes, sizeOf)}
            </dl>
          </section>
          <p class="about">Each month’s count starts again on ${nextMonth(now)}, UTC. One file can be up to ${sizeOf(limits.fileBytes)}.</p>
          <p class="about"><a href="/${owner}/${name}">Back to the project</a> · <a href="/${owner}/${name}/delete">Delete this project</a></p>
        </main>
      </body>
    </html>`;
};
