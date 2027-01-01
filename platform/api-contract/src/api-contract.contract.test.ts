import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { loadApiContract } from './load.js';

/**
 * AC-01: the repository's real `contracts/api/openapi.yaml` is valid, its generated artefacts are
 * current, and it breaks nothing in the last accepted contract on `origin/main` (absent until this
 * pipeline's own introduction merges). Runs under `pnpm test` and `pnpm test:contract`, and
 * therefore in CI.
 */
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * The reference the last accepted contract is read from: `origin/main` by default, another
 * reference through `FIXORA_CONTRACT_BASELINE` (a checkout whose main is `upstream/main`), or `none`
 * to skip the comparison (a source archive without git). CI never sets it.
 */
function baselineOption(): { baseline?: string | false } {
  const configured = process.env.FIXORA_CONTRACT_BASELINE;
  if (configured === undefined || configured === '') return {};
  return { baseline: configured === 'none' ? false : configured };
}

describe('the repository API contract', () => {
  test('loads, is current and breaks nothing against the last accepted contract', () => {
    const contract = loadApiContract({ repositoryRoot, ...baselineOption() });
    expect(contract.info.title).toBe('Fixora API');
    expect(['compared', 'absent', 'skipped']).toContain(contract.baseline);
    if (process.env.FIXORA_CONTRACT_BASELINE === undefined) {
      expect(contract.baseline).not.toBe('skipped');
    }
    expect(contract.operations.map((operation) => operation.operationId)).toContain('getApiRoot');
    expect(contract.operations.find((operation) => operation.operationId === 'getApiRoot')).toEqual(
      {
        operationId: 'getApiRoot',
        method: 'GET',
        path: '/api/v1',
        security: [],
        idempotent: false,
        versioned: false,
        stream: false,
        errorCodes: [],
      },
    );
  });
});

/**
 * ADR-0018 M-7 (Verification, "Contract"; FIX-SVC-006 D-14, review m3): every money object in the
 * API document and in every event payload schema equals one of the three canonical objects
 * (`Money`, `SignedMoney`, `PositiveMoney`, each pinned exactly here); a nullable copy differs only
 * by its `null` type and its description. A field that carries `amount_minor` in any other shape (a
 * string, a float, other bounds, a missing currency, an extra key) fails here.
 */
describe('ADR-0018 M-7: one money shape in every contract', () => {
  const read = (path: string): unknown =>
    JSON.parse(readFileSync(resolve(repositoryRoot, path), 'utf8')) as unknown;
  const normalise = (node: Record<string, unknown>): unknown => {
    const rest = Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'description'));
    const type = rest.type;
    return {
      ...rest,
      type: Array.isArray(type) ? type.filter((t) => t !== 'null').join() : type,
    };
  };
  const shape = (minimum: number) => ({
    type: 'object',
    required: ['amount_minor', 'currency'],
    additionalProperties: false,
    properties: {
      amount_minor: { type: 'integer', minimum, maximum: 9007199254740991 },
      currency: { type: 'string', pattern: '^[A-Z]{3}$' },
    },
  });
  const PINNED = {
    Money: shape(0),
    SignedMoney: shape(-9007199254740991),
    PositiveMoney: shape(1),
  };
  const canonical = Object.values(PINNED).map((c) => JSON.stringify(normalise(c)));
  const moneyObjects = (root: unknown): { readonly at: string; readonly node: unknown }[] => {
    const found: { at: string; node: unknown }[] = [];
    const walk = (value: unknown, at: string) => {
      if (Array.isArray(value)) {
        value.forEach((v, i) => {
          walk(v, `${at}/${String(i)}`);
        });
      } else if (typeof value === 'object' && value !== null) {
        const record = value as Record<string, unknown>;
        const properties = record.properties as Record<string, unknown> | undefined;
        if (properties !== undefined && 'amount_minor' in properties) {
          found.push({ at, node: normalise(record) });
        }
        for (const [k, v] of Object.entries(record)) walk(v, `${at}/${k}`);
      }
    };
    walk(root, '');
    return found;
  };

  test('the API document defines Money, SignedMoney and PositiveMoney exactly, and every money object equals one of them', () => {
    const document = read('contracts/generated/api/openapi.json') as {
      components: { schemas: Record<string, Record<string, unknown>> };
    };
    for (const [name, pinned] of Object.entries(PINNED)) {
      const defined = document.components.schemas[name];
      expect(defined, name).toBeDefined();
      expect(normalise(defined ?? {}), name).toEqual(normalise(pinned));
    }
    const objects = moneyObjects(document);
    // the three components, the inline signed price change of the approval status and the inline
    // nullable amount of a provider's answer (FIX-OPSW-008); FIX-COM-005 box 4: the inline nullable
    // hold and limit of a kept hold, and the amount of a decision that the company sees, and what a provider's read shows as charged;
    // G-COM-005-16: what the homeowner has back of a charge, as the company sees it;
    // G-COM-005-34: the disputed amount that a refund leaves aside, as staff see it;
    // G-COM-004-9: the inline nullable amount of the provider's record that an unmatched report was about;
    // FIX-COM-005 box 4: the same of the newest report that came after it
    expect(objects.length).toBe(13);
    for (const { at, node } of objects) expect(canonical, at).toContain(JSON.stringify(node));
  });

  test('every event payload schema that carries an amount carries it in a canonical shape', () => {
    const events = resolve(repositoryRoot, 'contracts/events');
    let seen = 0;
    for (const owner of readdirSync(events, { withFileTypes: true })) {
      if (!owner.isDirectory()) continue;
      for (const file of readdirSync(resolve(events, owner.name))) {
        if (!file.endsWith('.schema.json')) continue;
        for (const { at, node } of moneyObjects(read(`contracts/events/${owner.name}/${file}`))) {
          seen += 1;
          expect(canonical, `${owner.name}/${file}${at}`).toContain(JSON.stringify(node));
        }
      }
    }
    // FIX-SVC-006: the approved totals of SCOPE_CONFIRMED and SCOPE_CHANGE_APPROVED version 2;
    // FIX-COM-004 Part 1: the amounts of PAYMENT_AUTHORIZED, PAYMENT_CAPTURED, REFUND_REQUESTED and
    // REFUND_COMPLETED (positive) and the difference of RECONCILIATION_EXCEPTION_CREATED (signed);
    // FIX-COM-002 Part 3: the amounts of PAYOUT_ELIGIBLE, PAYOUT_HELD, PAYOUT_RELEASED and PAYOUT_FAILED;
    // Part 5: the amount of PAYOUT_PAID
    // FIX-COM-002 Part 12: the amounts of DISPUTE_OPENED and DISPUTE_RESOLVED
    // G-COM-004-9: the difference of RECONCILIATION_EXCEPTION_CREATED version 2 (signed)
    // G-COM-004-1 step 3: the hold that PAYMENT_AUTHORIZATION_VOIDED says was freed
    expect(seen).toBe(16);
  });
});
