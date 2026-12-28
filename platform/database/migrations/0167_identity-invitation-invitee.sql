-- 0167_identity-invitation-invitee.sql (company invitation for one person)
-- owner: customer-identity
--
-- Whom an organization invitation is for (plan docs/implementation/company-invitation-invitee-plan.md).
-- Expand only: one nullable column, no default and no change of a stored row. The value is an
-- HMAC-SHA-256 of the invited address under the secret of the link. That secret is stored nowhere,
-- so the value gives no address. An invitation made before this file has none: it is for nobody, is
-- no longer accepted, and ends by its own expiry. Like its secret, the value never changes. Only SQL
-- valid on PostgreSQL 16 and 18.

ALTER TABLE identity.organization_invitations
  ADD COLUMN invitee_digest text CONSTRAINT organization_invitations_invitee_digest_check
    CHECK (invitee_digest ~ '^[0-9a-f]{64}$');

COMMENT ON COLUMN identity.organization_invitations.invitee_digest IS 'CONFIDENTIAL: whom the invitation is for, as an HMAC-SHA-256 under the secret of the link (stored nowhere); null when made before this column: such an invitation is not accepted.';

-- as 0030, with the new column among the values that are fixed at the creation
CREATE OR REPLACE FUNCTION identity.organization_invitations_status_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status NOT IN ('CREATED', 'SENT', 'ACCEPTED', 'EXPIRED', 'REVOKED') THEN
    RETURN NEW; -- organization_invitations_status_check names it
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'CREATED' THEN
      RAISE EXCEPTION 'identity.organization_invitations: an invitation is created as CREATED, not %', NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_invitations_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status THEN
    -- the identity of an invitation never changes: its organization, roles, secret and expiry
    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
      OR NEW.role_keys IS DISTINCT FROM OLD.role_keys
      OR NEW.secret_hash IS DISTINCT FROM OLD.secret_hash
      OR NEW.invitee_digest IS DISTINCT FROM OLD.invitee_digest
      OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
      OR NEW.invited_by_user_id IS DISTINCT FROM OLD.invited_by_user_id THEN
      RAISE EXCEPTION 'identity.organization_invitations: an invitation''s organization, roles, secret, invitee and expiry are fixed'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_invitations_status_transition_check';
    END IF;
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) IN (
    ('CREATED', 'SENT'),
    ('SENT', 'ACCEPTED'),
    ('SENT', 'EXPIRED'),
    ('CREATED', 'REVOKED'),
    ('SENT', 'REVOKED')
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'identity.organization_invitations: % -> % is not an invitation transition', OLD.status, NEW.status
    USING ERRCODE = 'check_violation', CONSTRAINT = 'organization_invitations_status_transition_check';
END;
$$;
