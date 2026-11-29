import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface N8nNode {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
}
interface Workflow {
  nodes: N8nNode[];
  connections: Record<string, { main: { node: string }[][] }>;
}

const load = (file: string) => JSON.parse(readFileSync(`n8n/workflows/${file}`, "utf8")) as Workflow;
const node = (wf: Workflow, name: string) => wf.nodes.find((n) => n.name === name)!;

/** Runs an n8n Code node's JavaScript with minimal stand-ins for $ and $json. */
function runCode(js: string, refs: Record<string, unknown>, $json: unknown = {}) {
  const $ = (name: string) => ({ first: () => ({ json: refs[name] }) });
  return new Function("$", "$json", js)($, $json) as { json: Record<string, unknown> }[];
}

describe.each(["doc-sync.json", "staff-task-notify.json"])("%s", (file) => {
  const wf = load(file);

  it("starts with a webhook trigger", () => {
    expect(wf.nodes[0]!.type).toBe("n8n-nodes-base.webhook");
  });

  it("only connects to nodes that exist", () => {
    const names = new Set(wf.nodes.map((n) => n.name));
    for (const [from, { main }] of Object.entries(wf.connections)) {
      expect(names.has(from)).toBe(true);
      for (const target of main.flat()) expect(names.has(target.node)).toBe(true);
    }
  });

  it("contains no secrets", () => {
    const raw = readFileSync(`n8n/workflows/${file}`, "utf8");
    expect(raw).not.toMatch(/sk-|Bearer [A-Za-z0-9]/);
  });
});

describe("doc-sync workflow", () => {
  const wf = load("doc-sync.json");
  const code = node(wf, "Collect changed docs").parameters.jsCode as string;
  const config = { docs_prefix: "data/docs/", github_repo: "someone/docs-assistant-rag" };

  it("posts to /api/ingest", () => {
    expect(node(wf, "Re-ingest doc").parameters.url).toContain("/api/ingest");
    expect(node(wf, "Remove from index").parameters.url).toContain("/api/ingest");
  });

  it("turns a GitHub push into one item per changed doc", () => {
    const body = {
      after: "abc123",
      commits: [
        { added: ["data/docs/new.md"], modified: ["README.md", "data/docs/pricing-faq.md"], removed: [] },
        { added: [], modified: [], removed: ["data/docs/old.md", "data/docs/new.md"] },
      ],
    };
    const items = runCode(code, { "Doc changed": { body }, Config: config }).map((i) => i.json);
    expect(items).toEqual([
      { source_path: "data/docs/new.md", deleted: true, raw_url: "https://raw.githubusercontent.com/someone/docs-assistant-rag/abc123/data/docs/new.md" },
      { source_path: "data/docs/pricing-faq.md", deleted: false, raw_url: "https://raw.githubusercontent.com/someone/docs-assistant-rag/abc123/data/docs/pricing-faq.md" },
      { source_path: "data/docs/old.md", deleted: true, raw_url: "https://raw.githubusercontent.com/someone/docs-assistant-rag/abc123/data/docs/old.md" },
    ]);
  });

  it("accepts a simple manual payload", () => {
    const items = runCode(code, { "Doc changed": { body: { source_path: "data/docs/pricing-faq.md" } }, Config: config });
    expect(items[0]!.json).toMatchObject({ source_path: "data/docs/pricing-faq.md", deleted: false });
  });
});

describe("staff-task-notify workflow", () => {
  const wf = load("staff-task-notify.json");

  it("formats the webhook payload into an email", () => {
    const code = node(wf, "Format email").parameters.jsCode as string;
    const [item] = runCode(code, {}, {
      body: { event: "staff_task.created", task: { id: "t1", title: "Fix gate", details: "Stuck open", priority: "high", created_at: "now" } },
    });
    expect(item!.json.subject).toBe("[HIGH] New staff task: Fix gate");
    expect(item!.json.text).toContain("Stuck open");
  });

  it("checks the shared secret header on the webhook", () => {
    expect(node(wf, "Staff task created").parameters.authentication).toBe("headerAuth");
  });
});
