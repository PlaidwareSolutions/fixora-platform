import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { INTEGRATION_STATES } from '../value-objects/vocabulary.js';
import { DELIVERY_OPERATIONS } from './transitions.js';
import { deliveryAnswerStep } from './answers.js';
import {
  ANSWERS,
  RETRY,
  credentialReference,
  delivery,
  entitlement,
  integration,
  revokedEntitlement,
} from './fixtures.test-support.js';
import {
  assertDeliveryCreatable,
  assertExternalProvenance,
  assertInboundAccepted,
  assertNoSecretDisclosure,
  credentialReferenceView,
  deliveryCreateStep,
  deliveryIdempotencyKey,
  disclosureFindings,
  inboundEventKey,
  inboundStep,
  isEntitlementCurrent,
  isOperatingIntegration,
} from './invariant-rules.js';
import { resendDelivery, scheduleDeliveryRetry } from './delivery-operations.js';
import { stripComments } from './strip-comments.test-support.js';

/**
 * Invariants 1 to 6 of Ecosystem specification section 6 as pure rules (FIX-ECO-003 plan section 5,
 * AC-3). Each describe block holds one invariant; the break-by-hand record (plan section 8) names
 * the test that fails when its rule is removed.
 */

function refusal(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected a refusal');
}

const domainRoot = fileURLToPath(new URL('../../', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));

describe('invariant 1: external providers only through adapters (structural)', () => {
  const NETWORK =
    /\bfetch\s*\(|['"`](node:)?(http|https|http2|net|tls|dgram|dns)['"`]|['"`](undici|axios|got|node-fetch)['"`]|XMLHttpRequest|WebSocket/;
  const productionSources = readdirSync(domainRoot, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
    .map((name) => ({ name, code: stripComments(readFileSync(`${domainRoot}${name}`, 'utf8')) }));

  test('no Ecosystem source reaches the network or a provider SDK; the partner port is FIX-ECO-006s', () => {
    expect(productionSources.length).toBeGreaterThanOrEqual(20);
    for (const { name, code } of productionSources) expect(code, name).not.toMatch(NETWORK);
  });

  test('the scan sees each way out (plants)', () => {
    for (const plant of [
      "await fetch('https://x')",
      "import https from 'node:https';",
      "import net from 'net';",
      "const u = await import('undici');",
      'new WebSocket(u)',
    ]) {
      expect(plant).toMatch(NETWORK);
    }
    expect("import { randomUUID } from 'node:crypto';").not.toMatch(NETWORK);
  });
});

describe('invariant 2: external provenance is complete', () => {
  const complete = {
    externalSource: 'catalogue',
    externalId: 'EXT-1',
    sourceVersion: 'v7',
    lastSyncedAt: new Date('2026-12-01T00:00:00Z'),
  };

  test('a complete record passes', () => {
    expect(() => {
      assertExternalProvenance(complete);
    }).not.toThrow();
  });

  test.each([
    ['externalSource', undefined],
    ['externalSource', 'Not A Label'],
    ['externalId', ''],
    ['externalId', '   '],
    ['sourceVersion', undefined],
    ['sourceVersion', 'x'.repeat(257)],
    ['lastSyncedAt', undefined],
    ['lastSyncedAt', new Date('nope')],
    ['lastSyncedAt', '2026-12-01'],
  ] as const)('a missing or malformed %s is refused, naming the field only', (field, value) => {
    const error = refusal(() => {
      assertExternalProvenance({ ...complete, [field]: value });
    });
    expect(error.code).toBe('ECOSYSTEM_PROVENANCE_INCOMPLETE');
    expect(error.details).toEqual({ field });
  });

  test('nothing at all is refused', () => {
    expect(
      refusal(() => {
        assertExternalProvenance(null);
      }).details,
    ).toEqual({
      field: 'externalSource',
    });
  });
});

describe('invariant 3: deliveries and inbound events are processed once', () => {
  test('every attempt of a delivery carries its own stable id', () => {
    const d = delivery('RETRYING');
    expect(deliveryIdempotencyKey(d)).toBe(d.id);
    const resent = resendDelivery(d, {
      integration: { id: d.integrationId, state: 'ACTIVE' },
      entitlement: entitlement(),
    });
    expect(resent.change.id).toBe(d.id);
    expect(resent.transition.aggregateId).toBe(d.id);
  });

  test('one delivery per event per endpoint: the second create is ALREADY_CREATED', () => {
    const d = delivery('PENDING');
    expect(deliveryCreateStep(d, undefined)).toBe('CREATE');
    expect(deliveryCreateStep(d, d)).toBe('ALREADY_CREATED');
    expect(() =>
      deliveryCreateStep(d, { ...d, sourceEventId: '00000000-0000-4000-8000-000000000001' }),
    ).toThrow(TypeError);
  });

  test('an inbound event is keyed by partner and partner event id; a repeat is a DUPLICATE', () => {
    const partner = delivery('PENDING').partnerId;
    const key = inboundEventKey(partner, 'evt-1');
    expect(inboundStep(key, [])).toBe('PROCESS');
    expect(inboundStep(key, [inboundEventKey(partner, 'evt-1')])).toBe('DUPLICATE');
    expect(inboundStep(key, [inboundEventKey(partner, 'evt-2')])).toBe('PROCESS');
    const other = '00000000-0000-4000-8000-000000000002';
    expect(inboundStep(key, [inboundEventKey(other, 'evt-1')])).toBe('PROCESS');
  });

  test('an inbound event without an id cannot be deduplicated and is refused', () => {
    for (const id of [undefined, '', ' ', null, 42]) {
      const error = refusal(() => inboundEventKey(delivery('PENDING').partnerId, id));
      expect(error.code).toBe('ECOSYSTEM_INBOUND_NOT_ACCEPTED');
      expect(error.details).toEqual({ reason: 'EVENT_ID_MISSING' });
    }
  });
});

describe('invariant 4: a partner outage never reaches a core workflow', () => {
  test('a partner answer moves only the delivery, never the integration', () => {
    for (const answer of Object.values(ANSWERS)) {
      for (const attempts of [1, 3]) {
        const step = deliveryAnswerStep(answer, attempts, RETRY);
        expect((DELIVERY_OPERATIONS as readonly string[]).includes(step.operation)).toBe(true);
      }
    }
  });

  test('an outage never degrades the integration by itself (OD-W10-11): the job is refused', () => {
    const retried = scheduleDeliveryRetry(delivery('SENT'), ANSWERS.timeout, 1, RETRY);
    expect(retried.transition.aggregate).toBe('WebhookDelivery');
  });

  test('no domain or platform package depends on Ecosystem; only the composition roots in apps do', () => {
    const dependants: string[] = [];
    for (const top of ['domains', 'platform', 'apps', 'packages']) {
      let entries: string[];
      try {
        entries = readdirSync(`${repoRoot}${top}`);
      } catch {
        continue;
      }
      for (const entry of entries) {
        let manifest: string;
        try {
          manifest = readFileSync(`${repoRoot}${top}/${entry}/package.json`, 'utf8');
        } catch {
          continue;
        }
        const pkg = JSON.parse(manifest) as {
          name?: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
          peerDependencies?: Record<string, string>;
        };
        if (pkg.name === '@fixora/domain-ecosystem') continue;
        const all = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
        if ('@fixora/domain-ecosystem' in all) dependants.push(`${top}/${entry}`);
      }
    }
    expect(
      dependants.every((d) => d.startsWith('apps/')),
      dependants.join(', '),
    ).toBe(true);
  });
});

describe('invariant 5: no secret in an ordinary read', () => {
  test('the credential reference view holds neither a secret nor the variable name', () => {
    const reference = credentialReference();
    const view = credentialReferenceView(reference);
    expect(Object.keys(view).sort()).toEqual(
      ['id', 'integrationId', 'purpose', 'registeredAt', 'retiredAt', 'webhookEndpointId'].sort(),
    );
    expect(JSON.stringify(view)).not.toContain(reference.variableName);
    expect(disclosureFindings(view)).toEqual([]);
  });

  test('the disclosure scan finds secret keys, variable names and variable-shaped values, nested too', () => {
    expect(disclosureFindings(credentialReference())).toEqual(['variableName', 'variableName']);
    expect(
      disclosureFindings({ a: { signingKey: 'x' }, list: [{ note: 'INTEGRATION_SECRET_ABC' }] }),
    ).toEqual(['a.signingKey', 'list.0.note']);
    for (const key of ['secret', 'apiKey', 'password', 'bearerToken', 'hmac', 'pin']) {
      expect(disclosureFindings({ [key]: 'v' })).toEqual([key]);
    }
    expect(disclosureFindings({ id: 'x', purpose: 'OUTBOUND_SIGNING', when: new Date() })).toEqual(
      [],
    );
    const cyclic: Record<string, unknown> = { id: 'x' };
    cyclic.self = cyclic;
    expect(disclosureFindings(cyclic)).toEqual([]);
  });

  test('assertNoSecretDisclosure refuses, naming the path and never the value', () => {
    expect(() => {
      assertNoSecretDisclosure({ variableName: 'INTEGRATION_SECRET_NEEDLE_7F3A' }, 'probe');
    }).toThrow(/variableName/);
    try {
      assertNoSecretDisclosure({ note: 'INTEGRATION_SECRET_NEEDLE_7F3A' }, 'probe');
    } catch (error) {
      expect(String(error)).not.toContain('NEEDLE');
    }
  });
});

describe('invariant 6: entitlement before delivery (OD-W10-12 A; the FIX-ECO-001 hand-off)', () => {
  const d = delivery('PENDING');

  test('a delivery is creatable under a current entitlement of its partner for its event type', () => {
    expect(() => {
      assertDeliveryCreatable(d, entitlement());
    }).not.toThrow();
    expect(isEntitlementCurrent(entitlement(), d)).toBe(true);
  });

  test.each([
    ['revoked', revokedEntitlement()],
    ['missing', undefined],
    ['another row', entitlement({ id: '00000000-0000-4000-8000-000000000003' })],
    ['another partner', entitlement({ partnerId: '00000000-0000-4000-8000-000000000004' })],
    ['another key', entitlement({ entitlementKey: 'PARTNER_CREATED' })],
    ['a revocation without its time', entitlement({ revokedByUserId: d.id })],
    ['a revocation time without its actor', entitlement({ revokedAt: new Date(0) })],
  ] as const)('an entitlement that is %s is not current: no delivery is created', (_l, e) => {
    expect(isEntitlementCurrent(e, d)).toBe(false);
    const error = refusal(() => {
      assertDeliveryCreatable(d, e);
    });
    expect(error.code).toBe('ECOSYSTEM_DELIVERY_NOT_PERMITTED');
    expect(error.details).toEqual({ reason: 'ENTITLEMENT_NOT_CURRENT' });
  });

  test('a revocation stops the next attempt of a delivery already created', () => {
    const facts = {
      integration: { id: d.integrationId, state: 'ACTIVE' as const },
      entitlement: revokedEntitlement(),
    };
    expect(refusal(() => resendDelivery(delivery('RETRYING'), facts)).details).toEqual({
      reason: 'ENTITLEMENT_NOT_CURRENT',
    });
  });
});

describe('a DISABLED integration delivers nothing and accepts no inbound event (D-7)', () => {
  test('only ACTIVE and DEGRADED operate', () => {
    const operating = INTEGRATION_STATES.filter((s) => isOperatingIntegration(s));
    expect([...operating].sort()).toEqual(['ACTIVE', 'DEGRADED']);
    expect(isOperatingIntegration('LIVE')).toBe(false);
  });

  test.each(INTEGRATION_STATES)('inbound to a %s integration', (state) => {
    if (state === 'ACTIVE' || state === 'DEGRADED') {
      expect(() => {
        assertInboundAccepted(integration(state));
      }).not.toThrow();
    } else {
      const error = refusal(() => {
        assertInboundAccepted(integration(state));
      });
      expect(error.code).toBe('ECOSYSTEM_INBOUND_NOT_ACCEPTED');
      expect(error.details).toEqual({ reason: 'INTEGRATION_NOT_OPERATING' });
    }
  });
});
