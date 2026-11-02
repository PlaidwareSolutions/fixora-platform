-- 0013_identity-application.sql (FIX-ID-002)
-- owner: customer-identity
--
-- The two data changes the Customer & Identity application layer needs (FIX-ID-002 decision D12).
-- Expand only: one column with its CHECK and index, and reference rows; nothing is removed or
-- rewritten. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. AcceptTerms records which document was accepted, not only its version (Customer & Identity
--    Domain Specification section 7; OD-ID-001-01 keeps the documents and their versions
--    identifiers only). document_type is a token in the 0006 key grammar with no closed list. The
--    default fills any existing row (no environment holds one: the append-only table has no writer
--    before FIX-ID-002) and is dropped in this same file, so every later acceptance must name its
--    document and none silently becomes a terms-of-service acceptance.
ALTER TABLE identity.terms_acceptances
  ADD COLUMN document_type text NOT NULL DEFAULT 'terms_of_service'
    CONSTRAINT terms_acceptances_document_type_check
    CHECK (length(document_type) <= 64 AND document_type ~ '^[a-z][a-z0-9]*(_[a-z0-9]+)*$');

ALTER TABLE identity.terms_acceptances ALTER COLUMN document_type DROP DEFAULT;

-- The latest acceptance of one document by one user is the row with the highest seq.
CREATE INDEX terms_acceptances_user_id_document_type_seq_idx
  ON identity.terms_acceptances (user_id, document_type, seq);

-- 2. The permissions FIX-ID-002 declares (ADR-0012 R11, R16 to R18; the plan's section 1.2.2 table,
--    copied into the requirement's Authorization section): one row per key with its resource type
--    (none, or exactly one), and the R18 recovery mark on account.close and consent.withdraw only
--    (user.close, the privileged closure, is unmarked). No role is linked to any of them: FIX-ID-005
--    seeds the RolePermission matrix. ON CONFLICT DO NOTHING keeps a replay harmless, as in 0007.
INSERT INTO identity.permissions (key, resource_type, recovery_allowed)
VALUES
  ('account.register', NULL, false),
  ('account.read', NULL, false),
  ('account.close', NULL, true),
  ('permission.list', NULL, false),
  ('property-access.list', NULL, false),
  ('consent.read', NULL, false),
  ('consent.grant', NULL, false),
  ('consent.withdraw', NULL, true),
  ('terms.accept', NULL, false),
  ('communication-preference.read', NULL, false),
  ('communication-preference.update', NULL, false),
  ('household.create', NULL, false),
  ('household.read', 'household', false),
  ('household-member.list', 'household', false),
  ('household.invite', 'household', false),
  ('household-invitation.accept', NULL, false),
  ('property-access.grant', 'property', false),
  ('property-access.revoke', 'household', false),
  ('user.suspend', 'user', false),
  ('user.reinstate', 'user', false),
  ('user.close', 'user', false),
  ('role.assign', NULL, false),
  ('role.revoke', NULL, false)
ON CONFLICT (key) DO NOTHING;
