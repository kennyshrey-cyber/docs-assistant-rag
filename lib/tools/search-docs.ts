import { z } from "zod";
import type { SearchHit } from "../retrieval";
import type { ToolOutcome } from "./types";

export const searchDocsInput = z.object({ query: z.string().trim().min(2).max(500) });

export type SearchFn = (query: string) => Promise<SearchHit[]>;

export const NO_MATCH_MESSAGE =
  "No document section scored above the similarity threshold. Do not answer from general knowledge. Tell the user you don't know.";

export async function searchDocsTool(input: z.infer<typeof searchDocsInput>, search: SearchFn): Promise<ToolOutcome> {
  const hits = await search(input.query);
  if (hits.length === 0) {
    return {
      result: { found: false, message: NO_MATCH_MESSAGE },
      isError: false,
      summary: `search_docs("${input.query}"): no results above threshold`,
      grounding: { hits: [] },
    };
  }
  return {
    result: {
      found: true,
      results: hits.map((h) => ({
        citation: `${h.source} > ${h.section}`,
        source: h.source,
        heading: h.section,
        score: h.score,
        text: h.content,
      })),
    },
    isError: false,
    summary: `search_docs("${input.query}"): ${hits.length} results, best ${hits[0]!.source} (${hits[0]!.score})`,
    grounding: { hits },
  };
}
