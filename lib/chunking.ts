/**
 * Heading-aware markdown chunker.
 *
 * 1. Split the document into sections at each heading and remember the
 *    heading path, for example "Cancellation and Freeze Policy > Freezing a membership".
 * 2. Split each section into blocks (paragraphs, lists, tables).
 * 3. Pack blocks into chunks of at most `maxTokens`, carrying the last
 *    `overlapTokens` of the previous chunk into the next one.
 *
 * Chunks never cross a heading. That keeps every citation pointing at one
 * section, at the cost of some chunks being smaller than the maximum.
 */

export interface ChunkOptions {
  maxTokens: number;
  overlapTokens: number;
}

export interface Chunk {
  index: number;
  /** Heading path joined with " > ". The document title is the first part. */
  heading: string;
  content: string;
  tokenCount: number;
}

export interface Section {
  headings: string[];
  body: string;
}

/**
 * Rough token count: about 4 characters per token for English text.
 * Good enough for sizing chunks and avoids loading a tokenizer at ingest time.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

export function parseSections(markdown: string): Section[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const sections: Section[] = [];
  const stack: string[] = [];
  let buffer: string[] = [];
  let inFence = false;

  const flush = () => {
    const body = buffer.join("\n").trim();
    if (body) sections.push({ headings: [...stack], body });
    buffer = [];
  };

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const match = inFence ? null : HEADING.exec(line);
    if (match) {
      flush();
      const level = match[1]!.length;
      stack.length = Math.min(stack.length, level - 1);
      // Fill skipped levels so the path stays aligned, then set this level.
      while (stack.length < level - 1) stack.push("");
      stack.push(match[2]!.trim());
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections.map((s) => ({ ...s, headings: s.headings.filter(Boolean) }));
}

/** Title is the first level 1 heading, or the file name without extension. */
export function extractTitle(markdown: string, fallback: string): string {
  const match = /^#\s+(.+)$/m.exec(markdown);
  return match ? match[1]!.trim() : fallback;
}

function splitBlocks(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
}

/** Split an oversized block by sentence, then by word if a sentence is still too long. */
function splitOversized(block: string, maxTokens: number): string[] {
  const sentences = block.match(/[^.!?\n]+[.!?]*\s*|\n/g)?.map((s) => s.trim()).filter(Boolean) ?? [block];
  const pieces: string[] = [];
  for (const sentence of sentences) {
    if (estimateTokens(sentence) <= maxTokens) {
      pieces.push(sentence);
      continue;
    }
    const words = sentence.split(/\s+/);
    let current: string[] = [];
    for (const word of words) {
      if (current.length && estimateTokens([...current, word].join(" ")) > maxTokens) {
        pieces.push(current.join(" "));
        current = [];
      }
      current.push(word);
    }
    if (current.length) pieces.push(current.join(" "));
  }
  return pieces;
}

/** Take whole units from the end of `units` until adding another would exceed `budget` tokens. */
function tail(units: string[], budget: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (let i = units.length - 1; i >= 0; i--) {
    const cost = estimateTokens(units[i]!);
    if (used + cost > budget) break;
    out.unshift(units[i]!);
    used += cost;
  }
  return out;
}

export function chunkMarkdown(markdown: string, options: ChunkOptions): Chunk[] {
  const { maxTokens, overlapTokens } = options;
  if (maxTokens <= 0) throw new Error("maxTokens must be positive");
  if (overlapTokens < 0 || overlapTokens >= maxTokens) {
    throw new Error("overlapTokens must be at least 0 and smaller than maxTokens");
  }

  const chunks: Chunk[] = [];
  for (const section of parseSections(markdown)) {
    const heading = section.headings.join(" > ");
    const units = splitBlocks(section.body).flatMap((block) =>
      estimateTokens(block) > maxTokens ? splitOversized(block, maxTokens) : [block],
    );

    let current: string[] = [];
    let currentHasNew = false;
    const emit = () => {
      if (!currentHasNew) return;
      const content = current.join("\n\n");
      chunks.push({ index: chunks.length, heading, content, tokenCount: estimateTokens(content) });
    };

    for (const unit of units) {
      const candidate = [...current, unit].join("\n\n");
      if (current.length && estimateTokens(candidate) > maxTokens) {
        emit();
        // Carry overlap, but drop it if it would not leave room for the next unit.
        const overlap = tail(current, overlapTokens);
        current = estimateTokens([...overlap, unit].join("\n\n")) > maxTokens ? [] : overlap;
        currentHasNew = false;
      }
      current.push(unit);
      currentHasNew = true;
    }
    emit();
  }
  return chunks;
}

/** Text sent to the embedding model: heading path first so the vector carries context. */
export function embeddingText(chunk: Pick<Chunk, "heading" | "content">): string {
  return chunk.heading ? `${chunk.heading}\n\n${chunk.content}` : chunk.content;
}
