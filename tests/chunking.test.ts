import { describe, expect, it } from "vitest";
import { chunkMarkdown, embeddingText, estimateTokens, extractTitle, parseSections } from "@/lib/chunking";

const doc = `# Pricing FAQ

Intro line.

## Joining fee

The joining fee is $25.

## Day pass

### Price

A day pass costs $15.
`;

describe("parseSections", () => {
  it("tracks the heading path for each section", () => {
    const sections = parseSections(doc);
    expect(sections.map((s) => s.headings.join(" > "))).toEqual([
      "Pricing FAQ",
      "Pricing FAQ > Joining fee",
      "Pricing FAQ > Day pass > Price",
    ]);
  });

  it("ignores headings inside fenced code blocks", () => {
    const sections = parseSections("# Title\n\n```\n# not a heading\n```\n");
    expect(sections).toHaveLength(1);
    expect(sections[0]!.body).toContain("# not a heading");
  });

  it("resets deeper levels when a shallower heading appears", () => {
    const sections = parseSections("# A\n\n## B\n\n### C\n\ntext c\n\n## D\n\ntext d\n");
    expect(sections.map((s) => s.headings.join(" > "))).toEqual(["A > B > C", "A > D"]);
  });
});

describe("extractTitle", () => {
  it("uses the first level 1 heading", () => {
    expect(extractTitle(doc, "fallback")).toBe("Pricing FAQ");
  });
  it("falls back to the given name", () => {
    expect(extractTitle("no heading here", "pricing-faq")).toBe("pricing-faq");
  });
});

describe("chunkMarkdown", () => {
  it("keeps short sections as single chunks with heading context", () => {
    const chunks = chunkMarkdown(doc, { maxTokens: 500, overlapTokens: 50 });
    expect(chunks).toHaveLength(3);
    expect(chunks[1]).toMatchObject({ index: 1, heading: "Pricing FAQ > Joining fee", content: "The joining fee is $25." });
  });

  it("never crosses a heading boundary", () => {
    const chunks = chunkMarkdown(doc, { maxTokens: 500, overlapTokens: 50 });
    for (const chunk of chunks) expect(chunk.content).not.toMatch(/^#/m);
  });

  it("splits long sections into chunks no larger than maxTokens", () => {
    const paragraphs = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${"word ".repeat(30)}`.trim());
    const md = `# Long\n\n${paragraphs.join("\n\n")}`;
    const chunks = chunkMarkdown(md, { maxTokens: 120, overlapTokens: 30 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const chunk of chunks) expect(chunk.tokenCount).toBeLessThanOrEqual(120);
    expect(chunks.every((c) => c.heading === "Long")).toBe(true);
  });

  it("carries overlap from the previous chunk", () => {
    const paragraphs = Array.from({ length: 6 }, (_, i) => `P${i} ${"x".repeat(150)}`);
    const md = `# T\n\n${paragraphs.join("\n\n")}`;
    const chunks = chunkMarkdown(md, { maxTokens: 100, overlapTokens: 45 });
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      const previousLast = chunks[i - 1]!.content.split("\n\n").pop()!;
      expect(chunks[i]!.content.startsWith(previousLast)).toBe(true);
    }
  });

  it("splits a single oversized paragraph by sentence", () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} has some words in it.`).join(" ");
    const chunks = chunkMarkdown(`# T\n\n${sentences}`, { maxTokens: 60, overlapTokens: 10 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) expect(chunk.tokenCount).toBeLessThanOrEqual(60);
  });

  it("rejects invalid options", () => {
    expect(() => chunkMarkdown(doc, { maxTokens: 100, overlapTokens: 100 })).toThrow();
    expect(() => chunkMarkdown(doc, { maxTokens: 0, overlapTokens: 0 })).toThrow();
  });
});

describe("helpers", () => {
  it("estimates about four characters per token", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });
  it("prefixes the heading path for embedding", () => {
    expect(embeddingText({ heading: "A > B", content: "text" })).toBe("A > B\n\ntext");
  });
});
