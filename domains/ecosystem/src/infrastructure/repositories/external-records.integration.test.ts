import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { catalogReferenceRepository as catalog } from './catalog-reference-repository.js';
import {
  at,
  createIntegration,
  createPartner,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './ecosystem.test-support.js';
import { externalIdentifierRepository as identifiers } from './external-identifier-repository.js';
import { operationRepository as operations } from './operation-repository.js';
import { partnerRepository } from './partner-repository.js';
import { syncCheckpointRepository as checkpoints } from './sync-checkpoint-repository.js';

/**
 * AC-2 of FIX-ECO-001: the records written by syncs and the operation key, against a real
 * PostgreSQL (decisions D-11 to D-14; invariant 2; OD-W10-04 A, OD-W10-05 A; outline G-12).
 */
describe('FIX-ECO-001: external identifiers, catalogue references, checkpoints and operation keys', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  test('an external identifier keeps source, id, version and sync time, and maps once per source (invariant 2)', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    const mapped = await inTx((tx) =>
      identifiers.mapExternalIdentifier(tx, {
        partnerId: partner.id,
        externalSource: 'accounts',
        externalId: 'ACC-1001',
        sourceVersion: 'v7',
        lastSyncedAt: at,
        subjectType: 'PARTNER',
        partnerOrganizationId: null,
      }),
    );
    expect(mapped).toMatchObject({
      externalSource: 'accounts',
      externalId: 'ACC-1001',
      sourceVersion: 'v7',
      lastSyncedAt: at,
    });
    expect(
      await inTx((tx) =>
        identifiers.resolveExternalIdentifier(tx, partner.id, 'accounts', 'ACC-1001'),
      ),
    ).toEqual(mapped);
    const twice = await refusal(
      inTx((tx) =>
        identifiers.mapExternalIdentifier(tx, {
          partnerId: partner.id,
          externalSource: 'accounts',
          externalId: 'ACC-1001',
          sourceVersion: 'v8',
          lastSyncedAt: later(1),
          subjectType: 'PARTNER',
          partnerOrganizationId: null,
        }),
      ),
    );
    expect(twice).toEqual({
      code: 'ECOSYSTEM_WRITE_CONFLICT',
      constraint: 'external_identifiers_source_key',
    });
    // the same external id under another source is another mapping
    await inTx((tx) =>
      identifiers.mapExternalIdentifier(tx, {
        partnerId: partner.id,
        externalSource: 'billing',
        externalId: 'ACC-1001',
        sourceVersion: 'v1',
        lastSyncedAt: at,
        subjectType: 'PARTNER',
        partnerOrganizationId: null,
      }),
    );
    for (const column of ['source_version', 'external_id']) {
      const refused = await refusal(
        inTx((tx) =>
          tx.query(
            `INSERT INTO ecosystem.external_identifiers
               (partner_id, external_source, external_id, source_version, last_synced_at, subject_type)
             VALUES ($1, 'accounts', $2, $3, now(), 'PARTNER')`,
            [
              partner.id,
              column === 'external_id' ? ' ' : newId(),
              column === 'source_version' ? '' : 'v1',
            ],
          ),
        ),
      );
      expect(refused.constraint, column).toBe(`external_identifiers_${column}_check`);
    }
  });

  test('a re-sync moves the version only with a strictly later sync time; the mapping is fixed', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    const mapped = await inTx((tx) =>
      identifiers.mapExternalIdentifier(tx, {
        partnerId: partner.id,
        externalSource: 'accounts',
        externalId: 'ACC-2',
        sourceVersion: 'v1',
        lastSyncedAt: at,
        subjectType: 'PARTNER',
        partnerOrganizationId: null,
      }),
    );
    const newer = await inTx((tx) =>
      identifiers.recordIdentifierSync(tx, {
        id: mapped.id,
        sourceVersion: 'v2',
        lastSyncedAt: later(5),
      }),
    );
    expect(newer).toMatchObject({
      applied: true,
      value: { sourceVersion: 'v2', lastSyncedAt: later(5) },
    });
    const equal = await inTx((tx) =>
      identifiers.recordIdentifierSync(tx, {
        id: mapped.id,
        sourceVersion: 'v3',
        lastSyncedAt: later(5),
      }),
    );
    expect(equal).toMatchObject({ applied: false, value: { sourceVersion: 'v2' } });
    expect(
      await inTx((tx) =>
        identifiers.recordIdentifierSync(tx, {
          id: newId(),
          sourceVersion: 'v1',
          lastSyncedAt: at,
        }),
      ),
    ).toBeUndefined();
    for (const [sql, constraint] of [
      [
        "UPDATE ecosystem.external_identifiers SET source_version = 'old', last_synced_at = last_synced_at - interval '1 hour' WHERE id = $1",
        'external_identifiers_sync_order',
      ],
      [
        "UPDATE ecosystem.external_identifiers SET external_id = 'OTHER', last_synced_at = last_synced_at + interval '1 hour' WHERE id = $1",
        'external_identifiers_identity_fixed',
      ],
      [
        'DELETE FROM ecosystem.external_identifiers WHERE id = $1',
        'external_identifiers_no_delete',
      ],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [mapped.id])))).constraint, sql).toBe(
        constraint,
      );
    }
  });

  test('only the partner or one of its own organizations can be mapped; no other subject exists (OD-W10-04 A; G-12)', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    const other = await inTx((tx) => createPartner(tx));
    const organization = await inTx((tx) =>
      partnerRepository.addOrganization(tx, partner.id, { displayName: 'North Division' }),
    );
    const foreignOrganization = await inTx((tx) =>
      partnerRepository.addOrganization(tx, other.id, { displayName: 'Elsewhere' }),
    );
    const mapped = await inTx((tx) =>
      identifiers.mapExternalIdentifier(tx, {
        partnerId: partner.id,
        externalSource: 'divisions',
        externalId: 'DIV-N',
        sourceVersion: 'v1',
        lastSyncedAt: at,
        subjectType: 'PARTNER_ORGANIZATION',
        partnerOrganizationId: organization.id,
      }),
    );
    expect(mapped.partnerOrganizationId).toBe(organization.id);
    const insert = (subjectType: string, organizationId: string | null) =>
      refusal(
        inTx((tx) =>
          tx.query(
            `INSERT INTO ecosystem.external_identifiers
               (partner_id, external_source, external_id, source_version, last_synced_at,
                subject_type, partner_organization_id)
             VALUES ($1, 'divisions', $2, 'v1', now(), $3, $4)`,
            [partner.id, newId(), subjectType, organizationId],
          ),
        ),
      );
    expect((await insert('PROPERTY', null)).constraint).toBe(
      'external_identifiers_subject_type_check',
    );
    expect((await insert('USER', null)).constraint).toBe('external_identifiers_subject_type_check');
    expect((await insert('PARTNER_ORGANIZATION', null)).constraint).toBe(
      'external_identifiers_subject_check',
    );
    expect((await insert('PARTNER', organization.id)).constraint).toBe(
      'external_identifiers_subject_check',
    );
    expect((await insert('PARTNER_ORGANIZATION', foreignOrganization.id)).constraint).toBe(
      'external_identifiers_organization_fkey',
    );
  });

  test('a catalogue reference keeps references only and moves only on a strictly later sync (OD-W10-05 A)', async () => {
    const partner = await inTx((tx) => createPartner(tx));
    const input = {
      partnerId: partner.id,
      externalSource: 'catalog',
      externalId: 'MODEL-77',
      sourceVersion: 'r1',
      lastSyncedAt: at,
    };
    const first = await inTx((tx) => catalog.recordCatalogReference(tx, input));
    expect(first).toMatchObject({ applied: true, value: { sourceVersion: 'r1' } });
    const older = await inTx((tx) =>
      catalog.recordCatalogReference(tx, {
        ...input,
        sourceVersion: 'r0',
        lastSyncedAt: later(-1),
      }),
    );
    expect(older).toEqual({ applied: false, value: first.value });
    const newer = await inTx((tx) =>
      catalog.recordCatalogReference(tx, { ...input, sourceVersion: 'r2', lastSyncedAt: later(1) }),
    );
    expect(newer).toMatchObject({
      applied: true,
      value: { id: first.value.id, sourceVersion: 'r2' },
    });
    expect(await inTx((tx) => catalog.loadCatalogReference(tx, first.value.id))).toEqual(
      newer.value,
    );
    expect(
      await inTx((tx) => catalog.findCatalogReference(tx, partner.id, 'catalog', 'MODEL-77')),
    ).toEqual(newer.value);
    for (const [sql, constraint] of [
      [
        'UPDATE ecosystem.external_catalog_refs SET last_synced_at = last_synced_at WHERE id = $1',
        'external_catalog_refs_sync_order',
      ],
      [
        "UPDATE ecosystem.external_catalog_refs SET external_source = 'other', last_synced_at = last_synced_at + interval '1 hour' WHERE id = $1",
        'external_catalog_refs_identity_fixed',
      ],
      [
        'DELETE FROM ecosystem.external_catalog_refs WHERE id = $1',
        'external_catalog_refs_no_delete',
      ],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [first.value.id])))).constraint, sql).toBe(
        constraint,
      );
    }
  });

  test('one checkpoint per integration feed, moved only by a strictly later sync', async () => {
    const { integration } = await inTx((tx) => createIntegration(tx));
    const start = await inTx((tx) =>
      checkpoints.recordCheckpoint(tx, {
        integrationId: integration.id,
        syncKey: 'catalog',
        cursorPosition: null,
        syncedAt: at,
      }),
    );
    expect(start).toMatchObject({ applied: true, value: { cursorPosition: null } });
    const moved = await inTx((tx) =>
      checkpoints.recordCheckpoint(tx, {
        integrationId: integration.id,
        syncKey: 'catalog',
        cursorPosition: 'page-2',
        syncedAt: later(1),
      }),
    );
    expect(moved).toMatchObject({
      applied: true,
      value: { id: start.value.id, cursorPosition: 'page-2' },
    });
    const replay = await inTx((tx) =>
      checkpoints.recordCheckpoint(tx, {
        integrationId: integration.id,
        syncKey: 'catalog',
        cursorPosition: 'page-1',
        syncedAt: at,
      }),
    );
    expect(replay).toEqual({ applied: false, value: moved.value });
    expect(await inTx((tx) => checkpoints.loadCheckpoint(tx, integration.id, 'catalog'))).toEqual(
      moved.value,
    );
    expect(
      await inTx((tx) => checkpoints.loadCheckpoint(tx, integration.id, 'other')),
    ).toBeUndefined();
    for (const [sql, constraint] of [
      [
        'UPDATE ecosystem.sync_checkpoints SET synced_at = synced_at WHERE id = $1',
        'sync_checkpoints_sync_order',
      ],
      [
        "UPDATE ecosystem.sync_checkpoints SET sync_key = 'x', synced_at = synced_at + interval '1 hour' WHERE id = $1",
        'sync_checkpoints_identity_fixed',
      ],
      [
        "UPDATE ecosystem.sync_checkpoints SET cursor_position = '', synced_at = synced_at + interval '1 hour' WHERE id = $1",
        'sync_checkpoints_cursor_position_check',
      ],
      ['DELETE FROM ecosystem.sync_checkpoints WHERE id = $1', 'sync_checkpoints_no_delete'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [start.value.id])))).constraint, sql).toBe(
        constraint,
      );
    }
  });

  test('an operation key is recorded once per aggregate and operation; another aggregate type is refused', async () => {
    const aggregate = { type: 'Integration' as const, id: newId() };
    const operationId = newId();
    expect(
      await inTx((tx) =>
        operations.recordOperation(tx, aggregate, operationId, 'ConfigureIntegration'),
      ),
    ).toEqual({ recorded: true });
    expect(
      await inTx((tx) =>
        operations.recordOperation(tx, aggregate, operationId, 'ConfigureIntegration'),
      ),
    ).toEqual({ recorded: false });
    expect(await inTx((tx) => operations.commandOf(tx, aggregate, operationId))).toBe(
      'ConfigureIntegration',
    );
    const refused = await refusal(
      inTx((tx) =>
        tx.query(
          `INSERT INTO ecosystem.aggregate_operations (aggregate_type, aggregate_id, operation_id, command)
           VALUES ('Household', gen_random_uuid(), gen_random_uuid(), 'X')`,
        ),
      ),
    );
    expect(refused.constraint).toBe('aggregate_operations_aggregate_type_check');
  });
});
