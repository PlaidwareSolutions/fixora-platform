-- 0186_identity-voice-input-consent.sql (FIX-ID-010)
-- owner: customer-identity
--
-- The sixth consent type of FD-14 statement 1 (amendment of 2026-12-29, which transcribes statement 7
-- of the founder direction of 2026-12-28): voice input, a person's own speech turned into text for a
-- form. The key only, never wording. Expand only: one reference row. The key cannot be granted while
-- no composition names a current wording (plan docs/implementation/FIX-ID-010-plan.md, D-4). The file
-- number is provisional: it is renumbered at merge (a file rename and this header only).
INSERT INTO identity.consent_types (key)
VALUES ('voice_input')
ON CONFLICT (key) DO NOTHING;
