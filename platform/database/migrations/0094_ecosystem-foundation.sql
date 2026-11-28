-- 0094_ecosystem-foundation.sql (FIX-ECO-001)
-- owner: ecosystem
--
-- The ten Ecosystem Platform entities and the idempotency key, in the ecosystem schema (Ecosystem
-- Platform Domain Specification sections 3 to 6, 12, 13 and 18; Data Architecture sections 5 to 10
-- and 25; Architecture Constitution section 14; FIX-ECO-001 decisions D-1 to D-25). Written only by
-- the domain's repositories through the caller's Transaction. The aggregates are: the partner with
-- its organizations; the integration with its credential references and webhook endpoints; the
-- webhook delivery; the partner entitlement; and three keyed records written by syncs (external
-- identifiers, external catalogue references, sync checkpoints). The integration and delivery
-- states are constrained text with the values of specification section 5; the legal moves between
-- them are FIX-ECO-003's: no state-machine trigger exists here.
--
-- What is deliberately not here (founder round 24, 2026-11-27). No real partner, endpoint,
-- credential or data is seeded (OD-W10-03 A: a scripted partner only). No column holds a secret,
-- key, password or signing secret (invariant 5; OD-W10-06 A): a credential reference holds only the
-- name of the Railway variable that holds the secret, in a fixed format that can never name a
-- platform secret; no bytea, json or jsonb column exists. Nothing about a homeowner, a home or a job
-- is stored or can be mapped (OD-W10-04 A): an external identifier maps only Ecosystem's own partner
-- and partner-organization records, and an entitlement or a delivery names only Ecosystem's own
-- canonical events. Nothing from a partner is content (OD-W10-05 A): catalogue references keep the
-- source, id, version and sync time only. No payload, signature, attempt or timeout column (the
-- contracts and mechanics are FIX-ECO-004 and FIX-ECO-006's). No health threshold (OD-W10-11). No
-- partner person, sign-in, role, permission or membership (outline G-15; ADR-0012 R8). No
-- retention duration (OD-W10-07).
--
-- Nothing is deleted. Every entity table refuses DELETE and TRUNCATE while OD-W10-07 is open: the
-- records are kept under deferred retention classes, never purged by a job, and deleted only
-- through the ADR-0017 erasure path. No row names a homeowner or a property; the only personal
-- references are the staff user ids on entitlements, kept anonymous like every audit row (FD-14
-- statements 2 and 3). Only ecosystem.aggregate_operations, the idempotency keys, has no delete
-- guard, because the expiry operation FIX-ECO-002 exports removes keys 30 days old (FD-14
-- statement 8). Staff user and event ids are bare identifiers of other domains with no foreign key
-- and no cross-schema name (Data Architecture section 10). Classification (Data Architecture
-- section 9) is in the table and column comments. Every CHECK and unique constraint is named so a
-- test can tell which one fired. Only SQL valid on PostgreSQL 16 and 18.

-- Guards ----------------------------------------------------------------------------------------

-- UPDATE, DELETE and TRUNCATE are refused on append-only records.
CREATE FUNCTION ecosystem.reject_append_only_change() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% is append only: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_append_only';
END;
$$;

-- DELETE and TRUNCATE are refused on every entity table while OD-W10-07 is open. The test harness
-- drops the schema; it never deletes rows.
CREATE FUNCTION ecosystem.reject_delete() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '%.% rows are never deleted: % is not permitted', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'check_violation', CONSTRAINT = TG_TABLE_NAME || '_no_delete';
END;
$$;

-- Partner (decisions D-2, D-4) ------------------------------------------------------------------

CREATE TABLE ecosystem.partners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- the webhook provider-label format (platform/webhooks): /webhooks/integrations/<partner_key>
  partner_key text NOT NULL CONSTRAINT partners_partner_key_check
    CHECK (char_length(partner_key) <= 64 AND partner_key ~ '^[a-z0-9][a-z0-9-]*$'),
  display_name text NOT NULL CONSTRAINT partners_display_name_check
    CHECK (char_length(display_name) BETWEEN 1 AND 200 AND display_name ~ '\S'
      AND display_name !~ '[\x01-\x1f\x7f-\x9f]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT partners_partner_key_key UNIQUE (partner_key)
);

COMMENT ON TABLE ecosystem.partners IS 'CONFIDENTIAL: an outside company Fixora connects to (the integration counterparty); no person, contact or agreement (append only).';

-- Partner organization (decisions D-2, D-5) -----------------------------------------------------

CREATE TABLE ecosystem.partner_organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL CONSTRAINT partner_organizations_partner_id_fkey
    REFERENCES ecosystem.partners (id),
  display_name text NOT NULL CONSTRAINT partner_organizations_display_name_check
    CHECK (char_length(display_name) BETWEEN 1 AND 200 AND display_name ~ '\S'
      AND display_name !~ '[\x01-\x1f\x7f-\x9f]'),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- the target of the external identifier's "an organization of the same partner" key
  CONSTRAINT partner_organizations_id_partner_key UNIQUE (id, partner_id)
);

CREATE INDEX partner_organizations_partner_idx ON ecosystem.partner_organizations (partner_id);

COMMENT ON TABLE ecosystem.partner_organizations IS 'CONFIDENTIAL: an organization unit of one partner, the future scope of an organization grant (ADR-0012 R8); no person or membership (append only).';

-- Integration (decision D-6) --------------------------------------------------------------------

CREATE TABLE ecosystem.integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL CONSTRAINT integrations_partner_id_fkey
    REFERENCES ecosystem.partners (id),
  -- which partner adapter (FIX-ECO-006) the connection uses: an opaque label, no list seeded
  adapter_key text NOT NULL CONSTRAINT integrations_adapter_key_check
    CHECK (char_length(adapter_key) <= 64 AND adapter_key ~ '^[a-z0-9][a-z0-9-]*$'),
  state text NOT NULL DEFAULT 'DRAFT' CONSTRAINT integrations_state_check
    CHECK (state IN (
      'DRAFT', 'CONFIGURED', 'TESTING', 'ACTIVE', 'FAILED', 'DEGRADED', 'DISABLED'
    )),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT integrations_version_check CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- the target of the delivery's "the integration of the same partner" key
  CONSTRAINT integrations_id_partner_key UNIQUE (id, partner_id)
);

CREATE INDEX integrations_partner_idx ON ecosystem.integrations (partner_id);
CREATE INDEX integrations_state_changed_idx ON ecosystem.integrations (state, state_changed_at);

-- Whose connection it is and through which adapter is fixed once it exists. Only the state, its
-- time, the version and updated_at move.
CREATE FUNCTION ecosystem.integrations_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.adapter_key IS DISTINCT FROM OLD.adapter_key
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.integrations identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'integrations_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER integrations_guard_update
  BEFORE UPDATE ON ecosystem.integrations
  FOR EACH ROW EXECUTE FUNCTION ecosystem.integrations_guard();

COMMENT ON TABLE ecosystem.integrations IS 'CONFIDENTIAL: one connection to a partner system through a named adapter, and its state (no secret, no configuration blob).';

-- Webhook endpoint (decision D-8) ---------------------------------------------------------------

CREATE TABLE ecosystem.webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL CONSTRAINT webhook_endpoints_integration_id_fkey
    REFERENCES ecosystem.integrations (id),
  -- a storage rule only: https, a host with no user information, optional :443, a path with no
  -- query and no fragment, so no credential can ride in a stored address (invariant 5). The
  -- destination guard is FIX-ECO-006's, at registration and at send.
  url text NOT NULL CONSTRAINT webhook_endpoints_url_check
    CHECK (char_length(url) BETWEEN 12 AND 2048
      AND url ~ '^https://[A-Za-z0-9.-]+(:443)?(/[A-Za-z0-9._~!$&''()*+,;=:@%/-]*)?$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- the target of the credential reference's and the delivery's "an endpoint of the same
  -- integration" keys
  CONSTRAINT webhook_endpoints_id_integration_key UNIQUE (id, integration_id)
);

CREATE INDEX webhook_endpoints_integration_idx ON ecosystem.webhook_endpoints (integration_id);

COMMENT ON TABLE ecosystem.webhook_endpoints IS 'CONFIDENTIAL: a partner address Fixora delivers webhooks to, registered by staff (append only; no credential in the address).';
COMMENT ON COLUMN ecosystem.webhook_endpoints.url IS 'CONFIDENTIAL: the partner''s https address (no user information, query or fragment); never logged.';

-- Integration credential reference (invariant 5; OD-W10-06 A; decision D-7) --------------------

CREATE TABLE ecosystem.integration_credential_refs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL CONSTRAINT integration_credential_refs_integration_id_fkey
    REFERENCES ecosystem.integrations (id),
  -- FIX-ECO-006: separate secrets each way
  purpose text NOT NULL CONSTRAINT integration_credential_refs_purpose_check
    CHECK (purpose IN ('OUTBOUND_SIGNING', 'INBOUND_VERIFICATION')),
  -- OD-W10-09 A: an outbound signing secret is per endpoint
  webhook_endpoint_id uuid,
  -- the NAME of the Railway variable that holds the secret, never the secret: a fixed prefix no
  -- platform variable carries, so a reference can never name a platform secret (G-ECO-001-1)
  variable_name text NOT NULL CONSTRAINT integration_credential_refs_variable_name_check
    CHECK (char_length(variable_name) <= 128
      AND variable_name ~ '^INTEGRATION_SECRET_[A-Z0-9]+(_[A-Z0-9]+)*$'),
  registered_at timestamptz NOT NULL CONSTRAINT integration_credential_refs_registered_at_check
    CHECK (isfinite(registered_at)),
  -- rotation: written once; two references of one purpose may be unretired during an overlap
  retired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- no variable is shared between integrations, directions or endpoints
  CONSTRAINT integration_credential_refs_variable_name_key UNIQUE (variable_name),
  CONSTRAINT integration_credential_refs_endpoint_check
    CHECK ((purpose = 'OUTBOUND_SIGNING') = (webhook_endpoint_id IS NOT NULL)),
  CONSTRAINT integration_credential_refs_endpoint_fkey FOREIGN KEY (webhook_endpoint_id, integration_id)
    REFERENCES ecosystem.webhook_endpoints (id, integration_id),
  CONSTRAINT integration_credential_refs_retired_check
    CHECK (retired_at IS NULL OR (isfinite(retired_at) AND retired_at >= registered_at))
);

CREATE INDEX integration_credential_refs_current_idx
  ON ecosystem.integration_credential_refs (integration_id, purpose) WHERE retired_at IS NULL;

-- A reference's identity is fixed; its retirement is written once.
CREATE FUNCTION ecosystem.integration_credential_refs_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.integration_id IS DISTINCT FROM OLD.integration_id
    OR NEW.purpose IS DISTINCT FROM OLD.purpose
    OR NEW.webhook_endpoint_id IS DISTINCT FROM OLD.webhook_endpoint_id
    OR NEW.variable_name IS DISTINCT FROM OLD.variable_name
    OR NEW.registered_at IS DISTINCT FROM OLD.registered_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.integration_credential_refs identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'integration_credential_refs_identity_fixed';
  END IF;
  IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
    RAISE EXCEPTION 'ecosystem.integration_credential_refs a retirement is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'integration_credential_refs_retired_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER integration_credential_refs_guard_update
  BEFORE UPDATE ON ecosystem.integration_credential_refs
  FOR EACH ROW EXECUTE FUNCTION ecosystem.integration_credential_refs_guard();

COMMENT ON TABLE ecosystem.integration_credential_refs IS 'CONFIDENTIAL: a reference to an integration secret held as a Railway variable (OD-W10-06 A): the variable name only, never the secret.';
COMMENT ON COLUMN ecosystem.integration_credential_refs.variable_name IS 'CONFIDENTIAL: the name of the Railway variable holding the secret, never the secret itself; never logged or returned with the secret.';

-- Partner entitlement (invariant 6; OD-W10-12 A, OD-W10-04 A; decision D-10) --------------------

CREATE TABLE ecosystem.partner_entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL CONSTRAINT partner_entitlements_partner_id_fkey
    REFERENCES ecosystem.partners (id),
  -- the closed list: Ecosystem's own canonical events only (specification section 9), so no other
  -- domain's event can be entitled (OD-W10-04 A); the test event is FIX-ECO-004's (G-ECO-001-2)
  entitlement_key text NOT NULL CONSTRAINT partner_entitlements_entitlement_key_check
    CHECK (entitlement_key IN (
      'PARTNER_CREATED', 'INTEGRATION_CONFIGURED', 'INTEGRATION_ACTIVATED', 'INTEGRATION_DEGRADED',
      'INTEGRATION_DISABLED', 'EXTERNAL_IDENTIFIER_MAPPED', 'WEBHOOK_DELIVERY_FAILED',
      'EXTERNAL_CATALOG_SYNCED'
    )),
  -- the granting staff member (Customer & Identity user): by reference
  granted_by_user_id uuid NOT NULL,
  -- opaque code: no list is seeded
  grant_reason_code text NOT NULL CONSTRAINT partner_entitlements_grant_reason_code_check
    CHECK (grant_reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  granted_at timestamptz NOT NULL CONSTRAINT partner_entitlements_granted_at_check
    CHECK (isfinite(granted_at)),
  revoked_by_user_id uuid,
  revoke_reason_code text CONSTRAINT partner_entitlements_revoke_reason_code_check
    CHECK (revoke_reason_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  revoked_at timestamptz,
  version integer NOT NULL DEFAULT 1 CONSTRAINT partner_entitlements_version_check
    CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- the target of the delivery's "an entitlement of the same partner for its event type" key
  CONSTRAINT partner_entitlements_id_partner_key_key UNIQUE (id, partner_id, entitlement_key),
  -- a revocation names its person, its reason and its instant together, not before the grant
  CONSTRAINT partner_entitlements_revoked_check
    CHECK ((revoked_by_user_id IS NULL) = (revoked_at IS NULL)
      AND (revoke_reason_code IS NULL) = (revoked_at IS NULL)
      AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= granted_at)))
);

-- deny by default, and at most one current entitlement per partner and key
CREATE UNIQUE INDEX partner_entitlements_current_key
  ON ecosystem.partner_entitlements (partner_id, entitlement_key) WHERE revoked_at IS NULL;

-- What was granted, to whom, by whom and why is fixed; a revocation is written once.
CREATE FUNCTION ecosystem.partner_entitlements_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.entitlement_key IS DISTINCT FROM OLD.entitlement_key
    OR NEW.granted_by_user_id IS DISTINCT FROM OLD.granted_by_user_id
    OR NEW.grant_reason_code IS DISTINCT FROM OLD.grant_reason_code
    OR NEW.granted_at IS DISTINCT FROM OLD.granted_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.partner_entitlements identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'partner_entitlements_identity_fixed';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
      OR NEW.revoked_by_user_id IS DISTINCT FROM OLD.revoked_by_user_id
      OR NEW.revoke_reason_code IS DISTINCT FROM OLD.revoke_reason_code) THEN
    RAISE EXCEPTION 'ecosystem.partner_entitlements a revocation is written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'partner_entitlements_revoked_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER partner_entitlements_guard_update
  BEFORE UPDATE ON ecosystem.partner_entitlements
  FOR EACH ROW EXECUTE FUNCTION ecosystem.partner_entitlements_guard();

COMMENT ON TABLE ecosystem.partner_entitlements IS 'CONFIDENTIAL: a grant to a partner of one of Ecosystem''s own events (deny by default; closed key list), who granted and revoked it and why.';
COMMENT ON COLUMN ecosystem.partner_entitlements.granted_by_user_id IS 'CONFIDENTIAL: the Customer & Identity staff user who granted it; kept anonymous on erasure like an audit actor; never logged.';
COMMENT ON COLUMN ecosystem.partner_entitlements.revoked_by_user_id IS 'CONFIDENTIAL: the Customer & Identity staff user who revoked it; kept anonymous on erasure like an audit actor; never logged.';

-- Webhook delivery (invariant 3; decision D-9) --------------------------------------------------

CREATE TABLE ecosystem.webhook_deliveries (
  -- the stable delivery id the receiver deduplicates by
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  webhook_endpoint_id uuid NOT NULL,
  partner_entitlement_id uuid NOT NULL,
  -- the same closed list as the entitlement key (OD-W10-04 A)
  event_type text NOT NULL CONSTRAINT webhook_deliveries_event_type_check
    CHECK (event_type IN (
      'PARTNER_CREATED', 'INTEGRATION_CONFIGURED', 'INTEGRATION_ACTIVATED', 'INTEGRATION_DEGRADED',
      'INTEGRATION_DISABLED', 'EXTERNAL_IDENTIFIER_MAPPED', 'WEBHOOK_DELIVERY_FAILED',
      'EXTERNAL_CATALOG_SYNCED'
    )),
  -- the canonical event carried: by reference
  source_event_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'PENDING' CONSTRAINT webhook_deliveries_state_check
    CHECK (state IN ('PENDING', 'SENT', 'ACKNOWLEDGED', 'RETRYING', 'FAILED_FINAL')),
  state_changed_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CONSTRAINT webhook_deliveries_version_check
    CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- one delivery per event per endpoint: a duplicate consumer delivery conflicts
  CONSTRAINT webhook_deliveries_event_key UNIQUE (webhook_endpoint_id, source_event_id),
  CONSTRAINT webhook_deliveries_endpoint_fkey FOREIGN KEY (webhook_endpoint_id, integration_id)
    REFERENCES ecosystem.webhook_endpoints (id, integration_id),
  CONSTRAINT webhook_deliveries_integration_fkey FOREIGN KEY (integration_id, partner_id)
    REFERENCES ecosystem.integrations (id, partner_id),
  -- invariant 6 by key: an entitlement of the same partner for the same event type
  CONSTRAINT webhook_deliveries_entitlement_fkey
    FOREIGN KEY (partner_entitlement_id, partner_id, event_type)
    REFERENCES ecosystem.partner_entitlements (id, partner_id, entitlement_key)
);

CREATE INDEX webhook_deliveries_state_changed_idx
  ON ecosystem.webhook_deliveries (state, state_changed_at);
CREATE INDEX webhook_deliveries_entitlement_idx
  ON ecosystem.webhook_deliveries (partner_entitlement_id);

-- What is delivered, where, under which entitlement is fixed once it exists. Only the state, its
-- time, the version and updated_at move.
CREATE FUNCTION ecosystem.webhook_deliveries_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.integration_id IS DISTINCT FROM OLD.integration_id
    OR NEW.webhook_endpoint_id IS DISTINCT FROM OLD.webhook_endpoint_id
    OR NEW.partner_entitlement_id IS DISTINCT FROM OLD.partner_entitlement_id
    OR NEW.event_type IS DISTINCT FROM OLD.event_type
    OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.webhook_deliveries identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'webhook_deliveries_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER webhook_deliveries_guard_update
  BEFORE UPDATE ON ecosystem.webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION ecosystem.webhook_deliveries_guard();

COMMENT ON TABLE ecosystem.webhook_deliveries IS 'CONFIDENTIAL: one outbound delivery of an entitled Ecosystem event to one partner endpoint, and its state (no payload).';
COMMENT ON COLUMN ecosystem.webhook_deliveries.source_event_id IS 'INTERNAL: the canonical event carried, by reference (no foreign key).';

-- External identifier (invariant 2; OD-W10-04 A; decision D-11) ---------------------------------

CREATE TABLE ecosystem.external_identifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL CONSTRAINT external_identifiers_partner_id_fkey
    REFERENCES ecosystem.partners (id),
  -- the source namespace inside the partner's system (provider-label format)
  external_source text NOT NULL CONSTRAINT external_identifiers_external_source_check
    CHECK (char_length(external_source) <= 64 AND external_source ~ '^[a-z0-9][a-z0-9-]*$'),
  -- adapter metadata, never an internal key (Constitution section 14)
  external_id text NOT NULL CONSTRAINT external_identifiers_external_id_check
    CHECK (char_length(external_id) BETWEEN 1 AND 256 AND external_id ~ '\S'
      AND external_id !~ '[\x01-\x1f\x7f-\x9f]'),
  source_version text NOT NULL CONSTRAINT external_identifiers_source_version_check
    CHECK (char_length(source_version) BETWEEN 1 AND 256 AND source_version ~ '\S'
      AND source_version !~ '[\x01-\x1f\x7f-\x9f]'),
  last_synced_at timestamptz NOT NULL CONSTRAINT external_identifiers_last_synced_at_check
    CHECK (isfinite(last_synced_at)),
  -- OD-W10-04 A: only Ecosystem's own records can be mapped; no person, home or job
  subject_type text NOT NULL CONSTRAINT external_identifiers_subject_type_check
    CHECK (subject_type IN ('PARTNER', 'PARTNER_ORGANIZATION')),
  partner_organization_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- an external identifier maps once per source
  CONSTRAINT external_identifiers_source_key UNIQUE (partner_id, external_source, external_id),
  CONSTRAINT external_identifiers_subject_check
    CHECK ((subject_type = 'PARTNER_ORGANIZATION') = (partner_organization_id IS NOT NULL)),
  CONSTRAINT external_identifiers_organization_fkey FOREIGN KEY (partner_organization_id, partner_id)
    REFERENCES ecosystem.partner_organizations (id, partner_id)
);

CREATE INDEX external_identifiers_organization_idx
  ON ecosystem.external_identifiers (partner_organization_id)
  WHERE partner_organization_id IS NOT NULL;
CREATE INDEX external_identifiers_synced_idx
  ON ecosystem.external_identifiers (partner_id, last_synced_at);

-- The mapping is fixed; a re-sync moves the source version only with a strictly later sync time.
CREATE FUNCTION ecosystem.external_identifiers_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.external_source IS DISTINCT FROM OLD.external_source
    OR NEW.external_id IS DISTINCT FROM OLD.external_id
    OR NEW.subject_type IS DISTINCT FROM OLD.subject_type
    OR NEW.partner_organization_id IS DISTINCT FROM OLD.partner_organization_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.external_identifiers identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'external_identifiers_identity_fixed';
  END IF;
  IF NEW.last_synced_at <= OLD.last_synced_at THEN
    RAISE EXCEPTION 'ecosystem.external_identifiers only a later sync is recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'external_identifiers_sync_order';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER external_identifiers_guard_update
  BEFORE UPDATE ON ecosystem.external_identifiers
  FOR EACH ROW EXECUTE FUNCTION ecosystem.external_identifiers_guard();

COMMENT ON TABLE ecosystem.external_identifiers IS 'CONFIDENTIAL: a partner system''s id for one of Ecosystem''s own records (partner or partner organization), with source, version and sync time.';
COMMENT ON COLUMN ecosystem.external_identifiers.external_id IS 'CONFIDENTIAL: the partner''s opaque id (adapter metadata, never an internal key); never logged.';

-- External catalogue reference (invariant 2; OD-W10-05 A; decision D-12) ------------------------

CREATE TABLE ecosystem.external_catalog_refs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL CONSTRAINT external_catalog_refs_partner_id_fkey
    REFERENCES ecosystem.partners (id),
  external_source text NOT NULL CONSTRAINT external_catalog_refs_external_source_check
    CHECK (char_length(external_source) <= 64 AND external_source ~ '^[a-z0-9][a-z0-9-]*$'),
  external_id text NOT NULL CONSTRAINT external_catalog_refs_external_id_check
    CHECK (char_length(external_id) BETWEEN 1 AND 256 AND external_id ~ '\S'
      AND external_id !~ '[\x01-\x1f\x7f-\x9f]'),
  source_version text NOT NULL CONSTRAINT external_catalog_refs_source_version_check
    CHECK (char_length(source_version) BETWEEN 1 AND 256 AND source_version ~ '\S'
      AND source_version !~ '[\x01-\x1f\x7f-\x9f]'),
  last_synced_at timestamptz NOT NULL CONSTRAINT external_catalog_refs_last_synced_at_check
    CHECK (isfinite(last_synced_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT external_catalog_refs_source_key UNIQUE (partner_id, external_source, external_id)
);

CREATE INDEX external_catalog_refs_synced_idx
  ON ecosystem.external_catalog_refs (partner_id, last_synced_at);

CREATE FUNCTION ecosystem.external_catalog_refs_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.external_source IS DISTINCT FROM OLD.external_source
    OR NEW.external_id IS DISTINCT FROM OLD.external_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.external_catalog_refs identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'external_catalog_refs_identity_fixed';
  END IF;
  IF NEW.last_synced_at <= OLD.last_synced_at THEN
    RAISE EXCEPTION 'ecosystem.external_catalog_refs only a later sync is recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'external_catalog_refs_sync_order';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER external_catalog_refs_guard_update
  BEFORE UPDATE ON ecosystem.external_catalog_refs
  FOR EACH ROW EXECUTE FUNCTION ecosystem.external_catalog_refs_guard();

COMMENT ON TABLE ecosystem.external_catalog_refs IS 'CONFIDENTIAL: a reference to an entry of a partner catalogue: source, id, version and sync time only, never its content (OD-W10-05 A).';
COMMENT ON COLUMN ecosystem.external_catalog_refs.external_id IS 'CONFIDENTIAL: the partner''s opaque catalogue id (adapter metadata, never an internal key); never logged.';

-- Sync checkpoint (decision D-13) ---------------------------------------------------------------

CREATE TABLE ecosystem.sync_checkpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  integration_id uuid NOT NULL CONSTRAINT sync_checkpoints_integration_id_fkey
    REFERENCES ecosystem.integrations (id),
  -- which feed: an opaque label, no list seeded (the jobs are FIX-ECO-004's)
  sync_key text NOT NULL CONSTRAINT sync_checkpoints_sync_key_check
    CHECK (char_length(sync_key) <= 64 AND sync_key ~ '^[a-z0-9][a-z0-9-]*$'),
  -- the partner's opaque position in the feed; null at the start
  cursor_position text CONSTRAINT sync_checkpoints_cursor_position_check
    CHECK (char_length(cursor_position) BETWEEN 1 AND 256 AND cursor_position ~ '\S'
      AND cursor_position !~ '[\x01-\x1f\x7f-\x9f]'),
  synced_at timestamptz NOT NULL CONSTRAINT sync_checkpoints_synced_at_check
    CHECK (isfinite(synced_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sync_checkpoints_feed_key UNIQUE (integration_id, sync_key)
);

CREATE FUNCTION ecosystem.sync_checkpoints_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.integration_id IS DISTINCT FROM OLD.integration_id
    OR NEW.sync_key IS DISTINCT FROM OLD.sync_key
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.sync_checkpoints identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sync_checkpoints_identity_fixed';
  END IF;
  IF NEW.synced_at <= OLD.synced_at THEN
    RAISE EXCEPTION 'ecosystem.sync_checkpoints only a later sync is recorded'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sync_checkpoints_sync_order';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sync_checkpoints_guard_update
  BEFORE UPDATE ON ecosystem.sync_checkpoints
  FOR EACH ROW EXECUTE FUNCTION ecosystem.sync_checkpoints_guard();

COMMENT ON TABLE ecosystem.sync_checkpoints IS 'INTERNAL: how far a sync of one integration feed has read (an opaque partner position and the sync time).';

-- Append-only and no-delete guards (decisions D-1, D-17) ----------------------------------------

CREATE TRIGGER partners_append_only
  BEFORE UPDATE OR DELETE ON ecosystem.partners
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_append_only_change();
CREATE TRIGGER partners_no_truncate
  BEFORE TRUNCATE ON ecosystem.partners
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_append_only_change();

CREATE TRIGGER partner_organizations_append_only
  BEFORE UPDATE OR DELETE ON ecosystem.partner_organizations
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_append_only_change();
CREATE TRIGGER partner_organizations_no_truncate
  BEFORE TRUNCATE ON ecosystem.partner_organizations
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_append_only_change();

CREATE TRIGGER webhook_endpoints_append_only
  BEFORE UPDATE OR DELETE ON ecosystem.webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_append_only_change();
CREATE TRIGGER webhook_endpoints_no_truncate
  BEFORE TRUNCATE ON ecosystem.webhook_endpoints
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_append_only_change();

CREATE TRIGGER integrations_no_delete
  BEFORE DELETE ON ecosystem.integrations
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_delete();
CREATE TRIGGER integrations_no_truncate
  BEFORE TRUNCATE ON ecosystem.integrations
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_delete();

CREATE TRIGGER integration_credential_refs_no_delete
  BEFORE DELETE ON ecosystem.integration_credential_refs
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_delete();
CREATE TRIGGER integration_credential_refs_no_truncate
  BEFORE TRUNCATE ON ecosystem.integration_credential_refs
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_delete();

CREATE TRIGGER partner_entitlements_no_delete
  BEFORE DELETE ON ecosystem.partner_entitlements
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_delete();
CREATE TRIGGER partner_entitlements_no_truncate
  BEFORE TRUNCATE ON ecosystem.partner_entitlements
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_delete();

CREATE TRIGGER webhook_deliveries_no_delete
  BEFORE DELETE ON ecosystem.webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_delete();
CREATE TRIGGER webhook_deliveries_no_truncate
  BEFORE TRUNCATE ON ecosystem.webhook_deliveries
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_delete();

CREATE TRIGGER external_identifiers_no_delete
  BEFORE DELETE ON ecosystem.external_identifiers
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_delete();
CREATE TRIGGER external_identifiers_no_truncate
  BEFORE TRUNCATE ON ecosystem.external_identifiers
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_delete();

CREATE TRIGGER external_catalog_refs_no_delete
  BEFORE DELETE ON ecosystem.external_catalog_refs
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_delete();
CREATE TRIGGER external_catalog_refs_no_truncate
  BEFORE TRUNCATE ON ecosystem.external_catalog_refs
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_delete();

CREATE TRIGGER sync_checkpoints_no_delete
  BEFORE DELETE ON ecosystem.sync_checkpoints
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_delete();
CREATE TRIGGER sync_checkpoints_no_truncate
  BEFORE TRUNCATE ON ecosystem.sync_checkpoints
  FOR EACH STATEMENT EXECUTE FUNCTION ecosystem.reject_delete();

-- Idempotency key (D-14): 30 days by FD-14 statement 8; its class is activated by FIX-ECO-002 ----

CREATE TABLE ecosystem.aggregate_operations (
  aggregate_type text NOT NULL CONSTRAINT aggregate_operations_aggregate_type_check
    CHECK (aggregate_type IN (
      'Partner', 'Integration', 'WebhookDelivery', 'PartnerEntitlement', 'ExternalIdentifier',
      'ExternalCatalogReference', 'SyncCheckpoint'
    )),
  aggregate_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  command text NOT NULL CONSTRAINT aggregate_operations_command_check
    CHECK (command ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (aggregate_type, aggregate_id, operation_id)
);

CREATE INDEX aggregate_operations_recorded_at_idx ON ecosystem.aggregate_operations (recorded_at);

COMMENT ON TABLE ecosystem.aggregate_operations IS 'INTERNAL: stored idempotency keys of the Ecosystem commands (aggregate, operation id, command name); kept 30 days after recorded_at once FIX-ECO-002 activates the class (FD-14 statement 8).';
