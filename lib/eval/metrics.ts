export interface EvalQuestion {
  id: string;
  question: string;
  /** File name of the doc that holds the answer, or null for an out-of-scope question. */
  expected_source: string | null;
}

export interface RetrievalResult {
  id: string;
  question: string;
  expected_source: string | null;
  /** Sources of the returned chunks in rank order (top 5, above the threshold). */
  retrieved: string[];
  topScore: number | null;
  /** 1-based rank of the first chunk from the expected source, or null. */
  rank: number | null;
}

export interface RetrievalSummary {
  questions: number;
  hitAt3: number;
  hitAt5: number;
  mrr: number;
  outOfScope: number;
  outOfScopeCorrect: number;
}

export function rankOf(retrieved: string[], expected: string): number | null {
  const index = retrieved.indexOf(expected);
  return index === -1 ? null : index + 1;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export function summariseRetrieval(results: RetrievalResult[]): RetrievalSummary {
  const inScope = results.filter((r) => r.expected_source !== null);
  const outOfScope = results.filter((r) => r.expected_source === null);
  const hits = (k: number) => inScope.filter((r) => r.rank !== null && r.rank <= k).length;
  const n = inScope.length || 1;
  return {
    questions: inScope.length,
    hitAt3: round(hits(3) / n),
    hitAt5: round(hits(5) / n),
    mrr: round(inScope.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / n),
    outOfScope: outOfScope.length,
    outOfScopeCorrect: outOfScope.filter((r) => r.retrieved.length === 0).length,
  };
}

export interface AnswerResult {
  id: string;
  answer: string;
  citations: { source: string; heading: string }[];
  noAnswer: boolean;
  /** True when an in-scope question got an answer with no citation. */
  flaggedNoCitation: boolean;
  citesExpectedSource: boolean;
}

export function checkAnswer(
  question: EvalQuestion,
  answer: { answer: string; citations: { source: string; heading: string }[]; noAnswer: boolean },
): AnswerResult {
  const inScope = question.expected_source !== null;
  return {
    id: question.id,
    answer: answer.answer,
    citations: answer.citations,
    noAnswer: answer.noAnswer,
    flaggedNoCitation: inScope && !answer.noAnswer && answer.citations.length === 0,
    citesExpectedSource: inScope && answer.citations.some((c) => c.source === question.expected_source),
  };
}
