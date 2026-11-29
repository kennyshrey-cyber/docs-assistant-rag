import { config } from "./config";
import { query } from "./db";
import type { EmbeddingProvider } from "./embeddings/types";

export interface SearchHit {
  /** File name, for example "pricing-faq.md". */
  source: string;
  sourcePath: string;
  title: string;
  /** Section heading path without the document title, for example "Freezing a membership". */
  section: string;
  content: string;
  score: number;
}

export interface MatchRow {
  source_path: string;
  title: string;
  heading: string;
  content: string;
  similarity: number;
}

export type MatchFn = (args: { embedding: number[]; topK: number; minScore: number; model: string }) => Promise<MatchRow[]>;

export interface SearchOptions {
  embedder: EmbeddingProvider;
  topK?: number;
  minScore?: number;
  match?: MatchFn;
}

/** Calls the match_chunks SQL function. */
export const pgMatch: MatchFn = async ({ embedding, topK, minScore, model }) => {
  const { rows } = await query<MatchRow>(
    "select source_path, title, heading, content, similarity from match_chunks($1::vector, $2, $3, $4)",
    [`[${embedding.join(",")}]`, topK, minScore, model],
    "db.match_chunks",
  );
  return rows;
};

export function sectionFromHeading(heading: string, title: string): string {
  const parts = heading.split(" > ").filter(Boolean);
  if (parts[0] === title && parts.length > 1) parts.shift();
  return parts.join(" > ") || title;
}

/**
 * Vector search. Returns an empty list when nothing scores at or above
 * minScore. Callers treat an empty list as "I don't know".
 */
export async function searchChunks(text: string, options: SearchOptions): Promise<SearchHit[]> {
  const { embedder, topK = config.searchTopK, minScore = config.searchMinScore, match = pgMatch } = options;
  const [embedding] = await embedder.embed([text]);
  if (!embedding) return [];
  const rows = await match({ embedding, topK, minScore, model: embedder.id });
  return rows
    .filter((r) => r.similarity >= minScore)
    .map((r) => ({
      source: r.source_path.split("/").pop() ?? r.source_path,
      sourcePath: r.source_path,
      title: r.title,
      section: sectionFromHeading(r.heading, r.title),
      content: r.content,
      score: Number(r.similarity.toFixed(4)),
    }));
}
