/**
 * Tool-use loop on the Anthropic Messages API.
 *
 * Claude decides which tools to call. We run them, send the results back and
 * repeat until Claude gives a final answer or the turn limit is reached.
 * After the loop a deterministic guard enforces the no-answer rule: if no
 * tool produced any evidence, the user gets a fixed "I don't know" reply
 * whatever the model wrote.
 */
import type Anthropic from "@anthropic-ai/sdk";
import type { Logger } from "../logger";
import type { SearchHit } from "../retrieval";
import { executeTool, TOOL_DEFINITIONS, type ToolDeps, type ToolOutcome } from "../tools";
import { extractCitations, type Citation } from "./citations";
import { NO_ANSWER_MESSAGE, SYSTEM_PROMPT } from "./prompt";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;
type BetaToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;

export interface CreateMessageRequest {
  system: string;
  messages: BetaMessageParam[];
  tools: Anthropic.Beta.Messages.BetaTool[];
}

export type CreateMessage = (request: CreateMessageRequest) => Promise<BetaMessage>;

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ToolCallRecord {
  name: string;
  input: unknown;
  isError: boolean;
  summary: string;
}

export interface SourceRef {
  source: string;
  heading: string;
  score: number;
}

export interface AgentResult {
  answer: string;
  citations: Citation[];
  sources: SourceRef[];
  toolCalls: ToolCallRecord[];
  noAnswer: boolean;
  stopReason: string | null;
  usage: { inputTokens: number; outputTokens: number };
  createdTaskIds: string[];
}

export interface AgentDeps {
  createMessage: CreateMessage;
  tools: ToolDeps;
  logger: Logger;
  maxTurns?: number;
}

function textOf(message: BetaMessage): string {
  return message.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

export async function runAgent(history: ChatTurn[], deps: AgentDeps): Promise<AgentResult> {
  const { createMessage, tools, logger, maxTurns = 6 } = deps;
  const messages: BetaMessageParam[] = history.map((t) => ({ role: t.role, content: t.content }));
  const toolCalls: ToolCallRecord[] = [];
  const hits: SearchHit[] = [];
  const createdTaskIds: string[] = [];
  let scheduleUsed = false;
  const usage = { inputTokens: 0, outputTokens: 0 };

  let final: BetaMessage | undefined;
  for (let turn = 0; turn < maxTurns; turn++) {
    const response = await createMessage({ system: SYSTEM_PROMPT, messages, tools: TOOL_DEFINITIONS });
    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    // Append the full content (including thinking blocks) unchanged, as the API requires.
    messages.push({ role: "assistant", content: response.content });
    logger.debug("agent.turn", { turn, stopReason: response.stop_reason });

    if (response.stop_reason === "pause_turn") continue;
    if (response.stop_reason !== "tool_use") {
      final = response;
      break;
    }

    const toolUses = response.content.filter((b): b is BetaToolUseBlock => b.type === "tool_use");
    // Run parallel tool calls together and return all results in one user message.
    const outcomes: ToolOutcome[] = await Promise.all(toolUses.map((t) => executeTool(t.name, t.input, tools)));
    const results: BetaToolResultBlockParam[] = toolUses.map((t, i) => {
      const outcome = outcomes[i]!;
      toolCalls.push({ name: t.name, input: t.input, isError: outcome.isError, summary: outcome.summary });
      hits.push(...(outcome.grounding.hits ?? []));
      if (outcome.grounding.schedule) scheduleUsed = true;
      if (outcome.grounding.taskId) createdTaskIds.push(outcome.grounding.taskId);
      return {
        type: "tool_result",
        tool_use_id: t.id,
        content: JSON.stringify(outcome.result),
        is_error: outcome.isError || undefined,
      };
    });
    messages.push({ role: "user", content: results });
  }

  const sources = dedupeSources(hits);
  const grounded = hits.length > 0 || scheduleUsed || createdTaskIds.length > 0;
  const stopReason = final?.stop_reason ?? "max_turns";

  let answer: string;
  if (!final) {
    answer = "I couldn't finish answering that within the step limit. Please try a simpler or more specific question.";
  } else if (final.stop_reason === "refusal") {
    answer = "I can't help with that request.";
  } else if (!grounded) {
    answer = NO_ANSWER_MESSAGE;
  } else {
    answer = textOf(final) || NO_ANSWER_MESSAGE;
    if (final.stop_reason === "max_tokens") answer += "\n\n(Answer cut short. Ask a narrower question for the full detail.)";
  }

  // Keep only citations that point at something a tool actually returned.
  const allowed = new Set([...sources.map((s) => s.source), ...(scheduleUsed ? ["timetable.json"] : [])]);
  const citations = extractCitations(answer).filter((c) => allowed.has(c.source));
  const noAnswer = answer === NO_ANSWER_MESSAGE;

  logger.info("agent.done", {
    stopReason,
    toolCalls: toolCalls.length,
    sources: sources.length,
    citations: citations.length,
    noAnswer,
    ...usage,
  });
  return { answer, citations, sources, toolCalls, noAnswer, stopReason, usage, createdTaskIds };
}

function dedupeSources(hits: SearchHit[]): SourceRef[] {
  const best = new Map<string, SourceRef>();
  for (const h of hits) {
    const key = `${h.source}|${h.section}`;
    const existing = best.get(key);
    if (!existing || existing.score < h.score) best.set(key, { source: h.source, heading: h.section, score: h.score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}
