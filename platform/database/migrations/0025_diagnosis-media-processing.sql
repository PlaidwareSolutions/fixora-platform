-- 0025_diagnosis-media-processing.sql (FIX-DIAG-006)
-- owner: diagnosis-ai
--
-- What the media processing jobs of Part B record on diagnosis.media_assets (FIX-DIAG-006 plan
-- decisions D-5, D-6, D-13). Expand only: two nullable columns, one foreign key, two checks, one
-- index and a replaced guard; every existing row keeps both columns null and every existing
-- repository read and write is unchanged. Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. source_asset_id: the asset an extracted frame or audio object was made from. Null for an
--    object a person uploaded. The foreign key names the case too, so a derivative can never point
--    at an asset of another case; an asset is never its own source. Fixed once the row exists
--    (the guard below), because Part D finds derivatives by it.
-- 2. processing_failure_code: the closed reason of a REJECTED or FAILED asset, a stable upper-case
--    token (the same shape as failure_code of MEDIA_PROCESSING_COMPLETED). Never free text.
ALTER TABLE diagnosis.media_assets
  ADD COLUMN source_asset_id uuid,
  ADD COLUMN processing_failure_code text;

ALTER TABLE diagnosis.media_assets
  ADD CONSTRAINT media_assets_source_asset_fkey FOREIGN KEY (source_asset_id, owner_entity_id)
    REFERENCES diagnosis.media_assets (id, owner_entity_id),
  ADD CONSTRAINT media_assets_source_not_self_check
    CHECK (source_asset_id IS NULL OR source_asset_id <> id),
  ADD CONSTRAINT media_assets_processing_failure_code_check
    CHECK (processing_failure_code IS NULL OR (
      processing_failure_code ~ '^[A-Z][A-Z0-9_]{0,63}$'
      AND processing_status IN ('REJECTED', 'FAILED')
    ));

CREATE INDEX media_assets_source_asset_id_idx ON diagnosis.media_assets (source_asset_id)
  WHERE source_asset_id IS NOT NULL;

COMMENT ON COLUMN diagnosis.media_assets.source_asset_id IS
  'The asset this frame or extracted audio object was derived from; null for an uploaded object. Fixed once set.';
COMMENT ON COLUMN diagnosis.media_assets.processing_failure_code IS
  'Closed upper-case reason of a REJECTED or FAILED asset (FIX-DIAG-006 D-5); never free text.';

-- The identity of the object is fixed once the row exists; only the upload, verification,
-- retention, deletion and processing columns move (0021), and now the lineage joins the fixed ones.
CREATE OR REPLACE FUNCTION diagnosis.media_assets_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.owner_domain IS DISTINCT FROM OLD.owner_domain
    OR NEW.owner_entity_type IS DISTINCT FROM OLD.owner_entity_type
    OR NEW.owner_entity_id IS DISTINCT FROM OLD.owner_entity_id
    OR NEW.bucket IS DISTINCT FROM OLD.bucket
    OR NEW.object_key IS DISTINCT FROM OLD.object_key
    OR NEW.content_type IS DISTINCT FROM OLD.content_type
    OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
    OR NEW.source_asset_id IS DISTINCT FROM OLD.source_asset_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'diagnosis.media_assets identity columns are fixed'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'media_assets_identity_fixed';
  END IF;
  RETURN NEW;
END;
$$;
