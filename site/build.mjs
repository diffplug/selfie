import { createHash } from "node:crypto";
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("./public/", import.meta.url));

// Prepare a fresh directory for Pages. Hash the copied assets so the URL describes the bytes being uploaded.
export function buildSite(output) {
  cpSync(source, output, { recursive: true });
  for (const file of readdirSync(output, { recursive: true })) {
    if (!file.endsWith(".html")) continue;
    const page = join(output, file);
    const html = readFileSync(page, "utf8").replace(
      /\b(href|src)="(\/?(?:[\w.-]+\/)*[\w.-]+\.(?:css|js))"/g,
      (_, attr, url) => {
        const asset = url.startsWith("/") ? join(output, url) : resolve(dirname(page), url);
        const hash = createHash("sha256").update(readFileSync(asset)).digest("hex").slice(0, 8);
        return `${attr}="${url}?v=${hash}"`;
      },
    );
    writeFileSync(page, html);
  }
}

if (import.meta.main) {
  const dist = fileURLToPath(new URL("./dist/", import.meta.url));
  rmSync(dist, { recursive: true, force: true });
  buildSite(dist);
}
