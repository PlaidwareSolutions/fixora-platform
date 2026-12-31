-- 0198_commerce-item-settlements.sql (FIX-COM-005 box 4; alerts about money that one person could close)
-- owner: commerce
--
-- An alert that says that money may be in the wrong place ends by the command that settles it, or outside
-- Fixora by two people: one states what was found and done at the provider, another confirms. A row is one such
-- statement and what became of it. It changes no amount and no state of a payment or a payout.
--
-- Which alerts need it is worked out when an item is closed, from its kind and from what it is about, so no
-- existing item is marked. The person's own words are kept in the audit record only (D-17).
--
-- evidence is a digest of everything Fixora knew about the case when the statement was made. A confirmation
-- compares it with what is known then, so news in between voids the statement, whatever the clock says and in
-- whatever order two transactions committed.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.
-- Expand only: two new tables. Only SQL valid on PostgreSQL 16 and 18.

CREATE TABLE commerce.item_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reconciliation_item_id uuid NOT NULL REFERENCES commerce.reconciliation_items (id),
  -- what was found at the provider, in fixed words
  finding text NOT NULL CONSTRAINT item_settlements_finding_check CHECK (finding IN (
    'EXTRA_MONEY_CAME_BACK', 'REPORT_WAS_WRONG', 'BELONGS_TO_OTHER_RECORD',
    'HOLD_ENDED_AT_PROVIDER', 'SETTLED_WITH_THE_PERSON', 'FOR_ANOTHER_PURPOSE')),
  evidence text NOT NULL CONSTRAINT item_settlements_evidence_check
    CHECK (evidence ~ '^[0-9a-f]{64}$'),
  -- STATED: waits for the second person. CONFIRMED: the item was closed with it. WITHDRAWN: taken back by the
  -- person who stated it. VOID: something was reported since, or that person is no longer staff
  status text NOT NULL DEFAULT 'STATED' CONSTRAINT item_settlements_status_check
    CHECK (status IN ('STATED', 'CONFIRMED', 'WITHDRAWN', 'VOID')),
  stated_by_user_id uuid NOT NULL,
  stated_at timestamptz NOT NULL CONSTRAINT item_settlements_stated_at_check
    CHECK (isfinite(stated_at)),
  confirmed_by_user_id uuid,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT item_settlements_second_person_check
    CHECK (confirmed_by_user_id <> stated_by_user_id),
  CONSTRAINT item_settlements_ended_check CHECK (
    (ended_at IS NULL) = (status = 'STATED')
    AND (ended_at IS NULL OR isfinite(ended_at))
    AND (confirmed_by_user_id IS NOT NULL) = (status = 'CONFIRMED')
  )
);

-- one statement waits at a time, and an item is closed with one
CREATE UNIQUE INDEX item_settlements_open_key ON commerce.item_settlements (reconciliation_item_id)
  WHERE status IN ('STATED', 'CONFIRMED');
CREATE INDEX item_settlements_item_idx ON commerce.item_settlements (reconciliation_item_id);

CREATE FUNCTION commerce.item_settlements_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status <> 'STATED'
    OR (to_jsonb(NEW) - ARRAY['status', 'confirmed_by_user_id', 'ended_at'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'confirmed_by_user_id', 'ended_at']) THEN
    RAISE EXCEPTION 'commerce.item_settlements what was stated is fixed and ends once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'item_settlements_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER item_settlements_guard_update
  BEFORE UPDATE ON commerce.item_settlements
  FOR EACH ROW EXECUTE FUNCTION commerce.item_settlements_guard();
CREATE TRIGGER item_settlements_no_delete
  BEFORE DELETE ON commerce.item_settlements
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_delete();
CREATE TRIGGER item_settlements_no_truncate
  BEFORE TRUNCATE ON commerce.item_settlements
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_delete();

COMMENT ON TABLE commerce.item_settlements IS 'CONFIDENTIAL: what one staff member found and settled at the provider about an alert, and which second one confirmed it.';
COMMENT ON COLUMN commerce.item_settlements.stated_by_user_id IS 'CONFIDENTIAL: the staff member who stated it; never logged.';
COMMENT ON COLUMN commerce.item_settlements.confirmed_by_user_id IS 'CONFIDENTIAL: the second staff member; never logged.';

-- Who confirmed what became of a request for money, or sent it once more: a hold, a charge, a release, a refund or a
-- payout. The act itself is kept, because the item that it closes keeps the kind it was opened with. That person never
-- confirms an alert about the same money. operation_id is the number of the request, of a payment or of a payout.
CREATE TABLE commerce.request_confirmers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id uuid NOT NULL,
  confirmed_by_user_id uuid NOT NULL,
  confirmed_at timestamptz NOT NULL CONSTRAINT request_confirmers_confirmed_at_check
    CHECK (isfinite(confirmed_at)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX request_confirmers_operation_idx ON commerce.request_confirmers (operation_id);

CREATE TRIGGER request_confirmers_append_only
  BEFORE UPDATE OR DELETE ON commerce.request_confirmers
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();
CREATE TRIGGER request_confirmers_no_truncate
  BEFORE TRUNCATE ON commerce.request_confirmers
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

COMMENT ON TABLE commerce.request_confirmers IS 'CONFIDENTIAL: which staff member confirmed what became of a request for money, or sent it once more, and when (append only).';
COMMENT ON COLUMN commerce.request_confirmers.confirmed_by_user_id IS 'CONFIDENTIAL: the staff member who confirmed it or sent it once more; never logged.';
