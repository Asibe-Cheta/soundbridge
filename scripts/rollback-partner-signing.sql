-- Undo supabase/migrations/20261226120000_partner_signing.sql.
-- Deletes every partner signing request and signature. Files already saved
-- under agreement-files/partner-signing/ stay in storage; remove them in the
-- Supabase dashboard if wanted.

begin;

drop function if exists public.sign_partner_signing_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT);
drop function if exists public.create_partner_signing_request(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT);
drop table if exists public.partner_signing_signatures;
drop table if exists public.partner_signing_requests;

commit;
