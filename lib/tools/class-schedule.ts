import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ToolOutcome } from "./types";

export const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;

export const classScheduleInput = z.object({
  location: z.string().trim().min(1).max(50),
  day: z.string().trim().min(1).max(20),
});

interface ClassEntry {
  time: string;
  class: string;
  instructor: string;
  studio: string;
}

export interface Timetable {
  locations: Record<string, { name: string; classes: Partial<Record<(typeof DAYS)[number], ClassEntry[]>> }>;
}

export type TimetableLoader = () => Promise<Timetable>;

let cached: { file: string; data: Timetable } | undefined;

/** Reads data/timetable.json. Pass a path in tests to load another file. */
export function fileTimetableLoader(file?: string): TimetableLoader {
  return async () => {
    const resolved = file ? path.resolve(file) : path.join(process.cwd(), "data", "timetable.json");
    if (cached?.file !== resolved) {
      cached = { file: resolved, data: JSON.parse(await readFile(resolved, "utf8")) as Timetable };
    }
    return cached.data;
  };
}

export async function classScheduleTool(input: z.infer<typeof classScheduleInput>, load: TimetableLoader): Promise<ToolOutcome> {
  const timetable = await load();
  const locationKey = input.location.toLowerCase().replace(/\s+/g, "");
  const day = input.day.toLowerCase() as (typeof DAYS)[number];
  const location = timetable.locations[locationKey];

  if (!location) {
    const valid = Object.values(timetable.locations).map((l) => l.name);
    return {
      result: { error: `Unknown location "${input.location}". Valid locations: ${valid.join(", ")}.` },
      isError: true,
      summary: `get_class_schedule: unknown location ${input.location}`,
      grounding: {},
    };
  }
  if (!DAYS.includes(day)) {
    return {
      result: { error: `Unknown day "${input.day}". Use a day name such as "monday".` },
      isError: true,
      summary: `get_class_schedule: unknown day ${input.day}`,
      grounding: {},
    };
  }

  const classes = [...(location.classes[day] ?? [])].sort((a, b) => a.time.localeCompare(b.time));
  return {
    result: {
      source: "timetable.json",
      citation: `timetable.json > ${location.name} ${day[0]!.toUpperCase()}${day.slice(1)}`,
      location: location.name,
      day,
      classes,
      note: classes.length === 0 ? "No classes are scheduled at this location on this day." : undefined,
    },
    isError: false,
    summary: `get_class_schedule(${location.name}, ${day}): ${classes.length} classes`,
    grounding: { schedule: true },
  };
}
