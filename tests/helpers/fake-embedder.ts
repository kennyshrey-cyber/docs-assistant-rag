import type { EmbeddingProvider } from "@/lib/embeddings/types";

/** Deterministic embedder that counts how many texts it was asked to embed. */
export function createFakeEmbedder(id = "fake:test-model") {
  const calls: string[][] = [];
  const provider: EmbeddingProvider = {
    id,
    dimensions: 4,
    async embed(texts) {
      calls.push(texts);
      return texts.map((t) => [t.length, t.charCodeAt(0) || 0, 1, 0]);
    },
  };
  return {
    provider,
    calls,
    get embeddedCount() {
      return calls.reduce((n, c) => n + c.length, 0);
    },
  };
}
