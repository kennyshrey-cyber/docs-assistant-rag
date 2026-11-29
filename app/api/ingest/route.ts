import { randomUUID, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { DependencyError } from "@/lib/errors";
import { handleIngestRequest, ingestRequestSchema } from "@/lib/ingest/service";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorised(request: Request): boolean {
  const expected = config.ingestApiToken;
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Re-ingests one document, all documents, or removes one. Called by the n8n
 * doc-sync workflow when a doc changes in Git.
 *
 *   { "source_path": "data/docs/pricing-faq.md", "content": "# ..." }  upsert with pushed content
 *   { "source_path": "data/docs/pricing-faq.md" }                       upsert from the file on disk
 *   { "source_path": "data/docs/old.md", "deleted": true }              remove from the index
 *   { "all": true }                                                     full sync with pruning
 */
export async function POST(request: Request) {
  const requestId = randomUUID();
  const log = logger.child({ requestId, route: "/api/ingest" });

  if (!config.ingestApiToken) {
    return NextResponse.json({ error: "Ingest API is disabled. Set INGEST_API_TOKEN to enable it.", requestId }, { status: 503 });
  }
  if (!authorised(request)) {
    log.warn("ingest.unauthorised");
    return NextResponse.json({ error: "Unauthorised.", requestId }, { status: 401 });
  }

  const parsed = ingestRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body.", issues: parsed.error.issues, requestId }, { status: 400 });
  }

  try {
    const result = await handleIngestRequest(parsed.data, { logger: log });
    log.info("ingest.api_ok", { action: result.action });
    return NextResponse.json({ ...result, requestId });
  } catch (error) {
    if (error instanceof DependencyError) {
      log.error("ingest.dependency_down", { dependency: error.dependency, error, cause: error.cause });
      return NextResponse.json({ error: error.userMessage, dependency: error.dependency, requestId }, { status: 503 });
    }
    const message = error instanceof Error ? error.message : "unknown error";
    if (/inside|ENOENT/.test(message)) {
      return NextResponse.json({ error: message.includes("ENOENT") ? "Document not found." : message, requestId }, { status: 400 });
    }
    log.error("ingest.api_failed", { error });
    return NextResponse.json({ error: "Ingest failed.", requestId }, { status: 500 });
  }
}
