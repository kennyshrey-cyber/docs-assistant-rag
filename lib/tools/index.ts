import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { DependencyError } from "../errors";
import type { Logger } from "../logger";
import { classScheduleInput, classScheduleTool, DAYS, type TimetableLoader } from "./class-schedule";
import { searchDocsInput, searchDocsTool, type SearchFn } from "./search-docs";
import { staffTaskInput, staffTaskTool, type StaffTaskDeps } from "./staff-task";
import type { ToolOutcome } from "./types";

export type { ToolOutcome } from "./types";

export const TOOL_DEFINITIONS: Anthropic.Beta.Messages.BetaTool[] = [
  {
    name: "search_docs",
    description:
      "Search Northside Fitness Group's internal documents (membership terms, cancellation and freeze policy, pricing, staff onboarding, incident reporting, door access, holiday hours, guest passes, equipment maintenance, class booking rules). Returns the most relevant sections with a citation string, or found=false when nothing is relevant enough. Call this before answering any policy, price or procedure question. Use a short, specific query.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, in plain words." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "get_class_schedule",
    description:
      "Get the classes scheduled at one club on one day of the week, from the structured timetable. Use this for any question about which classes run when, instead of search_docs.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        location: { type: "string", enum: ["riverside", "hillcrest", "docklands"], description: "Club name." },
        day: { type: "string", enum: [...DAYS], description: "Day of the week." },
      },
      required: ["location", "day"],
      additionalProperties: false,
    },
  },
  {
    name: "create_staff_task",
    description:
      "Create a task for the staff team (for example a maintenance job, a follow-up call, or a facilities request). It is saved to the task list and the team is notified. Only call this when the user clearly asks for a task to be created or logged. Follow any priority guidance in the documents, for example safety faults are high priority.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short summary of the task, under 100 characters." },
        details: { type: "string", description: "Everything the person doing the task needs to know." },
        priority: { type: "string", enum: ["low", "medium", "high"] },
      },
      required: ["title", "details", "priority"],
      additionalProperties: false,
    },
  },
];

export interface ToolDeps {
  search: SearchFn;
  loadTimetable: TimetableLoader;
  staffTasks: StaffTaskDeps;
  logger: Logger;
}

function invalidInput(name: string, error: z.ZodError): ToolOutcome {
  return {
    result: { error: `Invalid input for ${name}: ${error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` },
    isError: true,
    summary: `${name}: invalid input`,
    grounding: {},
  };
}

/**
 * Validates the input and runs one tool. Bad input and unknown tools go back
 * to Claude as an error result so it can correct itself. A DependencyError
 * (database or embeddings down) is rethrown: the request cannot be answered
 * reliably, so the route returns a clear "service unavailable" message.
 */
export async function executeTool(name: string, rawInput: unknown, deps: ToolDeps): Promise<ToolOutcome> {
  const started = Date.now();
  let outcome: ToolOutcome;
  try {
    switch (name) {
      case "search_docs": {
        const parsed = searchDocsInput.safeParse(rawInput);
        outcome = parsed.success ? await searchDocsTool(parsed.data, deps.search) : invalidInput(name, parsed.error);
        break;
      }
      case "get_class_schedule": {
        const parsed = classScheduleInput.safeParse(rawInput);
        outcome = parsed.success ? await classScheduleTool(parsed.data, deps.loadTimetable) : invalidInput(name, parsed.error);
        break;
      }
      case "create_staff_task": {
        const parsed = staffTaskInput.safeParse(rawInput);
        outcome = parsed.success ? await staffTaskTool(parsed.data, deps.staffTasks) : invalidInput(name, parsed.error);
        break;
      }
      default:
        outcome = { result: { error: `Unknown tool ${name}` }, isError: true, summary: `unknown tool ${name}`, grounding: {} };
    }
  } catch (error) {
    if (error instanceof DependencyError) throw error;
    deps.logger.error("tool.failed", { tool: name, error });
    outcome = { result: { error: `${name} failed unexpectedly.` }, isError: true, summary: `${name}: failed`, grounding: {} };
  }
  deps.logger.info("tool.call", { tool: name, ms: Date.now() - started, isError: outcome.isError, summary: outcome.summary });
  return outcome;
}
