-- Documents and chunks for retrieval augmented generation.
-- Works on Supabase and on the local pgvector Docker image.

create extension if not exists vector;
create extension if not exists pgcrypto;

-- One row per source markdown file.
create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  source_path text not null unique,
  title text not null,
  content_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per chunk. content_hash covers the chunk text, its heading path,
-- its source file and the embedding model, so re-running ingestion with the
-- same inputs is a no-op and a model change re-embeds everything.
create table if not exists chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents (id) on delete cascade,
  chunk_index integer not null,
  heading text not null default '',
  content text not null,
  content_hash text not null,
  token_count integer not null,
  embedding vector(384) not null,
  embedding_model text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint chunks_document_hash_unique unique (document_id, content_hash)
);

create index if not exists chunks_document_id_idx on chunks (document_id);

-- HNSW gives good recall without a training step, so it works on an empty
-- table and keeps working as documents are added. Cosine distance matches how
-- both embedding providers are normalised.
create index if not exists chunks_embedding_hnsw_idx
  on chunks using hnsw (embedding vector_cosine_ops);

-- Supabase exposes tables through its REST API. The app talks to Postgres
-- directly with a server-side connection string, so lock the tables down.
alter table documents enable row level security;
alter table chunks enable row level security;
