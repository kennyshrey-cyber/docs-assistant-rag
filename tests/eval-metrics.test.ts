import { describe, expect, it } from "vitest";
import { checkAnswer, rankOf, summariseRetrieval, type RetrievalResult } from "@/lib/eval/metrics";

const r = (id: string, expected: string | null, retrieved: string[]): RetrievalResult => ({
  id,
  question: id,
  expected_source: expected,
  retrieved,
  topScore: retrieved.length ? 0.5 : null,
  rank: expected ? rankOf(retrieved, expected) : null,
});

describe("summariseRetrieval", () => {
  it("computes hit@3, hit@5, MRR and out-of-scope accuracy", () => {
    const summary = summariseRetrieval([
      r("a", "x.md", ["x.md", "y.md"]),
      r("b", "x.md", ["y.md", "y.md", "y.md", "x.md"]),
      r("c", "x.md", ["y.md"]),
      r("d", "x.md", ["y.md", "x.md"]),
      r("oos", null, []),
      r("oos2", null, ["y.md"]),
    ]);
    expect(summary).toEqual({ questions: 4, hitAt3: 0.5, hitAt5: 0.75, mrr: 0.438, outOfScope: 2, outOfScopeCorrect: 1 });
  });
});

describe("checkAnswer", () => {
  const q = { id: "q1", question: "?", expected_source: "pricing-faq.md" };

  it("flags an in-scope answer with no citations", () => {
    expect(checkAnswer(q, { answer: "It is $25.", citations: [], noAnswer: false }).flaggedNoCitation).toBe(true);
  });

  it("does not flag a cited answer and checks the expected source", () => {
    const result = checkAnswer(q, { answer: "x", citations: [{ source: "pricing-faq.md", heading: "Fees" }], noAnswer: false });
    expect(result).toMatchObject({ flaggedNoCitation: false, citesExpectedSource: true });
  });

  it("does not flag an honest I-don't-know", () => {
    expect(checkAnswer(q, { answer: "I don't know.", citations: [], noAnswer: true }).flaggedNoCitation).toBe(false);
  });
});
