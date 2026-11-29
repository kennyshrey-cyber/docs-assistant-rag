import { describe, expect, it, vi } from "vitest";
import { createLogger } from "@/lib/logger";
import { DependencyError } from "@/lib/errors";
import { executeTool, TOOL_DEFINITIONS, type ToolDeps } from "@/lib/tools";
import { classScheduleTool, type Timetable } from "@/lib/tools/class-schedule";
import { staffTaskTool, type StaffTaskDeps } from "@/lib/tools/staff-task";
import type { SearchHit } from "@/lib/retrieval";

const silent = createLogger();

const timetable: Timetable = {
  locations: {
    riverside: {
      name: "Riverside",
      classes: {
        monday: [
          { time: "18:00", class: "Pump & Tone", instructor: "Coach J", studio: "Main" },
          { time: "06:30", class: "Spin 45", instructor: "Coach A", studio: "Spin" },
        ],
        sunday: [],
      },
    },
  },
};

const hit: SearchHit = {
  source: "pricing-faq.md",
  sourcePath: "data/docs/pricing-faq.md",
  title: "Pricing FAQ",
  section: "Is there a joining fee?",
  content: "The joining fee is $25.",
  score: 0.82,
};

function taskDeps(overrides: Partial<StaffTaskDeps> = {}): StaffTaskDeps & { statuses: string[] } {
  const statuses: string[] = [];
  return {
    statuses,
    insertTask: vi.fn(async () => ({ id: "task-1", createdAt: "2026-11-29T00:00:00.000Z" })),
    setWebhookStatus: vi.fn(async (_id: string, status: string) => void statuses.push(status)),
    logger: silent,
    sleep: async () => undefined,
    ...overrides,
  };
}

function deps(overrides: Partial<ToolDeps> = {}): ToolDeps {
  return {
    search: async () => [hit],
    loadTimetable: async () => timetable,
    staffTasks: taskDeps(),
    logger: silent,
    ...overrides,
  };
}

describe("tool definitions", () => {
  it("defines the three tools with strict schemas", () => {
    expect(TOOL_DEFINITIONS.map((t) => t.name)).toEqual(["search_docs", "get_class_schedule", "create_staff_task"]);
    for (const tool of TOOL_DEFINITIONS) {
      expect(tool.strict).toBe(true);
      expect(tool.input_schema.additionalProperties).toBe(false);
    }
  });
});

describe("search_docs", () => {
  it("returns results with citation strings", async () => {
    const out = await executeTool("search_docs", { query: "joining fee" }, deps());
    expect(out.isError).toBe(false);
    expect(out.result).toMatchObject({
      found: true,
      results: [{ citation: "pricing-faq.md > Is there a joining fee?", score: 0.82 }],
    });
    expect(out.grounding.hits).toHaveLength(1);
  });

  it("returns found=false when nothing is above the threshold", async () => {
    const out = await executeTool("search_docs", { query: "wifi password" }, deps({ search: async () => [] }));
    expect(out.result).toMatchObject({ found: false });
    expect(out.grounding.hits).toEqual([]);
  });

  it("rejects an empty query as invalid input", async () => {
    const out = await executeTool("search_docs", { query: "" }, deps());
    expect(out.isError).toBe(true);
  });

  it("rethrows dependency failures so the route can return 503", async () => {
    const search = async () => {
      throw new DependencyError("database", "down");
    };
    await expect(executeTool("search_docs", { query: "fees" }, deps({ search }))).rejects.toBeInstanceOf(DependencyError);
  });
});

describe("get_class_schedule", () => {
  it("returns classes sorted by time with a citation", async () => {
    const out = await classScheduleTool({ location: "Riverside", day: "Monday" }, async () => timetable);
    expect(out.isError).toBe(false);
    expect(out.result).toMatchObject({
      citation: "timetable.json > Riverside Monday",
      classes: [{ time: "06:30" }, { time: "18:00" }],
    });
    expect(out.grounding.schedule).toBe(true);
  });

  it("says when there are no classes", async () => {
    const out = await classScheduleTool({ location: "riverside", day: "sunday" }, async () => timetable);
    expect(out.result).toMatchObject({ classes: [], note: expect.stringContaining("No classes") });
  });

  it("returns an error for an unknown location or day", async () => {
    expect((await classScheduleTool({ location: "Mars", day: "monday" }, async () => timetable)).isError).toBe(true);
    expect((await classScheduleTool({ location: "riverside", day: "someday" }, async () => timetable)).isError).toBe(true);
  });

  it("reads the real timetable file", async () => {
    const { fileTimetableLoader } = await import("@/lib/tools/class-schedule");
    const out = await classScheduleTool({ location: "docklands", day: "monday" }, fileTimetableLoader("data/timetable.json"));
    expect((out.result as { classes: unknown[] }).classes.length).toBeGreaterThan(0);
  });
});

describe("create_staff_task", () => {
  const input = { title: "Fix cable on machine 14", details: "Frayed cable at Docklands", priority: "high" as const };

  it("saves the task without a webhook configured", async () => {
    const d = taskDeps();
    const out = await staffTaskTool(input, d);
    expect(d.insertTask).toHaveBeenCalledWith(input);
    expect(out.result).toMatchObject({ created: true, task_id: "task-1", notification: "not_configured" });
    expect(d.setWebhookStatus).not.toHaveBeenCalled();
  });

  it("posts to the webhook with the secret header", async () => {
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));
    const d = taskDeps({ webhookUrl: "https://n8n.example.test/webhook/staff-task", webhookSecret: "s3cret", fetchImpl });
    const out = await staffTaskTool(input, d);
    expect(out.result).toMatchObject({ notification: "sent" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://n8n.example.test/webhook/staff-task");
    expect((init.headers as Record<string, string>)["x-webhook-secret"]).toBe("s3cret");
    expect(JSON.parse(init.body as string)).toMatchObject({ event: "staff_task.created", task: { id: "task-1", priority: "high" } });
    expect(d.statuses).toEqual(["sent"]);
  });

  it("retries the webhook, then keeps the task and reports the failure", async () => {
    const fetchImpl = vi.fn(async () => new Response("err", { status: 502 }));
    const d = taskDeps({ webhookUrl: "https://n8n.example.test/webhook/staff-task", fetchImpl });
    const out = await staffTaskTool(input, d);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(out.isError).toBe(false);
    expect(out.result).toMatchObject({ created: true, notification: "failed" });
    expect(d.statuses).toEqual(["failed"]);
  });

  it("rejects an invalid priority through executeTool", async () => {
    const out = await executeTool("create_staff_task", { ...input, priority: "urgent" }, deps());
    expect(out.isError).toBe(true);
  });
});

describe("executeTool", () => {
  it("returns an error result for an unknown tool", async () => {
    const out = await executeTool("delete_everything", {}, deps());
    expect(out.isError).toBe(true);
  });
});
