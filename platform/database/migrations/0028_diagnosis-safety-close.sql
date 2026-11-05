-- 0028_diagnosis-safety-close.sql (FIX-DIAG-005)
-- owner: diagnosis-ai
--
-- What the named reviewer's safety close records on diagnosis.human_reviews (FIX-DIAG-005 plan
-- decisions D-5, D-8; specification amendment A-12). Expand only: two nullable columns and one
-- check. Every existing row keeps both columns null and every existing read and write is
-- unchanged. Only SQL valid on PostgreSQL 16 and 18.
--
-- safety_guidance_id / safety_guidance_version: a REFERENCE to the approved safety guidance the
-- reviewer closed the case with. It is an upper-case token and a version number, never guidance
-- text: the wording is counsel's and is not stored here. Both are null, or both are set; they are
-- set only on a COMPLETED review whose outcome is SAFETY_ESCALATION (the close is the only way a
-- review completes with that outcome). The domain checks the reference against the governed list
-- of approved guidance; the database checks the shape.
ALTER TABLE diagnosis.human_reviews
  ADD COLUMN safety_guidance_id text,
  ADD COLUMN safety_guidance_version integer;

ALTER TABLE diagnosis.human_reviews
  ADD CONSTRAINT human_reviews_safety_guidance_check CHECK (
    (safety_guidance_id IS NULL AND safety_guidance_version IS NULL)
    OR (
      safety_guidance_id IS NOT NULL
      AND safety_guidance_version IS NOT NULL
      AND safety_guidance_id ~ '^[A-Z][A-Z0-9_]{0,63}$'
      AND safety_guidance_version >= 0
      AND status = 'COMPLETED'
      AND outcome = 'SAFETY_ESCALATION'
    )
  );

COMMENT ON COLUMN diagnosis.human_reviews.safety_guidance_id IS
  'Reference (not text) of the approved safety guidance a reviewer closed a safety case with; set with safety_guidance_version, only on a COMPLETED SAFETY_ESCALATION review (FIX-DIAG-005 D-8).';
COMMENT ON COLUMN diagnosis.human_reviews.safety_guidance_version IS
  'Version of the guidance reference; 0 is the placeholder, not for release.';
