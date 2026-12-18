-- Banyak produk, masing-masing dikunci dengan login.
-- products  : daftar produk yang dijual di Lynk + link kelasnya (link hanya terlihat oleh pembelinya)
-- purchases : siapa memiliki produk apa

create table if not exists public.products (
  id          bigint generated always as identity primary key,
  slug        text not null unique check (slug ~ '^[a-z0-9-]+$'),  -- dipakai di link login: /login/?p=slug
  title       text not null,                                       -- judul persis seperti di Lynk
  access_url  text not null check (access_url ~ '^https://'),      -- tujuan setelah login
  price       numeric,
  active      boolean not null default true,                       -- false = berhenti memberi akses ke pembeli baru
  created_at  timestamptz not null default now()
);
create unique index if not exists products_title_key on public.products (lower(btrim(title)));
alter table public.products enable row level security;

create table if not exists public.purchases (
  user_id     uuid not null references auth.users(id) on delete cascade,
  product_id  bigint not null references public.products(id) on delete cascade,
  ref_id      text,
  created_at  timestamptz not null default now(),
  primary key (user_id, product_id)
);
alter table public.purchases enable row level security;

-- Pembeli hanya bisa melihat pembeliannya sendiri
drop policy if exists "purchases_select_own" on public.purchases;
create policy "purchases_select_own" on public.purchases
  for select to authenticated using (user_id = (select auth.uid()));

-- Pembeli hanya bisa melihat produk (termasuk link kelasnya) yang sudah dia beli
drop policy if exists "products_select_owned" on public.products;
create policy "products_select_owned" on public.products
  for select to authenticated using (
    exists (select 1 from public.purchases p
            where p.product_id = products.id and p.user_id = (select auth.uid()))
  );

-- Info umum produk (tanpa link kelas) untuk ditampilkan di halaman login sebelum masuk
create or replace function public.product_public(p_slug text)
returns table (slug text, title text)
language sql stable security definer set search_path = ''
as $$
  select p.slug, p.title from public.products p where p.slug = p_slug and p.active limit 1;
$$;
revoke all on function public.product_public(text) from public;
grant execute on function public.product_public(text) to anon, authenticated;

-- Produk pertama: Fashion Games -> Fashion Studio
insert into public.products (slug, title, access_url)
values ('fashion-games', 'Fashion Games', 'https://hidden-cell-cf12.hanna-6a4.workers.dev/')
on conflict (slug) do nothing;

-- Pembeli lama Fashion Games (dan akun uji coba lama) otomatis memiliki produk ini
insert into public.purchases (user_id, product_id, ref_id)
select distinct on (o.user_id) o.user_id, p.id, o.ref_id
from public.lynk_orders o
join public.products p on p.slug = 'fashion-games'
where o.user_id is not null
  and o.status in ('user_created', 'user_exists')
  and (cardinality(o.product_titles) = 0
       or exists (select 1 from unnest(o.product_titles) t where lower(btrim(t)) = 'fashion games'))
on conflict do nothing;

-- Hak akses tabel (RLS di atas tetap membatasi baris yang terlihat)
grant select on public.products, public.purchases to authenticated;
grant select, insert, update, delete on public.products, public.purchases to service_role;
