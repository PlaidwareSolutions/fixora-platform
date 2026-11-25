-- 0065_service-scope-price.sql (FIX-SVC-006)
-- owner: service-execution
--
-- Expand only, in the service schema; nothing is altered, dropped, rewritten or deleted. Only SQL
-- valid on PostgreSQL 16 and 18. The file number is provisional: the lead allots it at merge (a
-- file rename and this header line only; no other statement names the number).
--
-- The price the technician enters on a scope version (founder round 18, OD-W6-04 option A: the
-- technician enters the price in the confirmed job scope and the homeowner approves that exact
-- price; it lifts OD-W5-04 for technician-confirmed prices only, never for the AI estimate,
-- OD-W2-06). Amounts follow ADR-0018: a bigint count of minor units bounded by M-6, one currency
-- per row with the format CHECK and the separately named <table>_currency_supported CHECK (M-4,
-- M-5), a child held to its parent's currency by a composite key.
--
-- 1. service.scope_version_prices: at most one price per scope version, its total and currency.
-- 2. service.scope_version_price_lines: the lines of that price, at most one per kind; the two
--    kinds are the priced words of business plan section 8.10 ("materials/labor/price"). No line
--    text, no fee, tax, discount, minimum or service-fee line (FD-12, OD-W6-05, OD-W6-10).
--
-- Immutability (specification invariants 2 to 4; FIX-SVC-006 D-5). Both tables are append only
-- (the 0053 guard). A price or a line may be written only while its scope version is neither
-- confirmed nor proposed by a scope change, which in the commands is the same transaction that
-- appends the version, so a price can never be attached to or grown on a version after the
-- technician confirmed it or put it to the homeowner: a changed price is a new scope change. At
-- commit, every price's lines must sum exactly to its total and there must be at least one line
-- (a deferred constraint trigger, so the header and its lines are written in one transaction in
-- any order). Rows written before this migration, and by the previous code during the deploy,
-- simply have no price: the tables add nothing to service.scope_versions. No row is ever deleted
-- (OD-W5-11: records are kept under a deferred retention class until a period is named).

CREATE TABLE service.scope_version_prices (
  scope_version_id uuid PRIMARY KEY,
  work_order_id uuid NOT NULL,
  -- the exact sum of the lines (ADR-0018 M-11: summing entered amounts never rounds)
  total_minor bigint NOT NULL CONSTRAINT scope_version_prices_total_minor_check
    CHECK (total_minor BETWEEN 1 AND 9007199254740991),
  -- the one currency of the price and every line (ADR-0018 M-5)
  currency text NOT NULL CONSTRAINT scope_version_prices_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scope_version_prices_currency_supported CHECK (currency IN ('USD')),
  -- the target of the lines' composite key (one currency per price)
  CONSTRAINT scope_version_prices_scope_version_currency_key UNIQUE (scope_version_id, currency),
  CONSTRAINT scope_version_prices_scope_version_fkey FOREIGN KEY (scope_version_id, work_order_id)
    REFERENCES service.scope_versions (id, work_order_id)
);

CREATE INDEX scope_version_prices_work_order_idx ON service.scope_version_prices (work_order_id);

COMMENT ON TABLE service.scope_version_prices IS 'CONFIDENTIAL: the technician-confirmed price of one immutable scope version (OD-W6-04 option A; ADR-0018 amounts; append only; never the AI estimate).';
COMMENT ON COLUMN service.scope_version_prices.total_minor IS 'CONFIDENTIAL: the price in minor units of currency, the exact sum of the lines; never logged.';

CREATE TABLE service.scope_version_price_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_version_id uuid NOT NULL,
  line_kind text NOT NULL CONSTRAINT scope_version_price_lines_line_kind_check
    CHECK (line_kind IN ('LABOR', 'MATERIALS')),
  amount_minor bigint NOT NULL CONSTRAINT scope_version_price_lines_amount_minor_check
    CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
  currency text NOT NULL CONSTRAINT scope_version_price_lines_currency_check
    CHECK (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scope_version_price_lines_currency_supported CHECK (currency IN ('USD')),
  -- one line per kind of one price
  CONSTRAINT scope_version_price_lines_kind_key UNIQUE (scope_version_id, line_kind),
  -- a line has its price's currency (ADR-0018 M-5)
  CONSTRAINT scope_version_price_lines_price_fkey FOREIGN KEY (scope_version_id, currency)
    REFERENCES service.scope_version_prices (scope_version_id, currency)
);

COMMENT ON TABLE service.scope_version_price_lines IS 'CONFIDENTIAL: the lines of a scope version''s price, one per kind (append only).';
COMMENT ON COLUMN service.scope_version_price_lines.amount_minor IS 'CONFIDENTIAL: a line amount in minor units of currency; never logged.';

-- A price or a line only while its version is open: not yet confirmed, not yet proposed ----------
CREATE FUNCTION service.scope_version_prices_version_open() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM service.scope_confirmations WHERE scope_version_id = NEW.scope_version_id)
    OR EXISTS (SELECT 1 FROM service.scope_changes
               WHERE proposed_scope_version_id = NEW.scope_version_id) THEN
    RAISE EXCEPTION '%.%: the scope version is already confirmed or proposed; its price is fixed',
      TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scope_version_prices_version_open';
  END IF;
  RETURN NEW;
END;
$$;

-- At commit: the lines sum exactly to the total, and there is at least one ------------------------
CREATE FUNCTION service.scope_version_prices_sum_check() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  expected bigint;
  actual numeric;
  lines integer;
BEGIN
  SELECT total_minor INTO expected FROM service.scope_version_prices
    WHERE scope_version_id = NEW.scope_version_id;
  SELECT coalesce(sum(amount_minor), 0), count(*) INTO actual, lines
    FROM service.scope_version_price_lines WHERE scope_version_id = NEW.scope_version_id;
  IF expected IS NULL OR lines = 0 OR actual <> expected THEN
    RAISE EXCEPTION 'service.scope_version_prices: the lines of a price must sum exactly to its total'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'scope_version_prices_sum_check';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER scope_version_prices_version_open
  BEFORE INSERT ON service.scope_version_prices
  FOR EACH ROW EXECUTE FUNCTION service.scope_version_prices_version_open();
CREATE TRIGGER scope_version_price_lines_version_open
  BEFORE INSERT ON service.scope_version_price_lines
  FOR EACH ROW EXECUTE FUNCTION service.scope_version_prices_version_open();

CREATE CONSTRAINT TRIGGER scope_version_prices_sum_check
  AFTER INSERT ON service.scope_version_prices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION service.scope_version_prices_sum_check();
CREATE CONSTRAINT TRIGGER scope_version_price_lines_sum_check
  AFTER INSERT ON service.scope_version_price_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION service.scope_version_prices_sum_check();

-- Append only: no UPDATE, DELETE or TRUNCATE (the 0053 guard) -----------------------------------
CREATE TRIGGER scope_version_prices_append_only
  BEFORE UPDATE OR DELETE ON service.scope_version_prices
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER scope_version_prices_no_truncate
  BEFORE TRUNCATE ON service.scope_version_prices
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER scope_version_price_lines_append_only
  BEFORE UPDATE OR DELETE ON service.scope_version_price_lines
  FOR EACH ROW EXECUTE FUNCTION service.reject_append_only_change();
CREATE TRIGGER scope_version_price_lines_no_truncate
  BEFORE TRUNCATE ON service.scope_version_price_lines
  FOR EACH STATEMENT EXECUTE FUNCTION service.reject_append_only_change();
