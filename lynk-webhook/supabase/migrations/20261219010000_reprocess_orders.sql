-- Proses ulang order yang masuk sebelum produknya dikunci (atau yang gagal).
-- Dipanggil dari aplikasi Peluncur produk: select public.reprocess_order(<id order>);
create extension if not exists pg_net with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.settings (key text primary key, value text not null);
insert into private.settings (key, value)
values ('reprocess_token', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

create or replace function public.check_reprocess_token(p_token text)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from private.settings where key = 'reprocess_token' and value = p_token); $$;
revoke all on function public.check_reprocess_token(text) from public, anon, authenticated;
grant execute on function public.check_reprocess_token(text) to service_role;

create or replace function public.reprocess_order(p_order_id bigint)
returns bigint language plpgsql security definer set search_path = ''
as $$
declare v_ref text; v_token text; v_req bigint;
begin
  select ref_id into v_ref from public.lynk_orders
   where id = p_order_id and status in ('ignored_product', 'error');
  if v_ref is null then raise exception 'order % tidak bisa diproses ulang', p_order_id; end if;
  select value into v_token from private.settings where key = 'reprocess_token';
  select net.http_post(
    url := 'https://anjblaomwfalotnqrnhl.supabase.co/functions/v1/lynk-webhook',
    body := jsonb_build_object('reprocess_ref_id', v_ref),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-reprocess-token', v_token)
  ) into v_req;
  return v_req;
end $$;
revoke all on function public.reprocess_order(bigint) from public, anon, authenticated;
