-- 0072_identity-contact-addresses.sql (FIX-ID-008; version provisional, renumbered at merge)
-- owner: customer-identity
--
-- A person's own contact address for delivery (FIX-ID-008 plan decisions D-1, D-4, D-6, D-8; founder
-- round 19, OD-W7-03 option B: email only, no phone, SMS or push token). The first flow that uses a
-- contact field (0006: "contact fields arrive additively with the first flow that uses them"). Expand
-- only: one table, its guard and two permission rows. Only SQL valid on PostgreSQL 16 and 18.
--
-- identity.contact_addresses holds at most one address per user and channel. A new or changed address
-- is UNVERIFIED; only VerifyContactAddress moves it to VERIFIED and stamps verified_at. Changing the
-- address returns it to UNVERIFIED with no verified_at. Rows are removed only by the account erasure
-- (EraseUserPersonalData under ADR-0017); the address never appears in an audit row, an event or a
-- log line.

CREATE TABLE identity.contact_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES identity.users (id),
  channel text NOT NULL CONSTRAINT contact_addresses_channel_check CHECK (channel = 'email'),
  address text NOT NULL CONSTRAINT contact_addresses_address_check
    CHECK (char_length(address) BETWEEN 3 AND 254 AND address !~ '[[:space:][:cntrl:]]'),
  state text NOT NULL DEFAULT 'UNVERIFIED' CONSTRAINT contact_addresses_state_check
    CHECK (state IN ('UNVERIFIED', 'VERIFIED')),
  verified_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT contact_addresses_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT contact_addresses_verified_check CHECK ((state = 'VERIFIED') = (verified_at IS NOT NULL)),
  CONSTRAINT contact_addresses_user_channel_key UNIQUE (user_id, channel)
);

CREATE FUNCTION identity.contact_addresses_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.user_id IS DISTINCT FROM OLD.user_id
    OR NEW.channel IS DISTINCT FROM OLD.channel
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'identity.contact_addresses identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contact_addresses_identity_fixed';
  END IF;
  -- a changed address is never still verified: it must be proven again
  IF NEW.address IS DISTINCT FROM OLD.address AND NEW.state = 'VERIFIED' THEN
    RAISE EXCEPTION 'identity.contact_addresses a changed address is unverified'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contact_addresses_change_unverified';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER contact_addresses_guard_update
  BEFORE UPDATE ON identity.contact_addresses
  FOR EACH ROW EXECUTE FUNCTION identity.contact_addresses_guard();

COMMENT ON TABLE identity.contact_addresses IS
  'CONFIDENTIAL. A user''s own contact address per channel (email only, FIX-ID-008) with its verification state; read by Engagement only through GetDeliveryAddress; erased with the account.';

-- Permissions: two self-service keys with no resource type (the 0015 pattern), held by the homeowner
-- role only (OD-W7-18 option A: homeowner notices; technician notices are deferred). Not recovery
-- keys: a SUSPENDED or CLOSED account neither reads nor sets an address through a route.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('contact-address.read', NULL, false),
  ('contact-address.set', NULL, false)
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM identity.roles r
CROSS JOIN identity.permissions p
WHERE r.key = 'homeowner'
  AND p.key IN ('contact-address.read', 'contact-address.set')
ON CONFLICT (role_id, permission_id) DO NOTHING;
