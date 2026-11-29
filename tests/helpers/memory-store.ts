import { randomUUID } from "node:crypto";
import type { IngestStore, IngestTx, NewChunkRow, StoredDocument } from "@/lib/ingest/ingest";

export interface MemoryChunk extends NewChunkRow {
  documentId: string;
}

/** In-memory IngestStore with the same constraints as the SQL schema. */
export function createMemoryStore() {
  const documents = new Map<string, StoredDocument & { title: string }>();
  let chunks: MemoryChunk[] = [];
  let failNextInsert = false;

  const tx: IngestTx = {
    async upsertDocument({ sourcePath, title, contentHash }) {
      const existing = [...documents.values()].find((d) => d.sourcePath === sourcePath);
      if (existing) {
        Object.assign(existing, { title, contentHash });
        return existing.id;
      }
      const id = randomUUID();
      documents.set(id, { id, sourcePath, title, contentHash });
      return id;
    },
    async listChunkHashes(documentId) {
      return chunks.filter((c) => c.documentId === documentId).map((c) => c.contentHash);
    },
    async insertChunks(documentId, rows) {
      if (failNextInsert) {
        failNextInsert = false;
        throw new Error("simulated insert failure");
      }
      for (const row of rows) {
        const duplicate = chunks.some((c) => c.documentId === documentId && c.contentHash === row.contentHash);
        if (duplicate) throw new Error("unique violation (document_id, content_hash)");
        chunks.push({ ...row, documentId });
      }
    },
    async deleteChunks(documentId, hashes) {
      chunks = chunks.filter((c) => !(c.documentId === documentId && hashes.includes(c.contentHash)));
    },
    async updateChunkPositions(documentId, positions) {
      for (const p of positions) {
        const chunk = chunks.find((c) => c.documentId === documentId && c.contentHash === p.contentHash);
        if (chunk) chunk.index = p.index;
      }
    },
  };

  const store: IngestStore = {
    async listDocuments() {
      return [...documents.values()];
    },
    async deleteDocuments(ids) {
      for (const id of ids) documents.delete(id);
      chunks = chunks.filter((c) => !ids.includes(c.documentId));
    },
    async transaction(fn) {
      // Snapshot and restore on failure to mimic a rollback.
      const docSnapshot = new Map([...documents].map(([k, v]) => [k, { ...v }]));
      const chunkSnapshot = chunks.map((c) => ({ ...c }));
      try {
        return await fn(tx);
      } catch (error) {
        documents.clear();
        for (const [k, v] of docSnapshot) documents.set(k, v);
        chunks = chunkSnapshot;
        throw error;
      }
    },
  };

  return {
    store,
    get documents() {
      return [...documents.values()];
    },
    get chunks() {
      return chunks;
    },
    failNextInsert() {
      failNextInsert = true;
    },
  };
}
