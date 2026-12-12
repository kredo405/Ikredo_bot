-- IKredo personal productivity assistant. Run in Supabase SQL Editor.
create extension if not exists pgcrypto;

create table if not exists public.ikredo_profiles (
  telegram_id bigint primary key,
  first_name text not null default '', username text,
  timezone text not null default 'Europe/Minsk',
  workday_start text not null default '09:00', workday_end text not null default '17:00',
  quiet_start text not null default '22:30', quiet_end text not null default '08:00',
  financial_currency text not null default 'BYN',
  daily_capacity_minutes integer not null default 360,
  buffer_minutes integer not null default 15,
  preferred_focus_minutes integer not null default 25,
  hint_style text not null default 'concise',
  reminders_enabled boolean not null default true,
  morning_review_time text not null default '08:30', evening_review_time text not null default '20:30',
  energy_level integer not null default 3, mood_level integer not null default 3,
  productive_hours jsonb not null default '[]'::jsonb,
  projects jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.ikredo_profiles add column if not exists workday_start text not null default '09:00';
alter table public.ikredo_profiles add column if not exists workday_end text not null default '17:00';
alter table public.ikredo_profiles add column if not exists quiet_start text not null default '22:30';
alter table public.ikredo_profiles add column if not exists quiet_end text not null default '08:00';
alter table public.ikredo_profiles add column if not exists daily_capacity_minutes integer not null default 360;
alter table public.ikredo_profiles add column if not exists buffer_minutes integer not null default 15;
alter table public.ikredo_profiles add column if not exists preferred_focus_minutes integer not null default 25;
alter table public.ikredo_profiles add column if not exists hint_style text not null default 'concise';
alter table public.ikredo_profiles add column if not exists morning_review_time text not null default '08:30';
alter table public.ikredo_profiles add column if not exists evening_review_time text not null default '20:30';
alter table public.ikredo_profiles add column if not exists energy_level integer not null default 3;
alter table public.ikredo_profiles add column if not exists mood_level integer not null default 3;
alter table public.ikredo_profiles add column if not exists productive_hours jsonb not null default '[]'::jsonb;
alter table public.ikredo_profiles add column if not exists projects jsonb not null default '[]'::jsonb;
alter table public.ikredo_profiles add column if not exists financial_currency text not null default 'BYN';

create table if not exists public.ikredo_tasks (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null,
  title text not null check (char_length(title) between 1 and 240),
  notes text not null default '',
  solution_notes text not null default '',
  scheduled_at timestamptz,
  deadline_at timestamptz,
  estimated_minutes integer check (estimated_minutes is null or estimated_minutes between 1 and 1440),
  actual_minutes integer check (actual_minutes is null or actual_minutes between 0 and 10080),
  status text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  energy_required integer not null default 3 check (energy_required between 1 and 5),
  context text not null default '', project text not null default '',
  recurrence_text text not null default '', recurrence jsonb,
  dependency_ids jsonb not null default '[]'::jsonb,
  steps jsonb not null default '[]'::jsonb,
  success_criteria jsonb not null default '[]'::jsonb,
  ai_tip text not null default '',
  is_private boolean not null default false,
  postponed_count integer not null default 0,
  reminder_sent_at timestamptz,
  completed_at timestamptz,
  started_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.ikredo_tasks add column if not exists solution_notes text not null default '';
alter table public.ikredo_tasks add column if not exists deadline_at timestamptz;
alter table public.ikredo_tasks add column if not exists actual_minutes integer;
alter table public.ikredo_tasks add column if not exists priority text not null default 'normal';
alter table public.ikredo_tasks add column if not exists energy_required integer not null default 3;
alter table public.ikredo_tasks add column if not exists context text not null default '';
alter table public.ikredo_tasks add column if not exists project text not null default '';
alter table public.ikredo_tasks add column if not exists recurrence_text text not null default '';
alter table public.ikredo_tasks add column if not exists recurrence jsonb;
alter table public.ikredo_tasks add column if not exists dependency_ids jsonb not null default '[]'::jsonb;
alter table public.ikredo_tasks add column if not exists steps jsonb not null default '[]'::jsonb;
alter table public.ikredo_tasks add column if not exists success_criteria jsonb not null default '[]'::jsonb;
alter table public.ikredo_tasks add column if not exists is_private boolean not null default false;
alter table public.ikredo_tasks add column if not exists postponed_count integer not null default 0;
alter table public.ikredo_tasks add column if not exists started_at timestamptz;

create table if not exists public.ikredo_events (
  id uuid primary key default gen_random_uuid(), telegram_id bigint not null,
  task_id uuid, type text not null, details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists public.ikredo_inbox (
  id uuid primary key default gen_random_uuid(), telegram_id bigint not null,
  raw_text text not null, triage jsonb not null default '{}'::jsonb,
  status text not null default 'new' check (status in ('new', 'triaged', 'converted', 'archived')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.ikredo_checkins (
  id uuid primary key default gen_random_uuid(), telegram_id bigint not null,
  day_key text not null, energy integer not null check (energy between 1 and 5),
  mood integer not null check (mood between 1 and 5), notes text not null default '',
  created_at timestamptz not null default now(), unique (telegram_id, day_key)
);
create table if not exists public.ikredo_reviews (
  id uuid primary key default gen_random_uuid(), telegram_id bigint not null,
  day_key text not null, kind text not null check (kind in ('morning', 'evening')),
  content text not null default '', response text not null default '',
  created_at timestamptz not null default now(), unique (telegram_id, day_key, kind)
);
create table if not exists public.ikredo_memories (
  id uuid primary key default gen_random_uuid(), telegram_id bigint not null,
  key text not null, value text not null, category text not null default 'personal',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

-- Personal finance ledger. Receipt images are processed transiently; only extracted fields and Telegram's opaque deduplication id are stored.
create table if not exists public.ikredo_financial_transactions (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null,
  type text not null check (type in ('income', 'expense', 'saving')),
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'BYN' check (currency ~ '^[A-Z]{3}$'),
  category text not null default 'other',
  merchant text not null default '',
  description text not null default '',
  occurred_at timestamptz not null default now(),
  payment_method text not null default '',
  is_recurring boolean not null default false,
  source text not null default 'text' check (source in ('text', 'receipt', 'goal', 'import')),
  receipt_file_unique_id text,
  receipt_items jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.ikredo_financial_budgets (
  id uuid primary key default gen_random_uuid(), telegram_id bigint not null,
  category text not null, amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'BYN' check (currency ~ '^[A-Z]{3}$'),
  period text not null default 'month' check (period in ('week', 'month')),
  active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.ikredo_financial_goals (
  id uuid primary key default gen_random_uuid(), telegram_id bigint not null,
  name text not null, target_amount numeric(14,2) not null check (target_amount > 0),
  current_amount numeric(14,2) not null default 0 check (current_amount >= 0),
  currency text not null default 'BYN' check (currency ~ '^[A-Z]{3}$'),
  target_date date, status text not null default 'active' check (status in ('active', 'completed', 'paused')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

create index if not exists ikredo_tasks_user_schedule_idx on public.ikredo_tasks (telegram_id, scheduled_at asc) where status = 'open';
create index if not exists ikredo_tasks_due_reminders_idx on public.ikredo_tasks (scheduled_at asc) where status = 'open' and reminder_sent_at is null;
create index if not exists ikredo_tasks_user_deadline_idx on public.ikredo_tasks (telegram_id, deadline_at) where status = 'open';
create index if not exists ikredo_events_user_time_idx on public.ikredo_events (telegram_id, created_at desc);
create index if not exists ikredo_inbox_user_status_idx on public.ikredo_inbox (telegram_id, status, created_at desc);
create index if not exists ikredo_memories_user_time_idx on public.ikredo_memories (telegram_id, updated_at desc);
create index if not exists ikredo_finance_transactions_user_time_idx on public.ikredo_financial_transactions (telegram_id, occurred_at desc);
create unique index if not exists ikredo_finance_receipt_dedupe_idx on public.ikredo_financial_transactions (telegram_id, receipt_file_unique_id) where receipt_file_unique_id is not null;
create index if not exists ikredo_finance_budgets_user_idx on public.ikredo_financial_budgets (telegram_id, active, category);
create index if not exists ikredo_finance_goals_user_idx on public.ikredo_financial_goals (telegram_id, status, created_at desc);

-- Service-role access stays on the server. Never put this key into Mini App JS.
alter table public.ikredo_profiles enable row level security;
alter table public.ikredo_tasks enable row level security;
alter table public.ikredo_events enable row level security;
alter table public.ikredo_inbox enable row level security;
alter table public.ikredo_checkins enable row level security;
alter table public.ikredo_reviews enable row level security;
alter table public.ikredo_memories enable row level security;
alter table public.ikredo_financial_transactions enable row level security;
alter table public.ikredo_financial_budgets enable row level security;
alter table public.ikredo_financial_goals enable row level security;
