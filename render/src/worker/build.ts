// Which of a build's files a URL path names. From a listing rather than a lookup, since a lookup
// answers as the host's filesystem does: a Mac's finds a name whatever its case, through a
// container's mount too, and any follows a symlink out of the build.
import { readdir } from "node:fs/promises";
import path from "node:path";

/**
 * A build's regular files, each as its `/`-separated path from the root: what `storybookHash` hashes.
 * Walked here, since `readdir`'s own recursion goes through a symlink to a directory.
 */
export async function listBuild(root: string): Promise<ReadonlySet<string>> {
  const files = new Set<string>();
  const list = async (directory: string): Promise<void> => {
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      if (entry.isFile()) files.add(directory + entry.name);
      else if (entry.isDirectory()) await list(`${directory}${entry.name}/`);
    }
  };
  await list("");
  return files;
}

/** The listed file a URL path names, a directory naming its `index.html`, or null if it names none. */
export function servedFile(files: ReadonlySet<string>, pathname: string): string | null {
  let named: string;
  try {
    named = path.posix.normalize(`.${decodeURIComponent(pathname)}`);
  } catch {
    return null;
  }
  if (files.has(named)) return named;
  const index = path.posix.join(named, "index.html");
  return files.has(index) ? index : null;
}
