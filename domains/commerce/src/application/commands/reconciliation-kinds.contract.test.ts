import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { RECONCILIATION_KINDS } from './advance.js';

/**
 * FIX-COM-004 re-review N-2: the closed list of reconciliation kinds in code is exactly the `kind`
 * enum of the registered `RECONCILIATION_EXCEPTION_CREATED` v1 payload, so a kind added in code
 * without the contract (or removed from the contract) fails here, not at the outbox in production.
 */
const schemaPath = fileURLToPath(
  new URL(
    '../../../../../contracts/events/commerce/reconciliation_exception_created.v1.schema.json',
    import.meta.url,
  ),
);
const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
  readonly properties: { readonly kind: { readonly enum: readonly string[] } };
};

describe('re-review N-2: RECONCILIATION_KINDS and the event contract', () => {
  test('the code list equals the kind enum of reconciliation_exception_created.v1', () => {
    expect([...schema.properties.kind.enum].sort()).toEqual([...RECONCILIATION_KINDS].sort());
  });
});
