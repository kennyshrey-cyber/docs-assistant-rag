-- Similarity search used by the search_docs tool.
-- Returns at most match_count chunks whose cosine similarity is at least
-- min_similarity. Returning nothing is a valid answer: the assistant then
-- says it does not know instead of guessing.

create or replace function match_chunks (
  query_embedding vector(384),
  match_count integer default 5,
  min_similarity double precision default 0.5,
  filter_model text default null
)
returns table (
  id uuid,
  document_id uuid,
  source_path text,
  title text,
  heading text,
  content text,
  similarity double precision
)
language sql
stable
as $$
  select
    c.id,
    c.document_id,
    d.source_path,
    d.title,
    c.heading,
    c.content,
    1 - (c.embedding <=> query_embedding) as similarity
  from chunks c
  join documents d on d.id = c.document_id
  where (filter_model is null or c.embedding_model = filter_model)
    and 1 - (c.embedding <=> query_embedding) >= min_similarity
  order by c.embedding <=> query_embedding
  limit least(greatest(match_count, 1), 50);
$$;
