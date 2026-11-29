import { z } from "zod";
import { query } from "../db";
import { logger as rootLogger, type Logger } from "../logger";
import { withRetry, withTimeout } from "../retry";
import type { ToolOutcome } from "./types";

export const staffTaskInput = z.object({
  title: z.string().trim().min(3).max(200),
  details: z.string().trim().max(4000).default(""),
  priority: z.enum(["low", "medium", "high"]),
});

export type StaffTaskInput = z.infer<typeof staffTaskInput>;

export interface CreatedTask {
  id: string;
  createdAt: string;
}

export type WebhookStatus = "not_configured" | "sent" | "failed";

export interface StaffTaskDeps {
  insertTask(input: StaffTaskInput): Promise<CreatedTask>;
  setWebhookStatus(id: string, status: WebhookStatus): Promise<void>;
  webhookUrl?: string;
  webhookSecret?: string;
  fetchImpl?: typeof fetch;
  logger?: Logger;
  /** Injected in tests to skip real backoff delays. */
  sleep?: (ms: number) => Promise<void>;
}

export const pgTaskStore: Pick<StaffTaskDeps, "insertTask" | "setWebhookStatus"> = {
  async insertTask({ title, details, priority }) {
    const { rows } = await query<{ id: string; created_at: Date }>(
      "insert into staff_tasks (title, details, priority) values ($1, $2, $3) returning id, created_at",
      [title, details, priority],
      "db.insert_task",
    );
    return { id: rows[0]!.id, createdAt: rows[0]!.created_at.toISOString() };
  },
  async setWebhookStatus(id, status) {
    await query("update staff_tasks set webhook_status = $2 where id = $1", [id, status], "db.task_webhook_status");
  },
};

/**
 * Writes the task to Postgres first so it is never lost, then notifies the
 * webhook (for example an n8n workflow that emails the team). A webhook
 * failure is reported back but does not undo the task.
 */
export async function staffTaskTool(input: StaffTaskInput, deps: StaffTaskDeps): Promise<ToolOutcome> {
  const log = deps.logger ?? rootLogger;
  const task = await deps.insertTask(input);
  let webhook: WebhookStatus = "not_configured";

  if (deps.webhookUrl) {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const payload = { event: "staff_task.created", task: { id: task.id, ...input, created_at: task.createdAt } };
    try {
      await withRetry(
        async () => {
          const response = await withTimeout(
            fetchImpl(deps.webhookUrl!, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                ...(deps.webhookSecret ? { "x-webhook-secret": deps.webhookSecret } : {}),
              },
              body: JSON.stringify(payload),
            }),
            5_000,
            "staff_task.webhook",
          );
          if (!response.ok) throw new Error(`webhook returned ${response.status}`);
        },
        {
          retries: 2,
          baseDelayMs: 250,
          sleep: deps.sleep,
          onRetry: ({ attempt, delayMs, error }) => log.warn("staff_task.webhook_retry", { attempt, delayMs, error }),
        },
      );
      webhook = "sent";
    } catch (error) {
      webhook = "failed";
      log.error("staff_task.webhook_failed", { taskId: task.id, error });
    }
    await deps.setWebhookStatus(task.id, webhook).catch((error) =>
      log.warn("staff_task.webhook_status_update_failed", { taskId: task.id, error }),
    );
  }

  return {
    result: {
      created: true,
      task_id: task.id,
      title: input.title,
      priority: input.priority,
      notification: webhook,
      note:
        webhook === "failed"
          ? "The task was saved, but the notification webhook did not respond. Tell the user the team was not notified automatically."
          : undefined,
    },
    isError: false,
    summary: `create_staff_task: ${input.priority} "${input.title}" (${task.id}), webhook ${webhook}`,
    grounding: { taskId: task.id },
  };
}
