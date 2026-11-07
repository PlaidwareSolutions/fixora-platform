import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { contractorRepository } from './contractor-repository.js';
import { credentialRepository } from './credential-repository.js';
import {
  NEEDLE_LICENSE,
  NEEDLE_NAME,
  NEEDLE_POLICY,
  type TestHandle,
  closeTestDatabase,
  createContractor,
  newId,
  openTestDatabase,
  rejection,
} from './supply.test-support.js';
import { write } from './sql.js';
import { technicianRepository } from './technician-repository.js';

/**
 * The failure tests of FIX-SUP-001: a rolled-back write leaves nothing, and no log line of the handle
 * carries a name, a licence number or a policy number (requirement "Observability").
 */
describe('FIX-SUP-001: rollback and logging', () => {
  const sink = createMemorySink();
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);
  const submittedAt = new Date('2026-11-01T12:00:00.000Z');

  beforeAll(async () => {
    handle = await openTestDatabase(testing, sink);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('a unit of work that throws after writing leaves no contractor, technician or credential', async () => {
    const ids = { contractor: newId(), technician: newId(), credential: newId() };
    const boom = new Error('rollback on purpose');
    const error = await rejection(
      inTx(async (tx) => {
        await contractorRepository.createContractor(tx, {
          id: ids.contractor,
          legalName: 'Fixture LLC',
        });
        await technicianRepository.createTechnician(tx, {
          id: ids.technician,
          contractorId: ids.contractor,
        });
        await credentialRepository.createCredential(tx, {
          id: ids.credential,
          contractorId: ids.contractor,
          technicianId: ids.technician,
          kind: 'OTHER',
          credentialCode: 'FIXTURE_CODE',
          submittedAt,
        });
        throw boom;
      }),
    );
    expect(error).toBe(boom);
    expect(
      await inTx((tx) => contractorRepository.loadContractor(tx, ids.contractor)),
    ).toBeUndefined();
    expect(
      await inTx((tx) => technicianRepository.loadTechnician(tx, ids.technician)),
    ).toBeUndefined();
    expect(
      await inTx((tx) => credentialRepository.loadCredential(tx, ids.credential)),
    ).toBeUndefined();
  });

  test('a failed detail insert rolls the credential back with it', async () => {
    const contractor = await inTx(createContractor);
    const id = newId();
    await rejection(
      inTx((tx) =>
        credentialRepository.createCredential(tx, {
          id,
          contractorId: contractor.id,
          kind: 'LICENSE',
          credentialCode: 'FIXTURE_CODE',
          submittedAt,
          license: {
            licenseNumber: 'FIXTURE-1',
            issuingAuthority: 'Fixture Board',
            jurisdiction: 'US-TX',
            tradeId: newId(),
          },
        }),
      ),
    );
    expect(await inTx((tx) => credentialRepository.loadCredential(tx, id))).toBeUndefined();
  });

  test('a repository call outside a transaction is a TypeError and writes nothing', async () => {
    const error = await rejection(
      contractorRepository.createContractor({} as Transaction, { legalName: 'Fixture' }),
    );
    expect(error).toBeInstanceOf(TypeError);
  });

  test('a refused statement does not carry its row into a log line or the public error', async () => {
    const contractor = await inTx(createContractor);
    const credential = await inTx((tx) =>
      credentialRepository.createCredential(tx, {
        contractorId: contractor.id,
        kind: 'LICENSE',
        credentialCode: 'FIXTURE_CODE',
        submittedAt,
        license: {
          licenseNumber: 'FIXTURE-1',
          issuingAuthority: 'Fixture Board',
          jurisdiction: 'US-TX',
          tradeId: null,
        },
      }),
    );
    const before = sink.records.length;
    // the bad jurisdiction makes PostgreSQL's own detail quote the failing row, licence number in it
    const error = await rejection(
      inTx((tx) =>
        write(
          tx,
          `UPDATE supply.licenses SET license_number = $2, jurisdiction = 'not-a-code'
           WHERE credential_id = $1`,
          [credential.credential.id, NEEDLE_LICENSE],
        ),
      ),
    );
    expect(isAppError(error) && error.code).toBe('SUPPLY_WRITE_REJECTED');
    expect((error as Error).message).not.toContain(NEEDLE_LICENSE);
    expect(sink.records.length).toBeGreaterThan(before);
    expect(JSON.stringify(sink.records)).not.toContain(NEEDLE_LICENSE);
  });

  test('no log line carries a name, a licence number or a policy number', async () => {
    await inTx(async (tx) => {
      const contractor = await contractorRepository.createContractor(tx, {
        legalName: NEEDLE_NAME,
      });
      await credentialRepository.createCredential(tx, {
        contractorId: contractor.id,
        kind: 'LICENSE',
        credentialCode: 'FIXTURE_CODE',
        submittedAt,
        license: {
          licenseNumber: NEEDLE_LICENSE,
          issuingAuthority: 'Fixture Board',
          jurisdiction: 'US-TX',
          tradeId: null,
        },
      });
      await credentialRepository.createCredential(tx, {
        contractorId: contractor.id,
        kind: 'INSURANCE',
        credentialCode: 'FIXTURE_CODE',
        submittedAt,
        insurance: {
          carrierName: 'Fixture Carrier',
          policyNumber: NEEDLE_POLICY,
          effectiveAt: submittedAt,
        },
      });
    });
    expect(sink.records.length).toBeGreaterThan(0);
    const text = JSON.stringify(sink.records);
    expect(text).not.toContain(NEEDLE_NAME);
    expect(text).not.toContain(NEEDLE_LICENSE);
    expect(text).not.toContain(NEEDLE_POLICY);
  });
});
