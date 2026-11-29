import { describe, expect, it } from "vitest";
import { createLogger } from "@/lib/logger";
import { resolveDocPath } from "@/lib/ingest/load-docs";
import { ingestRequestSchema, normaliseSourcePath } from "@/lib/ingest/service";

describe("resolveDocPath", () => {
  it("accepts files inside the docs folder", () => {
    expect(resolveDocPath("data/docs", "pricing-faq.md")).toMatch(/data\/docs\/pricing-faq\.md$/);
    expect(resolveDocPath("data/docs", "data/docs/pricing-faq.md")).toMatch(/data\/docs\/pricing-faq\.md$/);
  });

  it("rejects path traversal and non-markdown files", () => {
    expect(() => resolveDocPath("data/docs", "../../package.json")).toThrow();
    expect(() => resolveDocPath("data/docs", "data/docs/../../.env.md")).toThrow();
    expect(() => resolveDocPath("data/docs", "data/timetable.json")).toThrow();
  });
});

describe("normaliseSourcePath", () => {
  it("returns the repo-relative path used as the document key", () => {
    expect(normaliseSourcePath("data/docs", "pricing-faq.md")).toBe("data/docs/pricing-faq.md");
  });
});

describe("ingestRequestSchema", () => {
  it("accepts the three request shapes", () => {
    expect(ingestRequestSchema.safeParse({ all: true }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ source_path: "a.md", content: "# A" }).success).toBe(true);
    expect(ingestRequestSchema.safeParse({ source_path: "a.md", deleted: true }).success).toBe(true);
  });
  it("rejects an empty body", () => {
    expect(ingestRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe("handleIngestRequest", () => {
  it("deletes a document through the store", async () => {
    const { handleIngestRequest } = await import("@/lib/ingest/service");
    const { createMemoryStore } = await import("./helpers/memory-store");
    const memory = createMemoryStore();
    await memory.store.transaction((tx) => tx.upsertDocument({ sourcePath: "data/docs/old.md", title: "Old", contentHash: "h" }));
    const result = await handleIngestRequest(
      { source_path: "old.md", deleted: true },
      { logger: createLogger(), store: memory.store, docsDir: "data/docs" },
    );
    expect(result).toEqual({ action: "deleted", sourcePath: "data/docs/old.md", existed: true });
    expect(memory.documents).toHaveLength(0);
  });
});
