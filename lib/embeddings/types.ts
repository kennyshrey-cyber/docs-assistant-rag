export interface EmbeddingProvider {
  /** Stored with every chunk so vectors from different models are never compared. */
  readonly id: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

/** Must match the vector column size in supabase/migrations. */
export const EMBEDDING_DIMENSIONS = 384;
