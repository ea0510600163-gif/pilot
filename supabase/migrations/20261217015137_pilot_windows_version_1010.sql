create or replace function public.pilot_windows_version()
returns text language sql stable security invoker set search_path = ''
as $$ select '1.0.10'::text $$;

revoke all on function public.pilot_windows_version() from public;
grant execute on function public.pilot_windows_version() to anon, authenticated;
