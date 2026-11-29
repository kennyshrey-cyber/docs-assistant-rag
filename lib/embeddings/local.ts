import { DependencyError } from "../errors";
import { logger } from "../logger";
import { EMBEDDING_DIMENSIONS, type EmbeddingProvider } from "./types";

const MODEL = "Xenova/all-MiniLM-L6-v2";
const BATCH_SIZE = 16;

type Extractor = (texts: string[], options: { pooling: "mean"; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

let extractorPromise: Promise<Extractor> | undefined;

async function loadExtractor(localModelPath?: string): Promise<Extractor> {
  const { pipeline, env } = await import("@huggingface/transformers");
  // The default cache lives inside node_modules, which is read-only on Vercel
  // and other serverless hosts. /tmp is the only writable path there.
  const cacheDir = process.env.TRANSFORMERS_CACHE_DIR || (process.env.VERCEL ? "/tmp/transformers-cache" : undefined);
  if (cacheDir) env.cacheDir = cacheDir;
  if (localModelPath) {
    // Offline mode: load model files from disk instead of the Hugging Face Hub.
    env.localModelPath = localModelPath;
    env.allowRemoteModels = false;
  }
  const started = Date.now();
  const extractor = await pipeline("feature-extraction", MODEL, { dtype: "fp32" });
  logger.info("embeddings.model_loaded", { model: MODEL, ms: Date.now() - started });
  return extractor as unknown as Extractor;
}

/**
 * Free local embeddings with transformers.js. The model (about 90 MB) is
 * downloaded from the Hugging Face Hub on first use and cached on disk.
 */
export function createLocalProvider(options: { localModelPath?: string } = {}): EmbeddingProvider {
  return {
    id: `local:${MODEL}`,
    dimensions: EMBEDDING_DIMENSIONS,
    async embed(texts) {
      try {
        extractorPromise ??= loadExtractor(options.localModelPath);
        const extractor = await extractorPromise;
        const vectors: number[][] = [];
        for (let i = 0; i < texts.length; i += BATCH_SIZE) {
          const output = await extractor(texts.slice(i, i + BATCH_SIZE), { pooling: "mean", normalize: true });
          vectors.push(...output.tolist());
        }
        return vectors;
      } catch (error) {
        extractorPromise = undefined;
        throw new DependencyError("embeddings", "local embedding model failed", { cause: error });
      }
    },
  };
}
