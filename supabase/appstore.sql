-- App Store IAP support (Guideline 3.1.1 pivot): tier_subscriptions rows can
-- now come from Apple as well as Authorize.Net. `provider` says which system
-- of record owns the row; the Apple original-transaction id maps webhook
-- events (renewals, cancellations, refunds) back to the user. Idempotent.
alter table public.tier_subscriptions
  add column if not exists provider text not null default 'authorize_net';
alter table public.tier_subscriptions
  add column if not exists appstore_original_transaction_id text;
create unique index if not exists tier_subs_appstore_otid
  on public.tier_subscriptions (appstore_original_transaction_id)
  where appstore_original_transaction_id is not null;
