import { DependencyError } from "../errors";
import { logger } from "../logger";
import { isRetryableStatus, withRetry, withTimeout } from "../retry";
import { EMBEDDING_DIMENSIONS, type EmbeddingProvider } from "./types";

const MODEL = "text-embedding-3-small";
const BATCH_SIZE = 96;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * Hosted embeddings. text-embedding-3-small supports shortened vectors, so we
 * ask for 384 dimensions and keep one schema for both providers.
 */
export function createOpenAIProvider(options: { apiKey: string; fetchImpl?: typeof fetch }): EmbeddingProvider {
  const { apiKey, fetchImpl = fetch } = options;
  if (!apiKey) throw new Error("OPENAI_API_KEY is required when EMBEDDING_PROVIDER=openai");

  async function embedBatch(input: string[]): Promise<number[][]> {
    const response = await withTimeout(
      fetchImpl("https://api.openai.com/v1/embeddings", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: MODEL, input, dimensions: EMBEDDING_DIMENSIONS }),
      }),
      20_000,
      "openai.embeddings",
    );
    if (!response.ok) {
      throw new HttpError(response.status, `OpenAI embeddings returned ${response.status}`);
    }
    const body = (await response.json()) as { data: { index: number; embedding: number[] }[] };
    return body.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }

  return {
    id: `openai:${MODEL}@${EMBEDDING_DIMENSIONS}`,
    dimensions: EMBEDDING_DIMENSIONS,
    async embed(texts) {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        const batch = texts.slice(i, i + BATCH_SIZE);
        try {
          vectors.push(
            ...(await withRetry(() => embedBatch(batch), {
              retries: 3,
              isRetryable: (e) => !(e instanceof HttpError) || isRetryableStatus(e.status),
              onRetry: ({ attempt, delayMs, error }) =>
                logger.warn("embeddings.retry", { provider: "openai", attempt, delayMs, error }),
            })),
          );
        } catch (error) {
          throw new DependencyError("embeddings", "OpenAI embeddings failed", { cause: error });
        }
      }
      return vectors;
    },
  };
}
