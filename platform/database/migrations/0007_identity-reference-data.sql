-- 0007_identity-reference-data.sql (FIX-ID-001)
-- owner: customer-identity
--
-- The reference rows of the identity schema, identical in every environment and defined by ADR and
-- founder decision (FIX-ID-001 decisions D4 and D8), so they are ledgered here rather than seeded
-- per environment. The ledger applies this file once; ON CONFLICT DO NOTHING keeps a replay
-- harmless. Exactly: the two Wave 1 roles of ADR-0012 R12 with no permission link; the household
-- roles owner and member of R20 (OD-0012-1, decided by the founder on 2026-11-02), never Role rows
-- (R13); the five consent types of FD-14 statement 1 and its 2026-11-02 amendment (OD-0011-3), keys
-- only, never wording. No permission or role-permission row: the requirements that declare
-- permissions add them as Customer & Identity migrations (R11), and FIX-ID-005 the matrix.

INSERT INTO identity.roles (key, kind, scope_type)
VALUES ('homeowner', 'customer', 'platform'), ('platform_admin', 'staff', 'platform')
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.household_roles (key)
VALUES ('owner'), ('member')
ON CONFLICT (key) DO NOTHING;

INSERT INTO identity.consent_types (key)
VALUES ('media_capture'), ('audio_narration'), ('ai_training_evaluation'), ('marketing'), ('waitlist')
ON CONFLICT (key) DO NOTHING;
