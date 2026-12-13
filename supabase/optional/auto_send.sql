-- OPTIONAL: send approved emails automatically every 10 minutes.
-- Without this, emails go out when someone clicks "Send now" in the Outbox tab.
--
-- Before running:
--   1. Database > Extensions: turn on pg_cron and pg_net.
--   2. Replace YOUR-PROJECT-REF below (Project Settings > General > Reference ID).
--   3. Replace YOUR-SERVICE-ROLE-KEY (Project Settings > API > service_role).
--      It is stored in Supabase Vault, never in your GitHub repo.

select vault.create_secret('YOUR-SERVICE-ROLE-KEY', 'service_role_key');

select cron.schedule(
  'send-approved-emails',
  '*/10 * * * *',
  $$
  select net.http_post(
    url     := 'https://YOUR-PROJECT-REF.supabase.co/functions/v1/send-email',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key')),
    body    := '{}'::jsonb
  );
  $$
);

-- To stop it later:  select cron.unschedule('send-approved-emails');
