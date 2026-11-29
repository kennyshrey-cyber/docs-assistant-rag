import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { runAgent } from "@/lib/agent/agent";
import { createAnthropicMessage } from "@/lib/agent/anthropic";
import { createToolDeps } from "@/lib/agent/deps";
import { DependencyError } from "@/lib/errors";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bodySchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(20)
    .refine((m) => m[m.length - 1]?.role === "user", "The last message must be from the user"),
});

export async function POST(request: Request) {
  const requestId = randomUUID();
  const log = logger.child({ requestId, route: "/api/chat" });
  const started = Date.now();

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch (error) {
    log.warn("chat.bad_request", { error });
    return NextResponse.json({ error: "Invalid request body.", requestId }, { status: 400 });
  }

  try {
    const result = await runAgent(body.messages, {
      createMessage: createAnthropicMessage(log),
      tools: createToolDeps(log),
      logger: log,
    });
    log.info("chat.ok", { ms: Date.now() - started, noAnswer: result.noAnswer, toolCalls: result.toolCalls.length });
    return NextResponse.json({ ...result, requestId });
  } catch (error) {
    if (error instanceof DependencyError) {
      log.error("chat.dependency_down", { dependency: error.dependency, error, cause: error.cause, ms: Date.now() - started });
      return NextResponse.json(
        { error: error.userMessage, dependency: error.dependency, requestId },
        { status: 503, headers: { "retry-after": "30" } },
      );
    }
    log.error("chat.failed", { error, ms: Date.now() - started });
    return NextResponse.json(
      { error: "Something went wrong on our side. Please try again. If it keeps happening, quote this reference.", requestId },
      { status: 500 },
    );
  }
}
