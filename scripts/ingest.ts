/**
 * npm run ingest                      ingest every doc in DOCS_DIR and prune deleted ones
 * npm run ingest -- --file <path>     ingest one doc, leave the others alone
 * npm run ingest -- --no-prune        ingest all docs but keep docs that are no longer on disk
 */
import { parseArgs } from "node:util";
import { config } from "@/lib/config";
import { closePool, getPool } from "@/lib/db";
import { getEmbeddingProvider } from "@/lib/embeddings";
import { ingestDocuments } from "@/lib/ingest/ingest";
import { loadDoc, loadDocs, resolveDocPath } from "@/lib/ingest/load-docs";
import { createPgIngestStore } from "@/lib/ingest/pg-store";
import { createLogger } from "@/lib/logger";

const log = createLogger({ service: "ingest" });

async function main() {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      dir: { type: "string" },
      "no-prune": { type: "boolean", default: false },
    },
  });
  const dir = values.dir ?? config.docsDir;
  const docs = values.file ? [await loadDoc(resolveDocPath(dir, values.file))] : await loadDocs(dir);
  const embedder = getEmbeddingProvider();

  const started = Date.now();
  log.info("ingest.start", { dir, documents: docs.length, embedder: embedder.id });
  const stats = await ingestDocuments(docs, {
    store: createPgIngestStore(getPool()),
    embedder,
    chunkOptions: { maxTokens: config.chunkTokens, overlapTokens: config.chunkOverlapTokens },
    prune: !values.file && !values["no-prune"],
    logger: log,
  });
  log.info("ingest.done", { ...stats, ms: Date.now() - started });
}

main()
  .catch((error) => {
    log.error("ingest.failed", { error, cause: error instanceof Error ? error.cause : undefined });
    process.exitCode = 1;
  })
  .finally(() => closePool());
