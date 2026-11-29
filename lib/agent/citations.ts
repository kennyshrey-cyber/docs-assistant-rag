export interface Citation {
  source: string;
  heading: string;
}

const CITATION_PATTERN = /\[([\w.-]+\.(?:md|json))(?:\s*>\s*([^\]]+))?\]/g;

/** Pulls [file.md > Heading] citations out of the answer text, deduplicated, in order of appearance. */
export function extractCitations(answer: string): Citation[] {
  const seen = new Set<string>();
  const citations: Citation[] = [];
  for (const match of answer.matchAll(CITATION_PATTERN)) {
    const source = match[1]!;
    const heading = (match[2] ?? "").trim();
    const key = `${source}|${heading}`;
    if (!seen.has(key)) {
      seen.add(key);
      citations.push({ source, heading });
    }
  }
  return citations;
}
