-- ─────────────────────────────────────────────────────────────────────────────
-- My Funds — personal cash ledger, one row per deposit / withdrawal
-- Completely independent per owner account; invisible to cashiers and admin.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.my_funds (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  type         text not null check (type in ('deposit', 'withdrawal')),
  -- category distinguishes income-tracked deposits/withdrawals from untracked cash
  category     text not null check (category in ('income', 'untracked')) default 'income',
  amount       numeric(12, 2) not null check (amount > 0),
  note         text,
  created_at   timestamptz not null default now()
);

-- Index for fast per-owner chronological queries
create index if not exists my_funds_owner_created
  on public.my_funds (owner_id, created_at desc);

-- ── Row Level Security ────────────────────────────────────────────────────────
alter table public.my_funds enable row level security;

-- Owners can only see and modify their own rows
create policy "owner select own funds"
  on public.my_funds for select
  using (auth.uid() = owner_id);

create policy "owner insert own funds"
  on public.my_funds for insert
  with check (auth.uid() = owner_id);

create policy "owner update own funds"
  on public.my_funds for update
  using (auth.uid() = owner_id)
  with check (auth.uid() = owner_id);

create policy "owner delete own funds"
  on public.my_funds for delete
  using (auth.uid() = owner_id);
