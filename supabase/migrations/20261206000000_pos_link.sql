-- =====================================================================
-- Link to the Euphoria POS: each paid order is copied once into the POS
-- (branch "midnight") by the app's server (/api/pos).
--   pos_sent_at  when it was sent (also stops it being sent twice)
--   pos_bill_no  the POS bill number it became
--   pos_error    why it could not be sent (retried later)
-- Safe to re-run.
-- =====================================================================
alter table public.orders add column if not exists pos_sent_at timestamptz;
alter table public.orders add column if not exists pos_bill_no text;
alter table public.orders add column if not exists pos_error   text;

-- Orders already paid when the link is switched on are not sent (only new sales are).
-- Only on the first run: once any order has a POS bill number this does nothing.
update public.orders set pos_sent_at = coalesce(paid_at, now())
 where status = 'paid' and pos_sent_at is null
   and not exists (select 1 from public.orders where pos_bill_no is not null);

notify pgrst, 'reload schema';
