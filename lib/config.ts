/**
 * All configuration comes from environment variables and is read on the
 * server only. Nothing in this file is imported by client components.
 */

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number.parseInt(raw, 10);
  if (Number.isNaN(value)) throw new Error(`${name} must be an integer, got "${raw}"`);
  return value;
}

function floatEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number.parseFloat(raw);
  if (Number.isNaN(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

function strEnv(name: string, fallback = ""): string {
  const raw = process.env[name];
  return raw === undefined || raw === "" ? fallback : raw;
}

export const config = {
  get databaseUrl() {
    return strEnv("DATABASE_URL");
  },
  get docsDir() {
    return strEnv("DOCS_DIR", "data/docs");
  },
  get embeddingProvider() {
    return strEnv("EMBEDDING_PROVIDER", "local") as "local" | "openai";
  },
  get localModelPath() {
    return strEnv("EMBEDDING_LOCAL_MODEL_PATH");
  },
  get openaiApiKey() {
    return strEnv("OPENAI_API_KEY");
  },
  get chunkTokens() {
    return intEnv("CHUNK_TOKENS", 500);
  },
  get chunkOverlapTokens() {
    return intEnv("CHUNK_OVERLAP_TOKENS", 75);
  },
  get searchTopK() {
    return intEnv("SEARCH_TOP_K", 5);
  },
  get searchMinScore() {
    return floatEnv("SEARCH_MIN_SCORE", 0.35);
  },
  get anthropicApiKey() {
    return strEnv("ANTHROPIC_API_KEY");
  },
  get anthropicModel() {
    return strEnv("ANTHROPIC_MODEL", "claude-opus-5-5");
  },
  get anthropicTimeoutMs() {
    return intEnv("ANTHROPIC_TIMEOUT_MS", 60_000);
  },
  get staffTaskWebhookUrl() {
    return strEnv("STAFF_TASK_WEBHOOK_URL");
  },
  get staffTaskWebhookSecret() {
    return strEnv("STAFF_TASK_WEBHOOK_SECRET");
  },
  get ingestApiToken() {
    return strEnv("INGEST_API_TOKEN");
  },
};
