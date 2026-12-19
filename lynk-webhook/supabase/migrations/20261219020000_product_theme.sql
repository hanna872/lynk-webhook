-- Tampilan halaman login per produk (warna, huruf, judul). Diatur dari aplikasi Peluncur produk.
alter table public.products add column if not exists theme jsonb not null default '{}'::jsonb;

drop function if exists public.product_public(text);
create function public.product_public(p_slug text)
returns table (slug text, title text, theme jsonb)
language sql stable security definer set search_path = ''
as $$
  select p.slug, p.title, p.theme from public.products p where p.slug = p_slug and p.active limit 1;
$$;
revoke all on function public.product_public(text) from public;
grant execute on function public.product_public(text) to anon, authenticated;
