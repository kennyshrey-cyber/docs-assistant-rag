# docs-assistant-rag

[![CI](https://github.com/YOUR-GITHUB-USER/docs-assistant-rag/actions/workflows/ci.yml/badge.svg)](https://github.com/YOUR-GITHUB-USER/docs-assistant-rag/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)

An internal knowledge assistant for Northside Fitness Group, a fictional chain of three gyms. Staff ask questions in a chat page ("How long can a member freeze?", "What's on at Riverside on Tuesday?") and get short answers that cite the exact document and section they came from. Under the hood it is retrieval augmented generation over markdown policy docs stored in Postgres with pgvector, plus a Claude agent that uses tools: it searches the docs, reads the structured class timetable, and can create a real staff task that is saved to the database and sent to an n8n webhook. If nothing relevant is found, it says it doesn't know instead of guessing.

All company data in this repo is made up.

## Architecture

```mermaid
flowchart LR
    subgraph Ingestion
        D[data/docs/*.md] --> C[Heading-aware chunker<br/>500 tokens, 75 overlap]
        C --> H{Content hash<br/>already stored?}
        H -- no --> E[Embedding provider<br/>local MiniLM or OpenAI]
        E --> PG[(Postgres + pgvector<br/>documents, chunks, HNSW)]
        H -- yes --> PG
    end

    subgraph App[Next.js app]
        UI[Chat page] --> API["/api/chat"]
        API --> A[Agent loop<br/>Anthropic Messages API]
        A <--> T1[search_docs]
        A <--> T2[get_class_schedule]
        A <--> T3[create_staff_task]
        A --> G[No-answer guard<br/>and citation check]
        G --> UI
    end

    T1 -- match_chunks with<br/>min similarity --> PG
    T2 --> TT[data/timetable.json]
    T3 --> PG
    T3 -- POST --> N2[n8n: email new tasks]

    GH[GitHub push] --> N1[n8n: doc sync]
    N1 -- "POST /api/ingest" --> ING[Ingest endpoint] --> C
```

## Quick start

You need Node 20+ and Docker. The default embedding model runs locally and is free, so the only paid key is `ANTHROPIC_API_KEY` for the chat.

```bash
git clone https://github.com/YOUR-GITHUB-USER/docs-assistant-rag.git
cd docs-assistant-rag
cp .env.example .env   # set DATABASE_URL=postgres://postgres:postgres@localhost:5432/docs_assistant and ANTHROPIC_API_KEY
npm install
docker compose up -d   # Postgres 16 with pgvector; migrations run on first start
npm run ingest         # first run downloads the embedding model (about 90 MB)
npm run eval           # optional: retrieval hit rate and citation checks
npm run dev            # open http://localhost:3000
```

Using Supabase or another Postgres instead of Docker? Set `DATABASE_URL` and run `npm run db:migrate` before `npm run ingest`.

## Environment variables

Every variable is read on the server only. `.env` is git-ignored, and `.env.example` lists every variable with an empty value.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | | Postgres connection string. The database needs the `vector` extension. |
| `ANTHROPIC_API_KEY` | For chat | | Key for the Anthropic Messages API. |
| `ANTHROPIC_MODEL` | No | `claude-opus-5-5` | Model used by the agent. |
| `ANTHROPIC_TIMEOUT_MS` | No | `60000` | Timeout for each API attempt. |
| `EMBEDDING_PROVIDER` | No | `local` | `local` (transformers.js, free) or `openai`. |
| `OPENAI_API_KEY` | If `openai` | | Used only by the OpenAI embedding provider. |
| `EMBEDDING_LOCAL_MODEL_PATH` | No | | Folder of pre-downloaded model files for offline machines. |
| `TRANSFORMERS_CACHE_DIR` | No | `/tmp/...` on Vercel | Where the local model is cached. |
| `SEARCH_TOP_K` | No | `5` | Chunks returned per search. |
| `SEARCH_MIN_SCORE` | No | `0.4` | Minimum cosine similarity. Anything lower counts as no match. |
| `CHUNK_TOKENS` | No | `500` | Maximum chunk size in tokens. |
| `CHUNK_OVERLAP_TOKENS` | No | `75` | Overlap carried between chunks of the same section. |
| `DOCS_DIR` | No | `data/docs` | Folder that `npm run ingest` reads. |
| `STAFF_TASK_WEBHOOK_URL` | No | | `create_staff_task` POSTs new tasks here (for example the n8n webhook). |
| `STAFF_TASK_WEBHOOK_SECRET` | No | | Sent as the `x-webhook-secret` header. |
| `INGEST_API_TOKEN` | For `/api/ingest` | | Bearer token for the ingest endpoint. The endpoint is off while this is empty. |
| `LOG_LEVEL` | No | `info` | `debug`, `info`, `warn`, `error` or `silent`. |

## How it works

**Ingestion** (`npm run ingest`, `lib/ingest`). Each markdown file is split at its headings, so every chunk knows its heading path, for example `Cancellation and Freeze Policy > Freezing a membership`. Paragraphs, lists and tables are packed into chunks of up to 500 tokens, with 75 tokens of overlap when a long section needs more than one chunk. The heading path is put in front of the text before embedding, so the vector carries context. Each chunk gets a SHA-256 hash of the embedding model id, source path, heading and text. On every run, each document is synced inside one transaction: new hashes are embedded and inserted, missing hashes are deleted, and matching hashes are left alone. Documents that are no longer on disk are removed. A second run with no changes makes zero embedding calls.

**Retrieval** (`lib/retrieval.ts`, `supabase/migrations`). The `match_chunks` SQL function uses the HNSW index to return the top chunks whose cosine similarity is at least `SEARCH_MIN_SCORE`. It only compares vectors from the same embedding model.

**Agent** (`lib/agent`). `/api/chat` runs a tool-use loop on the Anthropic Messages API with three tools:

| Tool | What it does |
| --- | --- |
| `search_docs(query)` | Vector search. Returns chunks with a ready-made citation string such as `pricing-faq.md > Is there a joining fee?`, or `found: false`. |
| `get_class_schedule(location, day)` | Reads `data/timetable.json` and returns that day's classes in time order. |
| `create_staff_task(title, details, priority)` | Inserts a row into `staff_tasks`, then POSTs it to `STAFF_TASK_WEBHOOK_URL` if one is set. |

After the loop, two checks run in code, not in the prompt:

1. **No-answer guard.** If no tool produced evidence (no search hit above the threshold, no timetable read, no task created), the reply is replaced with a fixed "I don't know" message. This holds even if the model wrote something that sounds right.
2. **Citation check.** Citations are parsed from the answer, and any that point to a source no tool returned are dropped. The UI shows the remaining citations under each answer.

## Design decisions and trade-offs

**Chunk size: 500 tokens maximum, never across a heading.** These docs are made of short, self-contained sections, and staff want answers they can trust. Keeping a chunk inside one section means a citation always points at a single heading. The cost is that most chunks here are smaller than 500 tokens (73 chunks across 10 docs), so a question that needs two sections needs two hits. Overlap only applies inside a section, where a long list can otherwise be cut mid-thought. Token counts use a 4-characters-per-token estimate, which is close enough for sizing and avoids loading a tokenizer during ingest.

**Threshold: 0.40 cosine similarity.** I picked this from the eval score distribution. The weakest correct top hit scored 0.455, and the strongest out-of-scope hit ("What is the wifi password at Docklands?" matching the guest pass policy, which mentions Docklands) scored 0.354. At 0.35 that question would have cited the wrong policy. The cost is that one borderline correct chunk now falls under the line. A wrong citation does more damage than "I don't know", because staff act on the answer. With only 24 questions this is a starting value, and it is one environment variable to change.

**Local vs hosted embeddings.** The default is `Xenova/all-MiniLM-L6-v2` through transformers.js. It is free, needs no key, runs offline once cached, and its 384-dimension vectors keep the index small. It is a 2021 model trained on short text, so quality drops on long or very domain-specific passages. `text-embedding-3-small` is stronger and needs no model download, which matters on serverless cold starts, but it costs money and sends document text to a third party. Both providers sit behind the same three-member interface. The OpenAI provider requests `dimensions: 384`, so one schema and one index serve both. Each chunk stores its model id, the hash includes it, and search filters on it, so switching provider re-embeds everything and never compares vectors from different models.

**Why tool use instead of always stuffing retrieved chunks into the prompt.** A fixed "retrieve, then answer" pipeline treats every message as a document question. Tool use lets the model pick the right source: the structured timetable for class times (more reliable than retrieving schedule rows from prose), document search for policies, and a real action for "log a task". It can also search twice with better queries when the first results are weak. The cost is an extra round trip per tool call and less predictable latency. The no-answer guard and citation check exist because tool use gives the model more freedom, so the safety rules live in code rather than only in the prompt.

**HNSW index.** ivfflat has to be trained on existing rows and loses recall if you build it on an empty table. HNSW has no training step, which suits a corpus that starts empty and grows.

**Writes go to the database first.** `create_staff_task` saves the row before calling the webhook. If n8n is down the task still exists, the webhook status is recorded as `failed`, and the assistant tells the user the team was not notified.

## Errors and outages

| What fails | What happens | What the user sees |
| --- | --- | --- |
| Anthropic API (429, 5xx, 529, timeout, network) | Up to 3 retries with exponential backoff and full jitter (0.5s base, 8s cap), each attempt logged. SDK retries are off so there is one policy. | 503: "The AI service is busy or unavailable right now. Please try again in a minute." |
| Anthropic API key invalid or revoked | No retry, logged as an error | Same 503 message |
| Postgres down or slow | 5s connection timeout, 10s statement timeout, 2 retries. `/api/health` reports `database: down`. | 503: "The document database is not reachable right now..." |
| Embedding model or OpenAI embeddings | 3 retries for OpenAI on 429 and 5xx, with a 20s timeout. A failed local model load is retried on the next request. | 503: "The search service is not available right now..." |
| n8n webhook | 2 retries with a 5s timeout. The task is already saved. | The answer says the task was created but the team was not notified. |
| Bad request body | Validated with zod | 400: "Invalid request body." |
| Anything unexpected | Logged with a stack and request id | 500 with a reference id |

Every log line is one JSON object (`time`, `level`, `event`, `requestId`, timings). Keys that look like secrets are redacted. Every error response includes a `requestId` that matches the logs.

## Eval results

`npm run eval` embeds each question in `eval/questions.json`, runs the same search the assistant uses, and checks where the expected document ranks. It also checks that out-of-scope questions return nothing. With `ANTHROPIC_API_KEY` set, it runs the full agent on every question and flags any in-scope answer that has no citation.

Committed results ([`eval/results/sample-results.json`](eval/results/sample-results.json)), local MiniLM embeddings, threshold 0.40:

| Metric | Result |
| --- | --- |
| Retrieval hit rate @3 | 95.5% (21 of 22) |
| Retrieval hit rate @5 | 95.5% (21 of 22) |
| Mean reciprocal rank | 0.955 |
| Out-of-scope questions with no results | 2 of 2 |

The single miss is "Can a member's friend use the free weights if they've never been inducted?" Search returns the induction rule in the membership terms instead of the guest pass policy. Both docs talk about inductions, so this is a realistic confusion.

The committed file has retrieval results only, because it was produced without an API key. Run `npm run eval` with a key to add the answer checks.

## n8n workflows

Both workflows live in [`n8n/workflows`](n8n/workflows) as exported JSON. Credentials are placeholders, so no secrets are committed.

**`doc-sync.json`: re-ingest a document when it changes.** Trigger: a webhook, which can receive a GitHub push event or a simple `{ "source_path": "data/docs/pricing-faq.md" }`. A Code node turns the push into one item per changed file under `data/docs/`. Removed files are sent to `/api/ingest` with `deleted: true`. Added or changed files are fetched from raw GitHub at the pushed commit and sent to `/api/ingest` with their new content. This means the index updates without waiting for a redeploy.

**`staff-task-notify.json`: email the team about new tasks.** Trigger: a webhook protected by header auth on `x-webhook-secret`. It checks that the event is `staff_task.created`, formats a plain text email, and sends it over SMTP.

To import and connect them:

1. In n8n, open **Workflows**, then **Import from file**, and pick each JSON file.
2. Create the credentials the nodes ask for:
   - **Header Auth** named "Docs Assistant ingest token": name `Authorization`, value `Bearer <INGEST_API_TOKEN>`.
   - **Header Auth** named "Staff task webhook secret": name `x-webhook-secret`, value `<STAFF_TASK_WEBHOOK_SECRET>`.
   - **SMTP** for your mail provider. Change the from and to addresses in the "Email facilities team" node.
3. In doc-sync, edit the **Config** node: `app_url` (your deployment) and `github_repo` (`owner/name`).
4. Activate both workflows. Copy the production URL of the staff task webhook into `STAFF_TASK_WEBHOOK_URL`.
5. In GitHub, go to **Settings**, then **Webhooks**, and add the doc-sync production URL with content type `application/json` and the push event.

You can also call the ingest endpoint by hand:

```bash
curl -X POST "$APP_URL/api/ingest" \
  -H "Authorization: Bearer $INGEST_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"source_path": "data/docs/pricing-faq.md"}'
```

It accepts `{ "source_path", "content" }` (pushed content), `{ "source_path" }` (read from disk), `{ "source_path", "deleted": true }` or `{ "all": true }` (full sync with pruning). Paths outside `DOCS_DIR` are rejected.

## Deploying to Vercel

1. Create a Supabase project (or any Postgres with pgvector). Use its pooled connection string as `DATABASE_URL` and run `npm run db:migrate` against it once.
2. Import the repo in Vercel. The build command is `next build`, with no extra config. The API routes run on the Node.js runtime, and `data/` is bundled with them.
3. Add environment variables per environment:

| Variable | Preview | Production |
| --- | --- | --- |
| `DATABASE_URL` | Separate preview database or Supabase branch | Production database |
| `ANTHROPIC_API_KEY` | Separate key with a low spend limit | Production key |
| `ANTHROPIC_MODEL` | Optional, a cheaper model such as `claude-sonnet-5-5` keeps preview costs down | Leave unset for `claude-opus-5-5` |
| `EMBEDDING_PROVIDER` | `openai` | `openai` |
| `OPENAI_API_KEY` | Set | Set |
| `INGEST_API_TOKEN` | Its own random value | Its own random value |
| `STAFF_TASK_WEBHOOK_URL` | n8n **test** webhook URL, or leave empty | n8n **production** webhook URL |
| `STAFF_TASK_WEBHOOK_SECRET` | Set if the URL is set | Set |
| `LOG_LEVEL` | `debug` | `info` |

4. Ingest the docs into each database, either by running `npm run ingest` locally with that `DATABASE_URL` or by calling `POST /api/ingest` with `{ "all": true }`. The embedding provider at ingest time must match the one the deployment uses.

Why `openai` on Vercel: the local model works there (it is cached in `/tmp`), but every cold start downloads about 90 MB and loads ONNX Runtime, which adds seconds to the first request. Local embeddings stay the default for development, Docker and self-hosting.

## Project structure

```
app/                     Next.js App Router: chat page, /api/chat, /api/ingest, /api/health
components/              Chat UI
lib/agent/               Tool-use loop, system prompt, citation parsing, Anthropic client
lib/tools/               search_docs, get_class_schedule, create_staff_task
lib/ingest/              Idempotent sync, Postgres store, doc loader, ingest service
lib/embeddings/          Provider interface, local (transformers.js) and OpenAI providers
lib/chunking.ts          Heading-aware chunker
lib/retrieval.ts         Vector search with threshold
lib/retry.ts             Backoff, timeouts
data/docs/               Sample policy documents (fictional)
data/timetable.json      Structured class timetable
supabase/migrations/     Schema, HNSW index, match_chunks, staff_tasks
eval/                    Questions and sample results
n8n/workflows/           Exported n8n workflows
scripts/                 ingest, eval, migrate CLIs
tests/                   Vitest suites
```

## Development

```bash
npm test            # Vitest: chunking, idempotent upsert, tools, agent loop, no-answer guard, n8n workflows
npm run lint        # ESLint
npm run typecheck   # tsc --noEmit
```

GitHub Actions runs install, lint, typecheck and tests on every push and pull request (`.github/workflows/ci.yml`). The tests need no database, network or API key: the Postgres store, the embedding model and the Messages API are replaced with in-memory fakes that keep the same constraints.

## Built with Claude Code

To be completed by the author.

## License

[MIT](LICENSE)
