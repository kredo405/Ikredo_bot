-- Выполните в Supabase: SQL Editor → New query → вставьте скрипт → Run.
-- Без этой таблицы бот вернёт ошибку PGRST205 («table not found in schema cache»).
create table if not exists public.telegram_users (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint not null unique,
  username text,
  first_name text,
  last_name text,
  birth_date date,
  balance_byn numeric(12, 2),
  salary_day smallint,
  advance_day smallint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint telegram_users_salary_day_range check (salary_day is null or (salary_day >= 1 and salary_day <= 31)),
  constraint telegram_users_advance_day_range check (advance_day is null or (advance_day >= 1 and advance_day <= 31))
);

create index if not exists idx_telegram_users_telegram_id on public.telegram_users (telegram_id);

-- Уже существующая таблица: добавить колонки без пересоздания.
alter table public.telegram_users add column if not exists balance_byn numeric(12, 2);
alter table public.telegram_users add column if not exists salary_day smallint;
alter table public.telegram_users add column if not exists advance_day smallint;

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  telegram_user_id bigint not null references public.telegram_users(telegram_id) on delete cascade,
  amount_byn numeric(12, 2) not null check (amount_byn > 0),
  category text not null,
  description text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_expenses_telegram_user_id on public.expenses (telegram_user_id);
create index if not exists idx_expenses_created_at on public.expenses (created_at desc);

create table if not exists public.incomes (
  id uuid primary key default gen_random_uuid(),
  telegram_user_id bigint not null references public.telegram_users(telegram_id) on delete cascade,
  amount_byn numeric(12, 2) not null check (amount_byn > 0),
  category text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_incomes_telegram_user_id on public.incomes (telegram_user_id);
create index if not exists idx_incomes_created_at on public.incomes (created_at desc);

-- Бот на сервере: SUPABASE_SERVICE_ROLE_KEY обходит RLS при вызовах через API.
