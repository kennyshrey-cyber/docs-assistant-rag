-- Tasks created by the assistant through the create_staff_task tool.

create table if not exists staff_tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 3 and 200),
  details text not null default '',
  priority text not null check (priority in ('low', 'medium', 'high')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'done')),
  source text not null default 'assistant',
  webhook_status text not null default 'not_configured'
    check (webhook_status in ('not_configured', 'sent', 'failed')),
  created_at timestamptz not null default now()
);

create index if not exists staff_tasks_created_at_idx on staff_tasks (created_at desc);

alter table staff_tasks enable row level security;
