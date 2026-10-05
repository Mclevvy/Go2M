-- Supabase Storage setup for Go2M photos.
-- Supabase Studio -> SQL Editor -> paste everything BELOW this comment, then Run.
--
-- Prerequisite: Supabase must trust Firebase ID tokens.
--   Supabase Dashboard -> Authentication -> Third-Party Auth
--     -> Add integration -> Firebase
--   Firebase Project ID: go2m-71c83
--
-- No Firebase API key belongs in Supabase; that key is only for this app's own
-- Firebase configuration. Supabase accepts tokens whose issuer is
-- https://securetoken.google.com/go2m-71c83.
--
-- Why these policies do not use `to authenticated`:
--   Supabase's documented path is to add a `role: 'authenticated'` custom claim
--   to every Firebase user. That needs a Firebase service account plus a hook
--   for future users, which implies a Cloud Function and the Blaze plan.
--   A Firebase ID token already carries a verified subject, so these policies
--   authorize on that instead, and are scoped `to anon, authenticated` rather
--   than the wider PUBLIC.
--
-- Why that is still narrow:
--   PostgREST verifies the JWT signature against Firebase's published keys
--   before any policy runs, so `iss` cannot be forged. A request without a
--   valid Firebase token has empty claims, so `iss` is null and every condition
--   below fails closed. `sub` must equal the folder, so an owner can only ever
--   write inside restaurants/<their own uid>/.

-- Limits are enforced here, not in the client: photo.service.ts validates
-- file.type and size, but both are attacker-controlled and the upload forwards
-- the caller's content-type verbatim. Without these, any signed-in account can
-- store text/html on this public origin (stored XSS) or upload unbounded files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('go2m-photos', 'go2m-photos', true, 2097152,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 1. Reads. Required in addition to update/delete because Supabase requires
--    SELECT for overwrite and delete. Public bucket reads still go through the
--    public endpoint; this policy only covers the authenticated/anon API path.
drop policy if exists "owners read their own photos" on storage.objects;
create policy "owners read their own photos"
  on storage.objects for select
  to anon, authenticated
  using (
    bucket_id = 'go2m-photos'
    and (auth.jwt() ->> 'iss') = 'https://securetoken.google.com/go2m-71c83'
    and (storage.foldername(name))[1] = 'restaurants'
    and (storage.foldername(name))[2] = (auth.jwt() ->> 'sub')
  );

-- 2. Uploads.
drop policy if exists "owners upload their own photos" on storage.objects;
create policy "owners upload their own photos"
  on storage.objects for insert
  to anon, authenticated
  with check (
    bucket_id = 'go2m-photos'
    and (auth.jwt() ->> 'iss') = 'https://securetoken.google.com/go2m-71c83'
    and (storage.foldername(name))[1] = 'restaurants'
    and (storage.foldername(name))[2] = (auth.jwt() ->> 'sub')
  );

-- 3. Replace in place. The app sends x-upsert, which needs INSERT + UPDATE + SELECT.
drop policy if exists "owners replace their own photos" on storage.objects;
create policy "owners replace their own photos"
  on storage.objects for update
  to anon, authenticated
  using (
    bucket_id = 'go2m-photos'
    and (auth.jwt() ->> 'iss') = 'https://securetoken.google.com/go2m-71c83'
    and (storage.foldername(name))[1] = 'restaurants'
    and (storage.foldername(name))[2] = (auth.jwt() ->> 'sub')
  )
  with check (
    bucket_id = 'go2m-photos'
    and (auth.jwt() ->> 'iss') = 'https://securetoken.google.com/go2m-71c83'
    and (storage.foldername(name))[1] = 'restaurants'
    and (storage.foldername(name))[2] = (auth.jwt() ->> 'sub')
  );

-- 4. Account deletion cleanup.
drop policy if exists "owners delete their own photos" on storage.objects;
create policy "owners delete their own photos"
  on storage.objects for delete
  to anon, authenticated
  using (
    bucket_id = 'go2m-photos'
    and (auth.jwt() ->> 'iss') = 'https://securetoken.google.com/go2m-71c83'
    and (storage.foldername(name))[1] = 'restaurants'
    and (storage.foldername(name))[2] = (auth.jwt() ->> 'sub')
  );

-- 5. Diagnostic helper. Returns only the three fields the app needs to explain
--    a refusal, and nothing else from the token.
create or replace function public.whoami()
returns jsonb
language sql
stable
as $$
  with claims as (
    select coalesce(current_setting('request.jwt.claims', true), '{}')::jsonb as payload
  )
  select jsonb_build_object(
    'iss', claims.payload ->> 'iss',
    'sub', claims.payload ->> 'sub',
    'db_role', current_user,
    'request_role', current_setting('role', true)
  )
  from claims;
$$;

revoke all on function public.whoami() from public;
grant execute on function public.whoami() to anon, authenticated;

-- Confirmation queries
select id, name, public from storage.buckets where id = 'go2m-photos';
select policyname, cmd, roles from pg_policies
 where schemaname = 'storage' and tablename = 'objects' and policyname like 'owners %'
 order by policyname;