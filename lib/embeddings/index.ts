import { config } from "../config";
import { createLocalProvider } from "./local";
import { createOpenAIProvider } from "./openai";
import type { EmbeddingProvider } from "./types";

export type { EmbeddingProvider } from "./types";

let provider: EmbeddingProvider | undefined;

/** Picks the provider from EMBEDDING_PROVIDER. Defaults to the free local model. */
export function getEmbeddingProvider(): EmbeddingProvider {
  if (provider) return provider;
  switch (config.embeddingProvider) {
    case "openai":
      provider = createOpenAIProvider({ apiKey: config.openaiApiKey });
      break;
    case "local":
      provider = createLocalProvider({ localModelPath: config.localModelPath || undefined });
      break;
    default:
      throw new Error(`Unknown EMBEDDING_PROVIDER "${config.embeddingProvider as string}". Use "local" or "openai".`);
  }
  return provider;
}
