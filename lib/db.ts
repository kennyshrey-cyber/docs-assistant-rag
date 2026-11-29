import pg from "pg";
import { config } from "./config";
import { DependencyError } from "./errors";
import { logger } from "./logger";
import { withRetry, withTimeout } from "./retry";

let pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
  if (!config.databaseUrl) {
    throw new DependencyError("database", "DATABASE_URL is not set");
  }
  if (!pool) {
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 5,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      // Stop a slow query from holding a serverless function open.
      statement_timeout: 10_000,
    });
    pool.on("error", (err) => logger.error("db.pool_error", { error: err }));
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = undefined;
    await p.end();
  }
}

/** Postgres error codes for problems in our SQL or data. Retrying will not help. */
function isPermanentPgError(error: unknown): boolean {
  const code = (error as { code?: string } | undefined)?.code;
  if (!code) return false;
  // Class 22 data exception, 23 constraint violation, 42 syntax or missing object.
  return code.startsWith("22") || code.startsWith("23") || code.startsWith("42");
}

/**
 * Runs a read-style query with retries and a timeout. Connection failures
 * become a DependencyError so the API can show a clear message.
 */
export async function query<R extends pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
  label = "db.query",
): Promise<pg.QueryResult<R>> {
  try {
    return await withRetry(() => withTimeout(getPool().query<R>(text, params), 12_000, label), {
      retries: 2,
      baseDelayMs: 200,
      isRetryable: (error) => !isPermanentPgError(error),
      onRetry: ({ attempt, delayMs, error }) => logger.warn("db.retry", { label, attempt, delayMs, error }),
    });
  } catch (error) {
    if (error instanceof DependencyError || isPermanentPgError(error)) throw error;
    throw new DependencyError("database", `${label} failed`, { cause: error });
  }
}
