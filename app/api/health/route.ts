import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liveness and dependency check for uptime monitors. Reports what is down without exposing secrets. */
export async function GET() {
  const checks: Record<string, "ok" | "down" | "not_configured"> = {
    database: "down",
    anthropic: config.anthropicApiKey ? "ok" : "not_configured",
    webhook: config.staffTaskWebhookUrl ? "ok" : "not_configured",
  };
  let chunks = 0;
  try {
    const { rows } = await query<{ count: string }>("select count(*)::text as count from chunks", [], "db.health");
    chunks = Number(rows[0]?.count ?? 0);
    checks.database = "ok";
  } catch {
    checks.database = "down";
  }
  const healthy = checks.database === "ok" && checks.anthropic === "ok";
  return NextResponse.json(
    { status: healthy ? "ok" : "degraded", checks, chunks, embeddingProvider: config.embeddingProvider },
    { status: healthy ? 200 : 503 },
  );
}
