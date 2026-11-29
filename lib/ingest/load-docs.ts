import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { SourceDoc } from "./ingest";

/** Reads every .md file under `dir`, with paths relative to the working directory and forward slashes. */
export async function loadDocs(dir: string): Promise<SourceDoc[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => path.join(e.parentPath, e.name))
    .sort();
  return Promise.all(files.map(loadDoc));
}

export async function loadDoc(file: string): Promise<SourceDoc> {
  const sourcePath = path.relative(process.cwd(), path.resolve(file)).split(path.sep).join("/");
  return { sourcePath, content: await readFile(file, "utf8") };
}

/** Rejects paths outside the docs folder, so the ingest API cannot read arbitrary files. */
export function resolveDocPath(docsDir: string, requested: string): string {
  const root = path.resolve(docsDir);
  const target = path.resolve(requested.startsWith(docsDir) ? requested : path.join(docsDir, requested));
  if (!target.startsWith(root + path.sep) || !target.endsWith(".md")) {
    throw new Error(`Path must be a .md file inside ${docsDir}`);
  }
  return target;
}
