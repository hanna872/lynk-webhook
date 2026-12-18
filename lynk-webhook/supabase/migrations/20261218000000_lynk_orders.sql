-- Tabel pencatat order dari webhook Lynk.id
create table if not exists public.lynk_orders (
  id            bigint generated always as identity primary key,
  ref_id        text not null unique,          -- refId dari Lynk (mencegah order diproses 2x)
  message_id    text not null,
  event         text not null,
  email         text not null,
  name          text,
  phone         text,
  product_titles text[] not null default '{}',
  grand_total   numeric,
  user_id       uuid references auth.users(id) on delete set null,
  status        text not null,                 -- user_created | user_exists | ignored_product | error
  note          text,
  raw           jsonb not null,
  created_at    timestamptz not null default now()
);

-- Hanya bisa diakses server (service_role). Tidak ada policy = anon/authenticated tidak bisa baca.
alter table public.lynk_orders enable row level security;

-- Helper: cari user id dari email (hanya untuk service_role)
create or replace function public.get_user_id_by_email(p_email text)
returns uuid
language sql
security definer
set search_path = ''
as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1;
$$;

revoke all on function public.get_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.get_user_id_by_email(text) to service_role;
