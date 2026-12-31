-- 0202_commerce-hold-looks.sql (G-COM-006-1: a card hold that runs out before the card is charged)
-- owner: commerce
--
-- A card hold lasts only for a while, and how long differs by card. The payment provider keeps the time, and does not
-- have to say when it has passed. So a scheduled job looks at each hold that stands and is not charged yet.
--
-- hold_looks: one look at one hold. What the provider's own record showed, until when it keeps the hold when it says
-- so, and whether staff were told something then: once that the hold ends soon, and once that it ended. A raised hold
-- is the same hold at the provider, with more than one row of payment_authorizations; a look names the latest one.
--
-- No existing row changes. The list of scheduled checks gets one more name. Only SQL valid on PostgreSQL 16 and 18.
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.hold_looks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_authorization_id uuid NOT NULL REFERENCES commerce.payment_authorizations (id),
  -- the order of the looks, whatever the clock says (0194)
  looked_no bigint NOT NULL DEFAULT nextval('platform.event_order_seq'),
  -- NOT_SHOWN: the provider did not answer, or its record says neither that the hold stands nor that it ended
  shown text NOT NULL CONSTRAINT hold_looks_shown_check
    CHECK (shown IN ('HELD', 'ENDED', 'CHARGED', 'NOT_SHOWN')),
  -- until when the provider keeps the hold, as its record says; null when it does not say so
  ends_at timestamptz CONSTRAINT hold_looks_ends_at_check CHECK (isfinite(ends_at)),
  looked_at timestamptz NOT NULL CONSTRAINT hold_looks_looked_at_check CHECK (isfinite(looked_at)),
  told text CONSTRAINT hold_looks_told_check CHECK (told IN ('ENDS_SOON', 'LAPSED')),
  reconciliation_item_id uuid CONSTRAINT hold_looks_item_key UNIQUE
    REFERENCES commerce.reconciliation_items (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hold_looks_ends_at_held_check CHECK (ends_at IS NULL OR shown = 'HELD'),
  CONSTRAINT hold_looks_told_item_check CHECK ((told IS NULL) = (reconciliation_item_id IS NULL)),
  -- nobody is told of a hold that was charged, or that one ended which the provider did not show
  CONSTRAINT hold_looks_told_shown_check
    CHECK (told IS NULL OR shown = 'HELD' OR (told = 'LAPSED' AND shown = 'ENDED')
      OR (told = 'ENDS_SOON' AND shown = 'NOT_SHOWN')),
  CONSTRAINT hold_looks_told_once_key UNIQUE (payment_authorization_id, told)
);
CREATE INDEX hold_looks_hold_idx
  ON commerce.hold_looks (payment_authorization_id, looked_no DESC);
-- the holds that stand, for the job that looks at them
CREATE INDEX payments_held_idx ON commerce.payments (provider, id)
  WHERE state IN ('AUTHORIZED', 'CAPTURE_PENDING');

CREATE TRIGGER hold_looks_append_only
  BEFORE UPDATE OR DELETE ON commerce.hold_looks
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER hold_looks_no_truncate
  BEFORE TRUNCATE ON commerce.hold_looks
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

ALTER TABLE commerce.check_failures
  DROP CONSTRAINT check_failures_check_name_check,
  ADD CONSTRAINT check_failures_check_name_check
    CHECK (check_name IN ('PAYMENT_REQUESTS', 'PROVIDER_REPORTS', 'PROVIDER_ANSWERS', 'PAYOUT_LISTS',
      'CARD_HOLDS', 'PAYOUT_ELIGIBILITY'));

COMMENT ON TABLE commerce.hold_looks IS 'CONFIDENTIAL: what the payment provider''s record showed of a card hold that was not charged yet, until when it is kept, and what staff were told then (append only).';
