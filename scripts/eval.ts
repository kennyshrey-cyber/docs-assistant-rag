/**
 * npm run eval                       retrieval metrics, plus answer checks when ANTHROPIC_API_KEY is set
 * npm run eval -- --retrieval-only   skip the answer checks
 * npm run eval -- --out <file>       where to write the JSON report (default eval/results/latest.json)
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { runAgent } from "@/lib/agent/agent";
import { createAnthropicMessage } from "@/lib/agent/anthropic";
import { createToolDeps } from "@/lib/agent/deps";
import { config } from "@/lib/config";
import { closePool } from "@/lib/db";
import { getEmbeddingProvider } from "@/lib/embeddings";
import {
  checkAnswer,
  rankOf,
  summariseRetrieval,
  type AnswerResult,
  type EvalQuestion,
  type RetrievalResult,
} from "@/lib/eval/metrics";
import { createLogger } from "@/lib/logger";
import { searchChunks } from "@/lib/retrieval";

const log = createLogger({ service: "eval" });

async function main() {
  const { values } = parseArgs({
    options: {
      "retrieval-only": { type: "boolean", default: false },
      out: { type: "string", default: "eval/results/latest.json" },
    },
  });
  const { questions } = JSON.parse(await readFile("eval/questions.json", "utf8")) as { questions: EvalQuestion[] };
  const embedder = getEmbeddingProvider();

  const retrieval: RetrievalResult[] = [];
  for (const q of questions) {
    const hits = await searchChunks(q.question, { embedder, topK: 5 });
    const retrieved = hits.map((h) => h.source);
    retrieval.push({
      id: q.id,
      question: q.question,
      expected_source: q.expected_source,
      retrieved,
      topScore: hits[0]?.score ?? null,
      rank: q.expected_source ? rankOf(retrieved, q.expected_source) : null,
    });
  }
  const summary = summariseRetrieval(retrieval);

  let answers: AnswerResult[] | null = null;
  let answersSkippedReason: string | null = null;
  if (values["retrieval-only"]) {
    answersSkippedReason = "--retrieval-only";
  } else if (!config.anthropicApiKey) {
    answersSkippedReason = "ANTHROPIC_API_KEY is not set";
  } else {
    const quiet = createLogger({ service: "eval" });
    answers = [];
    for (const q of questions) {
      const result = await runAgent([{ role: "user", content: q.question }], {
        createMessage: createAnthropicMessage(quiet),
        tools: createToolDeps(quiet),
        logger: quiet,
      });
      answers.push(checkAnswer(q, result));
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    settings: {
      embedder: embedder.id,
      minScore: config.searchMinScore,
      chunkTokens: config.chunkTokens,
      overlapTokens: config.chunkOverlapTokens,
      model: answers ? config.anthropicModel : null,
    },
    retrieval: { summary, results: retrieval },
    answers: answers
      ? {
          total: answers.length,
          flaggedNoCitation: answers.filter((a) => a.flaggedNoCitation).map((a) => a.id),
          citesExpectedSource: answers.filter((a) => a.citesExpectedSource).length,
          noAnswer: answers.filter((a) => a.noAnswer).map((a) => a.id),
          results: answers,
        }
      : { skipped: answersSkippedReason },
  };

  await mkdir(path.dirname(values.out), { recursive: true });
  await writeFile(values.out, JSON.stringify(report, null, 2) + "\n");

  // Human-readable summary on stderr so stdout stays clean JSON logs.
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const lines = [
    "",
    `Retrieval (${summary.questions} in-scope questions, threshold ${config.searchMinScore})`,
    `  hit@3  ${pct(summary.hitAt3)}`,
    `  hit@5  ${pct(summary.hitAt5)}`,
    `  MRR    ${summary.mrr}`,
    `  out-of-scope returned nothing: ${summary.outOfScopeCorrect}/${summary.outOfScope}`,
    ...retrieval
      .filter((r) => r.expected_source && (r.rank === null || r.rank > 3))
      .map((r) => `  miss@3 ${r.id}: expected ${r.expected_source}, got ${r.retrieved.slice(0, 3).join(", ") || "nothing"}`),
    "",
    answers
      ? `Answers: ${answers.length} checked, ${report.answers.flaggedNoCitation?.length} flagged with no citation, ${report.answers.citesExpectedSource} cite the expected doc`
      : `Answers: skipped (${answersSkippedReason})`,
    `Report written to ${values.out}`,
    "",
  ];
  process.stderr.write(lines.join("\n"));
}

main()
  .catch((error) => {
    log.error("eval.failed", { error, cause: error instanceof Error ? error.cause : undefined });
    process.exitCode = 1;
  })
  .finally(() => closePool());
