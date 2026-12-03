-- ============================================================================
-- OPPO Sale Telegram Agent — Supabase Schema
-- Dan doan SQL nay vao Supabase Dashboard -> SQL Editor -> Run
-- ============================================================================

-- 1. Bang luu lich su bao cao hang ngay (08:00 sang & 20:00 toi)
create table if not exists public.daily_reports (
  id uuid primary key default gen_random_uuid(),
  report_date date not null,
  report_type text not null check (report_type in ('morning', 'evening', 'manual')),
  summary_text text not null,
  ai_analysis text,
  raw_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_daily_reports_date_type
  on public.daily_reports (report_date desc, report_type);

-- 2. Bang luu ghi chu / cong viec ban nhan qua Telegram
create table if not exists public.work_notes (
  id uuid primary key default gen_random_uuid(),
  chat_id text not null,
  content text not null,
  status text not null default 'open' check (status in ('open', 'done')),
  created_at timestamptz not null default now()
);

create index if not exists idx_work_notes_status_created
  on public.work_notes (status, created_at desc);

-- 3. Bang luu lich su chat 2 chieu (giup AI nho ngu canh hoi thoai gan day)
create table if not exists public.chat_history (
  id uuid primary key default gen_random_uuid(),
  chat_id text not null,
  role text not null check (role in ('user', 'assistant')),
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_chat_history_chat_created
  on public.chat_history (chat_id, created_at desc);

-- Bat Row Level Security (chi service_role key tu backend duoc doc/ghi)
alter table public.daily_reports enable row level security;
alter table public.work_notes enable row level security;
alter table public.chat_history enable row level security;
