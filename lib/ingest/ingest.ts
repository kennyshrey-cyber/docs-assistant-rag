/**
 * Idempotent ingestion.
 *
 * Every chunk gets a content hash built from the embedding model, source
 * path, heading path and text. On each run we compare the new hashes with
 * the stored ones for that document:
 *
 *   - hash already stored   -> keep the row, only update its position
 *   - hash not stored       -> embed and insert
 *   - stored hash not seen  -> delete
 *
 * Unchanged chunks are never re-embedded, so a re-run with no doc changes
 * makes no embedding calls and no inserts. Documents that disappear from the
 * docs folder are deleted (their chunks go with them through ON DELETE CASCADE).
 */

import { chunkMarkdown, embeddingText, extractTitle, type Chunk, type ChunkOptions } from "../chunking";
import type { EmbeddingProvider } from "../embeddings/types";
import { sha256 } from "../hash";
import type { Logger } from "../logger";

export interface SourceDoc {
  /** Path relative to the repo root, for example "data/docs/pricing-faq.md". */
  sourcePath: string;
  content: string;
}

export interface PreparedChunk extends Chunk {
  contentHash: string;
}

export interface NewChunkRow extends PreparedChunk {
  embedding: number[];
  embeddingModel: string;
  metadata: Record<string, unknown>;
}

export interface StoredDocument {
  id: string;
  sourcePath: string;
  contentHash: string;
}

/** Operations run inside one transaction for a single document. */
export interface IngestTx {
  upsertDocument(doc: { sourcePath: string; title: string; contentHash: string }): Promise<string>;
  listChunkHashes(documentId: string): Promise<string[]>;
  insertChunks(documentId: string, rows: NewChunkRow[]): Promise<void>;
  deleteChunks(documentId: string, hashes: string[]): Promise<void>;
  updateChunkPositions(documentId: string, positions: { contentHash: string; index: number }[]): Promise<void>;
}

export interface IngestStore {
  listDocuments(): Promise<StoredDocument[]>;
  deleteDocuments(ids: string[]): Promise<void>;
  transaction<T>(fn: (tx: IngestTx) => Promise<T>): Promise<T>;
}

export interface IngestStats {
  documents: number;
  documentsDeleted: number;
  chunksInserted: number;
  chunksDeleted: number;
  chunksUnchanged: number;
}

export function chunkHash(modelId: string, sourcePath: string, chunk: Pick<Chunk, "heading" | "content">): string {
  return sha256([modelId, sourcePath, chunk.heading, chunk.content].join("\u0000"));
}

export function prepareChunks(doc: SourceDoc, modelId: string, options: ChunkOptions): PreparedChunk[] {
  const seen = new Set<string>();
  const prepared: PreparedChunk[] = [];
  for (const chunk of chunkMarkdown(doc.content, options)) {
    const contentHash = chunkHash(modelId, doc.sourcePath, chunk);
    // Identical repeated text in one doc would break the unique constraint and adds nothing.
    if (seen.has(contentHash)) continue;
    seen.add(contentHash);
    prepared.push({ ...chunk, index: prepared.length, contentHash });
  }
  return prepared;
}

export interface SyncPlan {
  toInsert: PreparedChunk[];
  toDelete: string[];
  unchanged: PreparedChunk[];
}

export function planChunkSync(existingHashes: Iterable<string>, chunks: PreparedChunk[]): SyncPlan {
  const existing = new Set(existingHashes);
  const incoming = new Set(chunks.map((c) => c.contentHash));
  return {
    toInsert: chunks.filter((c) => !existing.has(c.contentHash)),
    unchanged: chunks.filter((c) => existing.has(c.contentHash)),
    toDelete: [...existing].filter((h) => !incoming.has(h)),
  };
}

export interface IngestOptions {
  store: IngestStore;
  embedder: EmbeddingProvider;
  chunkOptions: ChunkOptions;
  /** Delete stored documents that are not in `docs`. Use when `docs` is the full corpus. */
  prune: boolean;
  logger?: Logger;
}

export async function ingestDocuments(docs: SourceDoc[], options: IngestOptions): Promise<IngestStats> {
  const { store, embedder, chunkOptions, prune, logger } = options;
  const stats: IngestStats = { documents: 0, documentsDeleted: 0, chunksInserted: 0, chunksDeleted: 0, chunksUnchanged: 0 };

  for (const doc of docs) {
    const chunks = prepareChunks(doc, embedder.id, chunkOptions);
    const title = extractTitle(doc.content, doc.sourcePath.split("/").pop()!.replace(/\.md$/, ""));
    const docHash = sha256(doc.content);

    const result = await store.transaction(async (tx) => {
      const documentId = await tx.upsertDocument({ sourcePath: doc.sourcePath, title, contentHash: docHash });
      const plan = planChunkSync(await tx.listChunkHashes(documentId), chunks);

      if (plan.toDelete.length) await tx.deleteChunks(documentId, plan.toDelete);
      if (plan.toInsert.length) {
        const vectors = await embedder.embed(plan.toInsert.map(embeddingText));
        if (vectors.length !== plan.toInsert.length) {
          throw new Error(`Embedding provider returned ${vectors.length} vectors for ${plan.toInsert.length} chunks`);
        }
        await tx.insertChunks(
          documentId,
          plan.toInsert.map((chunk, i) => ({
            ...chunk,
            embedding: vectors[i]!,
            embeddingModel: embedder.id,
            metadata: { source_path: doc.sourcePath, title },
          })),
        );
      }
      if (plan.unchanged.length) {
        await tx.updateChunkPositions(
          documentId,
          plan.unchanged.map((c) => ({ contentHash: c.contentHash, index: c.index })),
        );
      }
      return plan;
    });

    stats.documents += 1;
    stats.chunksInserted += result.toInsert.length;
    stats.chunksDeleted += result.toDelete.length;
    stats.chunksUnchanged += result.unchanged.length;
    logger?.info("ingest.document", {
      source: doc.sourcePath,
      chunks: chunks.length,
      inserted: result.toInsert.length,
      deleted: result.toDelete.length,
      unchanged: result.unchanged.length,
    });
  }

  if (prune) {
    const keep = new Set(docs.map((d) => d.sourcePath));
    const stale = (await store.listDocuments()).filter((d) => !keep.has(d.sourcePath));
    if (stale.length) {
      await store.deleteDocuments(stale.map((d) => d.id));
      stats.documentsDeleted = stale.length;
      logger?.info("ingest.pruned", { sources: stale.map((d) => d.sourcePath) });
    }
  }
  return stats;
}

/** Removes one document and its chunks, for example when n8n reports a deleted file. */
export async function deleteDocumentBySource(store: IngestStore, sourcePath: string): Promise<boolean> {
  const match = (await store.listDocuments()).find((d) => d.sourcePath === sourcePath);
  if (!match) return false;
  await store.deleteDocuments([match.id]);
  return true;
}
