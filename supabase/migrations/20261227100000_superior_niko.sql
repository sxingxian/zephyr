-- Superior Niko (app.midnightpoetry.studio) may look at a member's own library for them, once they link it: they make a
-- short code in Settings (works once, ten minutes) and type it there; it is swapped for a token that can only ask the
-- few questions in apps/api/src/routes/niko.ts. Look only. The code (HMAC) and the token (SHA-256) are kept only as
-- hashes. What it reads comes from the functions the app's own pages use, always with this member as the owner.
create table public.niko_links (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code_hash bytea unique check (code_hash is null or length(code_hash) = 32),
  code_expires_at timestamptz,
  token_hash bytea unique check (token_hash is null or length(token_hash) = 32),
  linked_at timestamptz,
  hour timestamptz, -- how often it asked in this hour
  asked integer not null default 0
);
alter table public.niko_links enable row level security;
revoke all on public.niko_links from public, anon, authenticated;

create function public.niko_code(p_user uuid, p_code_hash bytea) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.niko_links (user_id, code_hash, code_expires_at)
  values (p_user, p_code_hash, now() + interval '10 minutes')
  on conflict (user_id) do update set code_hash = excluded.code_hash, code_expires_at = excluded.code_expires_at;
$$;

create function public.niko_linked(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.niko_links l where l.user_id = p_user and l.token_hash is not null);
$$;

-- Whether it worked. A new link replaces the old one. Tries aren't counted: a limit for all would let anyone block
-- everyone, and guessing one of 31^8 codes within its ten minutes is hopeless.
create function public.niko_exchange(p_code_hash bytea, p_token_hash bytea) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.niko_links
     set code_hash = null, code_expires_at = null, token_hash = p_token_hash, linked_at = now(), hour = null, asked = 0
   where code_hash = p_code_hash and code_expires_at > now();
  return found;
end;
$$;

-- {userId, asked}: whose token this is, and how many questions it asked this hour. Null for nobody's, and for an
-- account that is suspended, deleted or about to be.
create function public.niko_user(p_token_hash bytea) returns jsonb
language sql volatile security definer set search_path = '' as $$
  update public.niko_links l
     set asked = case when l.hour = date_trunc('hour', now()) then l.asked + 1 else 1 end,
         hour = date_trunc('hour', now())
    from public.profiles p
   where l.token_hash = p_token_hash and p.id = l.user_id
     and p.suspended_at is null and p.deleted_at is null and p.deletion_due is null
  returning jsonb_build_object('userId', l.user_id, 'asked', l.asked);
$$;

create function public.niko_end(p_user uuid) returns void
language sql volatile security definer set search_path = '' as $$
  delete from public.niko_links where user_id = p_user;
$$;

revoke execute on function public.niko_code(uuid, bytea), public.niko_linked(uuid), public.niko_exchange(bytea, bytea),
  public.niko_user(bytea), public.niko_end(uuid) from public, anon, authenticated;
grant execute on function public.niko_code(uuid, bytea), public.niko_linked(uuid), public.niko_exchange(bytea, bytea),
  public.niko_user(bytea), public.niko_end(uuid) to service_role;
