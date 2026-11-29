import type { Logger } from "../logger";
import type { SearchHit } from "../retrieval";

export interface ToolOutcome {
  /** JSON sent back to Claude as the tool_result content. */
  result: unknown;
  isError: boolean;
  /** Short line for logs and the chat UI. */
  summary: string;
  /** What this call contributed as evidence for the answer. */
  grounding: {
    hits?: SearchHit[];
    schedule?: boolean;
    taskId?: string;
  };
}

export interface ToolContext {
  logger: Logger;
}
