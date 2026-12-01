-- 0122_ecosystem-attention-resolution.sql (FIX-ECO-005)
-- owner: ecosystem
--
-- The resolution of an attention item (OD-W10-14 A; FIX-ECO-005 plan section 4, decisions D-3 to
-- D-7). Code and tests name it by its slug, `_ecosystem-attention-resolution.sql`. Expand only:
-- nothing existing is rewritten and no row is backfilled (every item stays open). No column holds a
-- secret, an address, a partner's wording or a person other than the acting staff user's id.
-- Only SQL valid on PostgreSQL 16 and 18.
--
-- 1. ecosystem.attention_items gains the resolution: when, by which staff user, and an opaque
--    upper-case resolution code (no closed list is chosen here, plan D-5). All three or none.
-- 2. The append-only row trigger becomes a guard that admits exactly one UPDATE: from unresolved to
--    resolved, every other column unchanged. A second resolution, any other change, DELETE and
--    TRUNCATE stay refused.
-- 3. attention_items_open_key becomes partial (WHERE resolved_at IS NULL): at most one OPEN item per
--    kind, subject and reason, so a resolved item can be raised again (plan D-4). The raise uses an
--    unnamed ON CONFLICT DO NOTHING, which matches the full key and this partial one alike.

ALTER TABLE ecosystem.attention_items
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN resolved_by uuid,
  ADD COLUMN resolution_code text CONSTRAINT attention_items_resolution_code_check
    CHECK (resolution_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  ADD CONSTRAINT attention_items_resolution_check
    CHECK ((resolved_at IS NULL) = (resolved_by IS NULL)
      AND (resolved_at IS NULL) = (resolution_code IS NULL)
      AND (resolved_at IS NULL OR (isfinite(resolved_at) AND resolved_at >= created_at)));

-- Only the resolution moves, once; everything the item says about the failure is fixed.
CREATE FUNCTION ecosystem.attention_items_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.resolved_at IS NOT NULL
    OR NEW.resolved_at IS NULL
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
    OR NEW.integration_id IS DISTINCT FROM OLD.integration_id
    OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
    OR NEW.reason_code IS DISTINCT FROM OLD.reason_code
    OR NEW.raised_at IS DISTINCT FROM OLD.raised_at
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ecosystem.attention_items admits only one resolution of an open item'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attention_items_resolved_once';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER attention_items_append_only ON ecosystem.attention_items;

CREATE TRIGGER attention_items_guard_update
  BEFORE UPDATE ON ecosystem.attention_items
  FOR EACH ROW EXECUTE FUNCTION ecosystem.attention_items_guard();
CREATE TRIGGER attention_items_no_delete
  BEFORE DELETE ON ecosystem.attention_items
  FOR EACH ROW EXECUTE FUNCTION ecosystem.reject_append_only_change();

DROP INDEX ecosystem.attention_items_open_key;
CREATE UNIQUE INDEX attention_items_open_key
  ON ecosystem.attention_items (kind, subject_id, reason_code)
  WHERE resolved_at IS NULL;
CREATE INDEX attention_items_open_list_idx
  ON ecosystem.attention_items (created_at, id)
  WHERE resolved_at IS NULL;

COMMENT ON TABLE ecosystem.attention_items IS 'INTERNAL: an integration item needing a person (OD-W10-14 A): a delivery that ended FAILED_FINAL or a job finding; closed codes and ids only; resolved once by staff (FIX-ECO-005), never deleted.';
COMMENT ON COLUMN ecosystem.attention_items.resolved_by IS 'INTERNAL: the staff user who resolved the item (an identity user id, by reference).';
