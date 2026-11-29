import { describe, expect, it, vi } from "vitest";
import { searchChunks, sectionFromHeading, type MatchFn } from "@/lib/retrieval";
import type { EmbeddingProvider } from "@/lib/embeddings/types";

const embedder: EmbeddingProvider = { id: "fake", dimensions: 3, embed: async (t) => t.map(() => [1, 0, 0]) };

describe("searchChunks", () => {
  it("passes the threshold to the database and maps rows to hits", async () => {
    const match: MatchFn = vi.fn(async () => [
      { source_path: "data/docs/pricing-faq.md", title: "Pricing FAQ", heading: "Pricing FAQ > Is there a joining fee?", content: "$25", similarity: 0.81234 },
    ]);
    const hits = await searchChunks("joining fee", { embedder, topK: 3, minScore: 0.35, match });
    expect(match).toHaveBeenCalledWith({ embedding: [1, 0, 0], topK: 3, minScore: 0.35, model: "fake" });
    expect(hits).toEqual([
      { source: "pricing-faq.md", sourcePath: "data/docs/pricing-faq.md", title: "Pricing FAQ", section: "Is there a joining fee?", content: "$25", score: 0.8123 },
    ]);
  });

  it("drops anything below the minimum score, so weak matches count as no answer", async () => {
    const match: MatchFn = async () => [
      { source_path: "data/docs/a.md", title: "A", heading: "A > B", content: "x", similarity: 0.2 },
    ];
    expect(await searchChunks("unrelated", { embedder, minScore: 0.35, match })).toEqual([]);
  });
});

describe("sectionFromHeading", () => {
  it("removes the document title from the heading path", () => {
    expect(sectionFromHeading("Doc > Part > Sub", "Doc")).toBe("Part > Sub");
    expect(sectionFromHeading("Doc", "Doc")).toBe("Doc");
  });
});
