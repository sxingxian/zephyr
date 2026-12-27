-- Assertions for the Superior Niko link: codes (once, ten minutes), tokens, the hourly count, accounts that may not be
-- asked about, deletion, and privileges. Run with supabase/tests/run-local.sh.
\set ON_ERROR_STOP on
begin;

create function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAILED: %', what; end if;
  raise notice 'ok - %', what;
end $$;
grant execute on function pg_temp.ok(boolean, text) to public;
create function pg_temp.h(t text) returns bytea language sql as $$ select extensions.digest(t, 'sha256') $$;

insert into auth.users (id, email, email_confirmed_at) values
  ('98000000-0000-0000-0000-000000000001', 'mei98@example.com', now()),
  ('98000000-0000-0000-0000-000000000002', 'jun98@example.com', now());
\set mei '\'98000000-0000-0000-0000-000000000001\''
\set jun '\'98000000-0000-0000-0000-000000000002\''

select public.niko_code(:mei, pg_temp.h('code'));
select pg_temp.ok(not public.niko_linked(:mei), 'a code alone links nothing');
select pg_temp.ok(not public.niko_exchange(pg_temp.h('other'), pg_temp.h('t')), 'a wrong code is refused');
select pg_temp.ok(public.niko_exchange(pg_temp.h('code'), pg_temp.h('t')), 'the right code is taken');
select pg_temp.ok(public.niko_linked(:mei), 'and then it is linked');
select pg_temp.ok(not public.niko_exchange(pg_temp.h('code'), pg_temp.h('t2')), 'and works once');
select public.niko_code(:jun, pg_temp.h('late'));
update public.niko_links set code_expires_at = now() where user_id = :jun;
select pg_temp.ok(not public.niko_exchange(pg_temp.h('late'), pg_temp.h('t3')), 'a code past its ten minutes is refused');

select pg_temp.ok(public.niko_user(pg_temp.h('t')) = jsonb_build_object('userId', :mei, 'asked', 1)
  and (public.niko_user(pg_temp.h('t')) ->> 'asked')::int = 2, 'a token is one member''s, and questions are counted');
select pg_temp.ok(public.niko_user(pg_temp.h('t2')) is null and public.niko_user(null) is null, 'any other token is nobody''s');
update public.niko_links set hour = hour - interval '1 hour' where user_id = :mei;
select pg_temp.ok((public.niko_user(pg_temp.h('t')) ->> 'asked')::int = 1, 'the count starts again each hour');

update public.profiles set suspended_at = now(), suspended_category = 'other' where id = :mei;
select pg_temp.ok(public.niko_user(pg_temp.h('t')) is null, 'a suspended account is not asked about');
update public.profiles set suspended_at = null, suspended_category = null, deletion_requested_at = now(), deletion_due = now() + interval '30 days' where id = :mei;
select pg_temp.ok(public.niko_user(pg_temp.h('t')) is null, 'nor one about to be deleted');
update public.profiles set deletion_requested_at = null, deletion_due = null where id = :mei;

select public.niko_end(:mei);
select pg_temp.ok(public.niko_user(pg_temp.h('t')) is null and not public.niko_linked(:mei), 'ending it ends the token');
delete from auth.users where id = :jun;
select pg_temp.ok(not exists (select 1 from public.niko_links where user_id = :jun), 'deleting an account takes its link along');

select pg_temp.ok((select relrowsecurity from pg_class where oid = 'public.niko_links'::regclass)
  and not has_table_privilege('anon', 'public.niko_links', 'select') and not has_table_privilege('authenticated', 'public.niko_links', 'select')
  and not has_table_privilege('authenticated', 'public.niko_links', 'insert, update, delete'), 'browsers can''t reach the table');
select pg_temp.ok(bool_and(not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')
    and has_function_privilege('service_role', p.oid, 'execute')) and count(*) = 5, 'or its functions; only the API can')
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'niko\_%';
rollback;
