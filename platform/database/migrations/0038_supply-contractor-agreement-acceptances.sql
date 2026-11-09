-- 0038_supply-contractor-agreement-acceptances.sql (FIX-CON-002)
-- owner: marketplace-supply
--
-- The record that a contractor administrator accepted the contractor agreement, as a versioned
-- placeholder (FIX-CON-002 decisions D-4 to D-6; OD-W3-01, counsel question A-1, is open). The row
-- stores who accepted (a user id, by reference), which agreement version (a label), and when. It
-- stores NO agreement wording, no classification term and no status: the wording and the first
-- active version arrive with counsel's answer and a later requirement. Until a version is active
-- the application refuses every acceptance, so this table stays empty (fail closed). One row per
-- company and version. It is a consent record, so it is append only in the database: UPDATE, DELETE
-- and TRUNCATE are refused (the identity.terms_acceptances precedent, 0006). Expand only: one table,
-- one guard function, three triggers, comments. Only SQL valid on PostgreSQL 16 and 18.

CREATE TABLE supply.contractor_agreement_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id uuid NOT NULL REFERENCES supply.contractors (id),
  version_label text NOT NULL CONSTRAINT contractor_agreement_acceptances_version_label_check
    CHECK (version_label ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  accepted_by_user_id uuid NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contractor_agreement_acceptances_contractor_version_key
    UNIQUE (contractor_id, version_label)
);

CREATE INDEX contractor_agreement_acceptances_accepted_idx
  ON supply.contractor_agreement_acceptances (contractor_id, accepted_at DESC);

CREATE FUNCTION supply.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

CREATE TRIGGER contractor_agreement_acceptances_no_update
  BEFORE UPDATE ON supply.contractor_agreement_acceptances
  FOR EACH ROW EXECUTE FUNCTION supply.reject_update();

CREATE TRIGGER contractor_agreement_acceptances_no_delete
  BEFORE DELETE ON supply.contractor_agreement_acceptances
  FOR EACH ROW EXECUTE FUNCTION supply.reject_append_only_change();

CREATE TRIGGER contractor_agreement_acceptances_no_truncate
  BEFORE TRUNCATE ON supply.contractor_agreement_acceptances
  FOR EACH STATEMENT EXECUTE FUNCTION supply.reject_append_only_change();

COMMENT ON TABLE supply.contractor_agreement_acceptances IS 'CONFIDENTIAL: a contractor administrator accepted a labelled version of the contractor agreement (actor, version label, time). Holds no agreement wording (OD-W3-01). Append only.';
COMMENT ON COLUMN supply.contractor_agreement_acceptances.accepted_by_user_id IS 'CONFIDENTIAL: Customer & Identity user id, by reference.';
