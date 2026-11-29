import type pg from "pg";
import type { IngestStore, IngestTx, NewChunkRow, StoredDocument } from "./ingest";

function toVector(values: number[]): string {
  return `[${values.join(",")}]`;
}

function createTx(client: pg.PoolClient): IngestTx {
  return {
    async upsertDocument({ sourcePath, title, contentHash }) {
      const { rows } = await client.query<{ id: string }>(
        `insert into documents (source_path, title, content_hash)
         values ($1, $2, $3)
         on conflict (source_path) do update
           set title = excluded.title,
               content_hash = excluded.content_hash,
               updated_at = case when documents.content_hash = excluded.content_hash
                                 then documents.updated_at else now() end
         returning id`,
        [sourcePath, title, contentHash],
      );
      return rows[0]!.id;
    },
    async listChunkHashes(documentId) {
      const { rows } = await client.query<{ content_hash: string }>(
        "select content_hash from chunks where document_id = $1",
        [documentId],
      );
      return rows.map((r) => r.content_hash);
    },
    async insertChunks(documentId, rows: NewChunkRow[]) {
      for (const row of rows) {
        await client.query(
          `insert into chunks
             (document_id, chunk_index, heading, content, content_hash, token_count, embedding, embedding_model, metadata)
           values ($1, $2, $3, $4, $5, $6, $7::vector, $8, $9)
           on conflict (document_id, content_hash) do nothing`,
          [
            documentId,
            row.index,
            row.heading,
            row.content,
            row.contentHash,
            row.tokenCount,
            toVector(row.embedding),
            row.embeddingModel,
            JSON.stringify(row.metadata),
          ],
        );
      }
    },
    async deleteChunks(documentId, hashes) {
      await client.query("delete from chunks where document_id = $1 and content_hash = any($2::text[])", [
        documentId,
        hashes,
      ]);
    },
    async updateChunkPositions(documentId, positions) {
      await client.query(
        `update chunks c set chunk_index = p.idx
         from unnest($2::text[], $3::int[]) as p(hash, idx)
         where c.document_id = $1 and c.content_hash = p.hash and c.chunk_index <> p.idx`,
        [documentId, positions.map((p) => p.contentHash), positions.map((p) => p.index)],
      );
    },
  };
}

export function createPgIngestStore(pool: pg.Pool): IngestStore {
  return {
    async listDocuments(): Promise<StoredDocument[]> {
      const { rows } = await pool.query<{ id: string; source_path: string; content_hash: string }>(
        "select id, source_path, content_hash from documents",
      );
      return rows.map((r) => ({ id: r.id, sourcePath: r.source_path, contentHash: r.content_hash }));
    },
    async deleteDocuments(ids) {
      await pool.query("delete from documents where id = any($1::uuid[])", [ids]);
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await fn(createTx(client));
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
