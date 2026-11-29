import { describe, expect, it } from "vitest";
import { chunkHash, deleteDocumentBySource, ingestDocuments, planChunkSync, prepareChunks, type SourceDoc } from "@/lib/ingest/ingest";
import { createFakeEmbedder } from "./helpers/fake-embedder";
import { createMemoryStore } from "./helpers/memory-store";

const chunkOptions = { maxTokens: 500, overlapTokens: 50 };

const docA: SourceDoc = {
  sourcePath: "data/docs/a.md",
  content: "# Doc A\n\n## One\n\nFirst section.\n\n## Two\n\nSecond section.\n",
};
const docB: SourceDoc = {
  sourcePath: "data/docs/b.md",
  content: "# Doc B\n\n## Only\n\nThe only section.\n",
};

function setup() {
  const memory = createMemoryStore();
  const embedder = createFakeEmbedder();
  const run = (docs: SourceDoc[], prune = true) =>
    ingestDocuments(docs, { store: memory.store, embedder: embedder.provider, chunkOptions, prune });
  return { memory, embedder, run };
}

describe("planChunkSync", () => {
  it("splits incoming chunks into insert, unchanged and delete sets", () => {
    const chunks = prepareChunks(docA, "m", chunkOptions);
    const plan = planChunkSync([chunks[0]!.contentHash, "stale-hash"], chunks);
    expect(plan.unchanged.map((c) => c.contentHash)).toEqual([chunks[0]!.contentHash]);
    expect(plan.toInsert.map((c) => c.contentHash)).toEqual([chunks[1]!.contentHash]);
    expect(plan.toDelete).toEqual(["stale-hash"]);
  });
});

describe("chunkHash", () => {
  it("changes when the model, source, heading or content changes", () => {
    const base = chunkHash("m1", "a.md", { heading: "H", content: "c" });
    expect(chunkHash("m1", "a.md", { heading: "H", content: "c" })).toBe(base);
    expect(chunkHash("m2", "a.md", { heading: "H", content: "c" })).not.toBe(base);
    expect(chunkHash("m1", "b.md", { heading: "H", content: "c" })).not.toBe(base);
    expect(chunkHash("m1", "a.md", { heading: "H2", content: "c" })).not.toBe(base);
    expect(chunkHash("m1", "a.md", { heading: "H", content: "c2" })).not.toBe(base);
  });
});

describe("ingestDocuments", () => {
  it("inserts every chunk on the first run", async () => {
    const { memory, embedder, run } = setup();
    const stats = await run([docA, docB]);
    expect(stats).toMatchObject({ documents: 2, chunksInserted: 3, chunksUnchanged: 0, chunksDeleted: 0 });
    expect(memory.chunks).toHaveLength(3);
    expect(embedder.embeddedCount).toBe(3);
  });

  it("is idempotent: a second run inserts nothing and embeds nothing", async () => {
    const { memory, embedder, run } = setup();
    await run([docA, docB]);
    const stats = await run([docA, docB]);
    expect(stats).toMatchObject({ chunksInserted: 0, chunksDeleted: 0, chunksUnchanged: 3 });
    expect(memory.chunks).toHaveLength(3);
    expect(memory.documents).toHaveLength(2);
    expect(embedder.embeddedCount).toBe(3);
  });

  it("only re-embeds the chunks that changed", async () => {
    const { memory, embedder, run } = setup();
    await run([docA]);
    const edited = { ...docA, content: docA.content.replace("Second section.", "Second section, edited.") };
    const stats = await run([edited]);
    expect(stats).toMatchObject({ chunksInserted: 1, chunksDeleted: 1, chunksUnchanged: 1 });
    expect(memory.chunks.map((c) => c.content).sort()).toEqual(["First section.", "Second section, edited."]);
    expect(embedder.embeddedCount).toBe(3);
  });

  it("removes documents that were deleted from the docs folder", async () => {
    const { memory, run } = setup();
    await run([docA, docB]);
    const stats = await run([docA]);
    expect(stats.documentsDeleted).toBe(1);
    expect(memory.documents.map((d) => d.sourcePath)).toEqual(["data/docs/a.md"]);
    expect(memory.chunks.every((c) => c.metadata.source_path === "data/docs/a.md")).toBe(true);
  });

  it("keeps other documents when prune is off (single file ingest)", async () => {
    const { memory, run } = setup();
    await run([docA, docB]);
    await run([docA], false);
    expect(memory.documents).toHaveLength(2);
  });

  it("re-embeds everything when the embedding model changes", async () => {
    const memory = createMemoryStore();
    const first = createFakeEmbedder("model-1");
    const second = createFakeEmbedder("model-2");
    await ingestDocuments([docA], { store: memory.store, embedder: first.provider, chunkOptions, prune: true });
    const stats = await ingestDocuments([docA], { store: memory.store, embedder: second.provider, chunkOptions, prune: true });
    expect(stats).toMatchObject({ chunksInserted: 2, chunksDeleted: 2 });
    expect(memory.chunks.every((c) => c.embeddingModel === "model-2")).toBe(true);
  });

  it("rolls back a document when inserting its chunks fails", async () => {
    const { memory, run } = setup();
    await run([docA]);
    memory.failNextInsert();
    const edited = { ...docA, content: docA.content + "\n## Three\n\nThird section.\n" };
    await expect(run([edited])).rejects.toThrow("simulated insert failure");
    expect(memory.chunks).toHaveLength(2);
  });

  it("stores heading path and source metadata on each chunk", async () => {
    const { memory, run } = setup();
    await run([docA]);
    expect(memory.chunks[0]).toMatchObject({
      heading: "Doc A > One",
      metadata: { source_path: "data/docs/a.md", title: "Doc A" },
    });
  });
});

describe("deleteDocumentBySource", () => {
  it("removes a single document and its chunks", async () => {
    const { memory, run } = setup();
    await run([docA, docB]);
    expect(await deleteDocumentBySource(memory.store, "data/docs/b.md")).toBe(true);
    expect(await deleteDocumentBySource(memory.store, "data/docs/missing.md")).toBe(false);
    expect(memory.chunks).toHaveLength(2);
  });
});
