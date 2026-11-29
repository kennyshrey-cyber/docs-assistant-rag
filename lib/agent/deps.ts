import { config } from "../config";
import { getEmbeddingProvider } from "../embeddings";
import type { Logger } from "../logger";
import { searchChunks } from "../retrieval";
import { fileTimetableLoader } from "../tools/class-schedule";
import type { ToolDeps } from "../tools";
import { pgTaskStore } from "../tools/staff-task";

/** Wires the tools to the real database, embedding model, timetable file and webhook. */
export function createToolDeps(logger: Logger): ToolDeps {
  return {
    search: (q) => searchChunks(q, { embedder: getEmbeddingProvider() }),
    loadTimetable: fileTimetableLoader(),
    staffTasks: {
      ...pgTaskStore,
      webhookUrl: config.staffTaskWebhookUrl || undefined,
      webhookSecret: config.staffTaskWebhookSecret || undefined,
      logger,
    },
    logger,
  };
}
