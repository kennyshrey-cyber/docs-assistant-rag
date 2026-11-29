import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { runAgent, type CreateMessage } from "@/lib/agent/agent";
import { extractCitations } from "@/lib/agent/citations";
import { NO_ANSWER_MESSAGE } from "@/lib/agent/prompt";
import { createLogger } from "@/lib/logger";
import type { SearchHit } from "@/lib/retrieval";
import type { ToolDeps } from "@/lib/tools";

const logger = createLogger();

type Block = Anthropic.Beta.Messages.BetaContentBlock;

function message(content: Block[], stop_reason: Anthropic.Beta.Messages.BetaStopReason): Anthropic.Beta.Messages.BetaMessage {
  return {
    id: "msg",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  } as unknown as Anthropic.Beta.Messages.BetaMessage;
}

const toolUse = (name: string, input: unknown, id = "tu_1") => ({ type: "tool_use", id, name, input }) as unknown as Block;
const text = (t: string) => ({ type: "text", text: t, citations: null }) as unknown as Block;

/** Scripted model: returns the given responses in order and records each request. */
function scripted(responses: Anthropic.Beta.Messages.BetaMessage[]) {
  const requests: Parameters<CreateMessage>[0][] = [];
  const createMessage: CreateMessage = async (req) => {
    requests.push(structuredClone(req));
    const next = responses.shift();
    if (!next) throw new Error("no more scripted responses");
    return next;
  };
  return { createMessage, requests };
}

const hit: SearchHit = {
  source: "cancellation-and-freeze-policy.md",
  sourcePath: "data/docs/cancellation-and-freeze-policy.md",
  title: "Cancellation and Freeze Policy",
  section: "Freezing a membership",
  content: "A freeze lasts between 1 and 3 months.",
  score: 0.75,
};

function toolDeps(searchResults: SearchHit[]): ToolDeps {
  return {
    search: vi.fn(async () => searchResults),
    loadTimetable: async () => ({ locations: { riverside: { name: "Riverside", classes: { tuesday: [] } } } }),
    staffTasks: {
      insertTask: async () => ({ id: "task-42", createdAt: new Date().toISOString() }),
      setWebhookStatus: async () => undefined,
      logger,
    },
    logger,
  };
}

describe("runAgent", () => {
  it("runs a tool call and returns a cited answer", async () => {
    const { createMessage, requests } = scripted([
      message([toolUse("search_docs", { query: "freeze length" })], "tool_use"),
      message([text("A freeze lasts 1 to 3 months [cancellation-and-freeze-policy.md > Freezing a membership].")], "end_turn"),
    ]);
    const result = await runAgent([{ role: "user", content: "How long can a member freeze?" }], {
      createMessage,
      tools: toolDeps([hit]),
      logger,
    });
    expect(result.noAnswer).toBe(false);
    expect(result.citations).toEqual([{ source: "cancellation-and-freeze-policy.md", heading: "Freezing a membership" }]);
    expect(result.sources[0]).toMatchObject({ source: "cancellation-and-freeze-policy.md", score: 0.75 });
    expect(result.toolCalls).toHaveLength(1);

    // Second request carries the assistant tool_use turn and one user turn with the tool_result.
    const second = requests[1]!.messages;
    expect(second).toHaveLength(3);
    const toolResult = (second[2]!.content as Anthropic.Beta.Messages.BetaToolResultBlockParam[])[0]!;
    expect(toolResult).toMatchObject({ type: "tool_result", tool_use_id: "tu_1" });
    expect(JSON.parse(toolResult.content as string)).toMatchObject({ found: true });
  });

  it("returns all parallel tool results in a single user message", async () => {
    const { createMessage, requests } = scripted([
      message(
        [toolUse("search_docs", { query: "freeze" }, "a"), toolUse("get_class_schedule", { location: "riverside", day: "tuesday" }, "b")],
        "tool_use",
      ),
      message([text("Done [timetable.json > Riverside Tuesday].")], "end_turn"),
    ]);
    await runAgent([{ role: "user", content: "q" }], { createMessage, tools: toolDeps([hit]), logger });
    const results = requests[1]!.messages[2]!.content as Anthropic.Beta.Messages.BetaToolResultBlockParam[];
    expect(results.map((r) => r.tool_use_id)).toEqual(["a", "b"]);
  });

  describe("no-answer threshold", () => {
    it("replies 'I don't know' when search finds nothing above the threshold, even if the model guesses", async () => {
      const { createMessage } = scripted([
        message([toolUse("search_docs", { query: "wifi password" })], "tool_use"),
        message([text("The wifi password is probably gym1234.")], "end_turn"),
      ]);
      const result = await runAgent([{ role: "user", content: "What is the wifi password?" }], {
        createMessage,
        tools: toolDeps([]),
        logger,
      });
      expect(result.noAnswer).toBe(true);
      expect(result.answer).toBe(NO_ANSWER_MESSAGE);
      expect(result.citations).toEqual([]);
    });

    it("replies 'I don't know' when the model answers without using any tool", async () => {
      const { createMessage } = scripted([message([text("Gyms usually open at 6am.")], "end_turn")]);
      const result = await runAgent([{ role: "user", content: "When do you open?" }], {
        createMessage,
        tools: toolDeps([hit]),
        logger,
      });
      expect(result.answer).toBe(NO_ANSWER_MESSAGE);
    });

    it("passes the threshold-filtered empty result to the model as found=false", async () => {
      const { createMessage, requests } = scripted([
        message([toolUse("search_docs", { query: "protein shakes" })], "tool_use"),
        message([text("I don't know.")], "end_turn"),
      ]);
      await runAgent([{ role: "user", content: "Do you sell shakes?" }], { createMessage, tools: toolDeps([]), logger });
      const toolResult = (requests[1]!.messages[2]!.content as Anthropic.Beta.Messages.BetaToolResultBlockParam[])[0]!;
      expect(JSON.parse(toolResult.content as string)).toMatchObject({ found: false });
    });
  });

  it("drops citations to sources that no tool returned", async () => {
    const { createMessage } = scripted([
      message([toolUse("search_docs", { query: "freeze" })], "tool_use"),
      message([text("1 to 3 months [cancellation-and-freeze-policy.md > Freezing a membership] [made-up.md > Nope].")], "end_turn"),
    ]);
    const result = await runAgent([{ role: "user", content: "q" }], { createMessage, tools: toolDeps([hit]), logger });
    expect(result.citations.map((c) => c.source)).toEqual(["cancellation-and-freeze-policy.md"]);
  });

  it("records created task ids", async () => {
    const { createMessage } = scripted([
      message([toolUse("create_staff_task", { title: "Fix gate", details: "Gate stuck", priority: "high" })], "tool_use"),
      message([text("Created task task-42.")], "end_turn"),
    ]);
    const result = await runAgent([{ role: "user", content: "Log a task" }], { createMessage, tools: toolDeps([]), logger });
    expect(result.createdTaskIds).toEqual(["task-42"]);
    expect(result.noAnswer).toBe(false);
  });

  it("stops after maxTurns", async () => {
    const loop = Array.from({ length: 3 }, () => message([toolUse("search_docs", { query: "x y" })], "tool_use"));
    const { createMessage } = scripted(loop);
    const result = await runAgent([{ role: "user", content: "q" }], { createMessage, tools: toolDeps([hit]), logger, maxTurns: 3 });
    expect(result.stopReason).toBe("max_turns");
  });

  it("propagates errors from the model call", async () => {
    const createMessage: CreateMessage = async () => {
      throw new Error("boom");
    };
    await expect(runAgent([{ role: "user", content: "q" }], { createMessage, tools: toolDeps([]), logger })).rejects.toThrow("boom");
  });
});

describe("extractCitations", () => {
  it("parses and deduplicates citations", () => {
    expect(extractCitations("a [x.md > H1] b [x.md > H1] c [timetable.json > Riverside Monday] d [y.md]")).toEqual([
      { source: "x.md", heading: "H1" },
      { source: "timetable.json", heading: "Riverside Monday" },
      { source: "y.md", heading: "" },
    ]);
  });
});
