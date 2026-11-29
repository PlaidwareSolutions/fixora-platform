/**
 * AC-01: the repository's real `contracts/events` tree loads and every registered example
 * validates, including the ADR-0012 actor rules (FIX-ID-001). Runs under `pnpm test` and `pnpm test:contract`, and therefore in CI.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { systemActorId } from './actors.js';
import { EventContractsError } from './errors.js';
import { fileContractSources, loadEventContracts } from './load.js';
import { assembleEventContracts } from './assemble.js';
import { EVENT_TYPE_PATTERN, expectedEventType } from './registry.js';
import { FIXTURE_ENVELOPE_SCHEMA, FIXTURE_REGISTRY_SCHEMA } from './testing.js';
import { validateEvent } from './validate.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const contractsRoot = join(repositoryRoot, 'contracts', 'events');
const contracts = loadEventContracts({ repositoryRoot });

describe('the repository event contracts', () => {
  test('load: every catalogued identity follows the naming rule, at least one is registered', () => {
    // Identity parity with the YAML catalog is scripts/event-registry-mirror.test.mjs's job.
    expect(contracts.registry.events.length).toBeGreaterThan(0);
    expect(new Set(contracts.registry.events.map((entry) => entry.owner)).size).toBeGreaterThan(0);
    for (const entry of contracts.registry.events) {
      expect(entry.eventType).toBe(expectedEventType(entry.owner, entry.constant));
      expect(EVENT_TYPE_PATTERN.test(entry.eventType)).toBe(true);
    }
    expect(contracts.registeredCount).toBeGreaterThanOrEqual(1);
    expect(
      contracts.byType.get('fixora.customer_identity.consent_granted')?.versions.get(1)?.entry
        .status,
    ).toBe('registered');
  });

  test('every registered example validates with the full validator (loading already proved it; re-check explicitly)', () => {
    let examples = 0;
    for (const type of contracts.byType.values()) {
      for (const contract of type.versions.values()) {
        for (const example of contract.examples) {
          expect(validateEvent(contracts, example).ok).toBe(true);
          examples += 1;
        }
      }
    }
    expect(examples).toBeGreaterThanOrEqual(2);
  });

  test('the real consent_granted v1 schema rejects what it must (negatives against the real file)', () => {
    const [example] = contracts.byType
      .get('fixora.customer_identity.consent_granted')
      ?.versions.get(1)?.examples as [Record<string, unknown>];
    const payload = example.payload as Record<string, unknown>;
    const cases: [string, Record<string, unknown>, string][] = [
      ['a revoked status', { ...payload, status: 'revoked' }, '/payload/status'],
      ['an extra property', { ...payload, raw_document: 'x' }, '/payload'],
      [
        'an upper-case consent type',
        { ...payload, consent_type: 'Marketing' },
        '/payload/consent_type',
      ],
      [
        'a null policy version',
        { ...payload, policy_or_terms_version: null },
        '/payload/policy_or_terms_version',
      ],
      [
        'an offset-less effective_at',
        { ...payload, effective_at: '2026-10-31T09:15:00' },
        '/payload/effective_at',
      ],
      [
        'a non-uuid household',
        { ...payload, household_id: 'household-1' },
        '/payload/household_id',
      ],
    ];
    for (const [name, mutated, pointer] of cases) {
      const result = validateEvent(contracts, { ...example, payload: mutated });
      expect(result.ok, name).toBe(false);
      if (result.ok) continue;
      expect(
        result.issues.map((issue) => issue.code),
        name,
      ).toEqual(['EVENT_PAYLOAD_INVALID']);
      expect(result.issues[0]?.path, name).toBe(pointer);
    }
    const withoutHousehold = Object.fromEntries(
      Object.entries(payload).filter(([key]) => key !== 'household_id'),
    );
    const missing = validateEvent(contracts, { ...example, payload: withoutHousehold });
    expect(missing.ok).toBe(false);
  });

  test('FIX-ID-001 AC-07: the real envelope refuses an actor_type outside ADR-0012 R2 and a registry id as a user', () => {
    const [example] = contracts.byType
      .get('fixora.customer_identity.consent_granted')
      ?.versions.get(1)?.examples as [Record<string, unknown>];
    expect(example.actor_type).toBe('user');
    for (const actorType of ['homeowner', 'operations', 'technician']) {
      const result = validateEvent(contracts, { ...example, actor_type: actorType });
      expect(result.ok, actorType).toBe(false);
      if (result.ok) continue;
      expect(result.issues, actorType).toEqual([
        { code: 'EVENT_ENVELOPE_INVALID', path: '/actor_type', keyword: 'enum' },
      ]);
    }
    const registered = validateEvent(contracts, {
      ...example,
      actor_id: systemActorId('anonymous'),
    });
    expect(registered.ok).toBe(false);
    if (!registered.ok) {
      expect(registered.issues).toEqual([{ code: 'EVENT_ACTOR_INVALID', path: '/actor_id' }]);
    }
  });

  test('AC-03: a mutated copy of the tree fails to load, naming the example and the issue', () => {
    const sources = fileContractSources(repositoryRoot);
    const mutated = {
      ...sources,
      read: (path: string) => {
        const value: unknown = sources.read(path);
        if (path.endsWith('.examples.json') && Array.isArray(value)) {
          const [first, ...rest] = value as Record<string, unknown>[];
          // a producer other than the owner (FIX-COM-004 registered commerce's own events)
          const owner = (first?.metadata as { producer?: unknown } | undefined)?.producer;
          const producer = owner === 'commerce' ? 'growth' : 'commerce';
          return [{ ...first, metadata: { ...(first?.metadata as object), producer } }, ...rest];
        }
        return value;
      },
    };
    let error: unknown;
    try {
      assembleEventContracts(mutated);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(EventContractsError);
    if (!(error instanceof EventContractsError)) return;
    // one finding per registered contract, since every examples file was mutated (FIX-RISK-004
    // registered the second and third)
    const registered = (sources.registry as { events: { status: string }[] }).events.filter(
      (entry) => entry.status === 'registered',
    );
    expect(registered.length).toBeGreaterThanOrEqual(1);
    expect(error.findings.map((finding) => finding.code)).toEqual(
      registered.map(() => 'EVT_EXAMPLE_INVALID'),
    );
    for (const finding of error.findings) {
      expect(finding.message).toContain('EVENT_METADATA_MISMATCH at /metadata/producer');
    }
  });

  test('the fixture schemas on ./testing stay in step with the real files', () => {
    const read = (file: string): unknown =>
      JSON.parse(readFileSync(join(contractsRoot, file), 'utf8'));
    const strip = (schema: unknown): unknown =>
      Object.fromEntries(
        Object.entries(schema as Record<string, unknown>).filter(
          ([key]) => !['$id', 'title', 'description'].includes(key),
        ),
      );
    expect(strip(FIXTURE_ENVELOPE_SCHEMA)).toEqual(strip(read('envelope.v1.schema.json')));
    expect(strip(FIXTURE_REGISTRY_SCHEMA)).toEqual(strip(read('registry.schema.json')));
  });
});
