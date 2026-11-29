import { z } from "zod";
import { config } from "../config";
import { getPool } from "../db";
import { getEmbeddingProvider } from "../embeddings";
import type { Logger } from "../logger";
import { deleteDocumentBySource, ingestDocuments, type IngestStats, type IngestStore, type SourceDoc } from "./ingest";
import { loadDoc, loadDocs, resolveDocPath } from "./load-docs";
import { createPgIngestStore } from "./pg-store";

export const ingestRequestSchema = z.union([
  z.object({ all: z.literal(true) }),
  z.object({
    source_path: z.string().trim().min(1).max(300),
    /** Optional new file content. When missing, the file is read from disk. */
    content: z.string().max(500_000).optional(),
    deleted: z.boolean().optional(),
  }),
]);

export type IngestRequest = z.infer<typeof ingestRequestSchema>;

export type IngestResponse =
  | { action: "ingested"; sourcePaths: string[]; stats: IngestStats }
  | { action: "deleted"; sourcePath: string; existed: boolean };

/** Normalises "pricing-faq.md" or "data/docs/pricing-faq.md" to the stored "data/docs/pricing-faq.md". */
export function normaliseSourcePath(docsDir: string, requested: string): string {
  const absolute = resolveDocPath(docsDir, requested);
  return absolute.slice(process.cwd().length + 1).split("\\").join("/");
}

export async function handleIngestRequest(
  request: IngestRequest,
  options: { logger: Logger; store?: IngestStore; docsDir?: string },
): Promise<IngestResponse> {
  const docsDir = options.docsDir ?? config.docsDir;
  const store = options.store ?? createPgIngestStore(getPool());
  const ingest = (docs: SourceDoc[], prune: boolean) =>
    ingestDocuments(docs, {
      store,
      embedder: getEmbeddingProvider(),
      chunkOptions: { maxTokens: config.chunkTokens, overlapTokens: config.chunkOverlapTokens },
      prune,
      logger: options.logger,
    });

  if ("all" in request) {
    const docs = await loadDocs(docsDir);
    return { action: "ingested", sourcePaths: docs.map((d) => d.sourcePath), stats: await ingest(docs, true) };
  }

  const sourcePath = normaliseSourcePath(docsDir, request.source_path);
  if (request.deleted) {
    return { action: "deleted", sourcePath, existed: await deleteDocumentBySource(store, sourcePath) };
  }
  const doc = request.content !== undefined ? { sourcePath, content: request.content } : await loadDoc(sourcePath);
  return { action: "ingested", sourcePaths: [sourcePath], stats: await ingest([doc], false) };
}
