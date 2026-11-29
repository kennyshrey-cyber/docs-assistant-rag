/**
 * Structured JSON logger. One JSON object per line so logs can be shipped to
 * any log platform (Vercel, Datadog, Loki) and filtered by field.
 */

type Level = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY_PATTERN = /(api[_-]?key|token|secret|password|authorization)/i;

function minLevel(): Level {
  const value = (process.env.LOG_LEVEL ?? "info").toLowerCase();
  return value in LEVEL_ORDER ? (value as Level) : "info";
}

/** Replaces values of secret-looking keys and turns Error objects into plain data. */
export function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]";
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = SECRET_KEY_PATTERN.test(key) ? "[redacted]" : sanitize(v, depth + 1);
    }
    return out;
  }
  return value;
}

export interface Logger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

export function createLogger(base: Record<string, unknown> = {}): Logger {
  const write = (level: Level, event: string, fields: Record<string, unknown> = {}) => {
    if (process.env.LOG_LEVEL === "silent" || LEVEL_ORDER[level] < LEVEL_ORDER[minLevel()]) return;
    const line = JSON.stringify({
      time: new Date().toISOString(),
      level,
      event,
      ...(sanitize({ ...base, ...fields }) as Record<string, unknown>),
    });
    if (level === "error" || level === "warn") {
      process.stderr.write(line + "\n");
    } else {
      process.stdout.write(line + "\n");
    }
  };
  return {
    debug: (e, f) => write("debug", e, f),
    info: (e, f) => write("info", e, f),
    warn: (e, f) => write("warn", e, f),
    error: (e, f) => write("error", e, f),
    child: (fields) => createLogger({ ...base, ...fields }),
  };
}

export const logger = createLogger({ service: "docs-assistant" });
