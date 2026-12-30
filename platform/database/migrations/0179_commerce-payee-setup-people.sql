-- 0179_commerce-payee-setup-people.sql (FIX-COM-005 box 2; OD-COM-002-06, recommended option for test money)
-- owner: commerce
--
-- Which staff member had a hand in setting up a contractor company's account at the payment provider: asked for
-- the account, recovered it, or asked for another setup address. Whoever has that address enters the bank
-- account, so none of them may send money there: the database itself refuses their release of a payout of that
-- company, and their repeat of one. It holds in both orders: whoever released or repeated a payout of the company
-- is refused here. One lock for the company at the provider lets neither pass the other. Written before the
-- provider is asked. Append only.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- Retention: deferred like every commerce record (OD-W6-14); the schema refuses DELETE and TRUNCATE.

CREATE TABLE commerce.payee_setup_people (
  payee_organization_id uuid NOT NULL,
  provider text NOT NULL CONSTRAINT payee_setup_people_provider_check
    CHECK (provider ~ '^[a-z][a-z0-9-]{0,31}$'),
  -- Customer & Identity, by reference
  user_id uuid NOT NULL,
  first_at timestamptz NOT NULL CONSTRAINT payee_setup_people_first_at_check CHECK (isfinite(first_at)),
  PRIMARY KEY (payee_organization_id, provider, user_id)
);

-- those who asked for an account before this rule; who recovered a lost one or asked for a later address is only
-- in the audit record
INSERT INTO commerce.payee_setup_people (payee_organization_id, provider, user_id, first_at)
SELECT payee_organization_id, provider, asked_by_user_id, min(asked_at)
  FROM commerce.payee_onboarding_intents
 GROUP BY payee_organization_id, provider, asked_by_user_id;

CREATE TRIGGER payee_setup_people_append_only
  BEFORE UPDATE OR DELETE ON commerce.payee_setup_people
  FOR EACH ROW EXECUTE FUNCTION commerce.reject_append_only_change();

CREATE TRIGGER payee_setup_people_no_truncate
  BEFORE TRUNCATE ON commerce.payee_setup_people
  FOR EACH STATEMENT EXECUTE FUNCTION commerce.reject_append_only_change();

-- held until the transaction ends; the commands take it first as well
CREATE FUNCTION commerce.lock_payee_people(payee_organization_id uuid, provider text) RETURNS void
LANGUAGE sql
AS $$
  SELECT pg_advisory_xact_lock(
    hashtextextended('commerce.payee-people:' || provider || ':' || payee_organization_id::text, 0));
$$;

CREATE FUNCTION commerce.payout_release_by_another_person() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM commerce.lock_payee_people(i.payee_organization_id, i.provider)
    FROM commerce.payout_release_intents i WHERE i.operation_id = NEW.operation_id;
  -- a release carries its company; a repeat names the release
  IF EXISTS (
    SELECT 1 FROM commerce.payout_release_intents i
      JOIN commerce.payee_setup_people s
        ON s.payee_organization_id = i.payee_organization_id AND s.provider = i.provider
     WHERE i.operation_id = NEW.operation_id AND s.user_id = NEW.asked_by_user_id
  ) THEN
    RAISE EXCEPTION 'commerce.% whoever set up the company does not release its payout', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payout_release_by_another_person';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER payout_release_intents_another_person
  AFTER INSERT ON commerce.payout_release_intents
  FOR EACH ROW EXECUTE FUNCTION commerce.payout_release_by_another_person();

CREATE TRIGGER payout_release_repeats_another_person
  AFTER INSERT ON commerce.payout_release_repeats
  FOR EACH ROW EXECUTE FUNCTION commerce.payout_release_by_another_person();

CREATE FUNCTION commerce.payee_setup_by_another_person() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM commerce.lock_payee_people(NEW.payee_organization_id, NEW.provider);
  IF EXISTS (
    SELECT 1 FROM commerce.payout_release_intents i
     WHERE i.payee_organization_id = NEW.payee_organization_id AND i.provider = NEW.provider
       AND (i.asked_by_user_id = NEW.user_id OR EXISTS (
         SELECT 1 FROM commerce.payout_release_repeats r
          WHERE r.operation_id = i.operation_id AND r.asked_by_user_id = NEW.user_id))
  ) THEN
    RAISE EXCEPTION 'commerce.% whoever released a payout of the company does not set it up', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payee_setup_by_another_person';
  END IF;
  RETURN NULL;
END;
$$;

-- after the copy above: a person of before this rule may be both, and the check before a payout is sent sees that
CREATE TRIGGER payee_setup_people_another_person
  AFTER INSERT ON commerce.payee_setup_people
  FOR EACH ROW EXECUTE FUNCTION commerce.payee_setup_by_another_person();

COMMENT ON TABLE commerce.payee_setup_people IS 'CONFIDENTIAL: which staff members had a hand in setting up a company''s account at the payment provider, and so may not release its payouts (append only).';
COMMENT ON COLUMN commerce.payee_setup_people.payee_organization_id IS 'CONFIDENTIAL: the payee contractor company, by reference; never logged.';
COMMENT ON COLUMN commerce.payee_setup_people.user_id IS 'CONFIDENTIAL: the staff member; never logged.';
