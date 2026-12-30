import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { runWithContext } from '@fixora/platform-observability';
import type { SignReadInput } from '@fixora/platform-storage';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  TechnicianActivationReviewItem,
  TechnicianView,
} from '../../contracts/application.js';
import {
  type TestHandle,
  appRejection,
  closeTestDatabase,
  newId,
  openTestDatabase,
} from '../../infrastructure/repositories/supply.test-support.js';
import {
  FUTURE,
  NOW,
  type Rig,
  type TestStore,
  buildRig,
  newOperation,
} from '../commands/application.test-support.js';

/**
 * FIX-SUP-007 on PostgreSQL: the reviewer's reads (plan decisions D-2 to D-5). The evidence read signs
 * short-lived links only for a credential under review, only for confirmed active documents, and
 * writes its audit row before any link exists; the review queue is a read model that decides
 * nothing. The staff key and the session rules are the route's (the API matrix).
 */

const user = (userId: string) => ({ type: 'user', userId }) as const;

describe('FIX-SUP-007: the reviewer reads', () => {
  let handle: TestHandle | undefined;
  let rig: Rig | undefined;
  let store: TestStore;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const r = (): Rig => {
    if (rig === undefined) throw new Error('rig not initialised');
    return rig;
  };

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
    store = createMemoryObjectStore({ now: () => NOW, ttlSeconds: 900 });
    rig = buildRig(db(), store);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });
  beforeEach(() => {
    r().control.scope = [];
    r().control.gate = 'allow';
  });

  const staff = newId();
  const admin = newId();
  const reviewer = newId();

  /** The reviewer's evidence-read audit rows on one credential, oldest first (the platform's test reader). */
  const readAudits = async (credentialId: string) =>
    (await readAuditEvents(db(), { actorId: reviewer }))
      .filter(
        (row) => row.action === 'credential-evidence.read' && row.resource_id === credentialId,
      )
      .map((row) => ({ actor_id: row.actor_id, after_summary: row.after_summary }));

  async function contractor(): Promise<string> {
    const made = await r().run((tx) =>
      r().app.commands.createContractor(tx, {
        actor: user(staff),
        operationId: newOperation(),
        body: { legal_name: 'Fixture Review LLC' },
      }),
    );
    return made.data.id;
  }

  /** A technician of a new company, submitted for onboarding (`IDENTITY_PENDING`). */
  async function submittedTechnician(): Promise<{
    contractorId: string;
    technician: TechnicianView;
  }> {
    const contractorId = await contractor();
    const person = newId();
    const c = r().app.commands;
    const invited = await r().run((tx) =>
      c.inviteTechnician(tx, {
        actor: user(admin),
        operationId: newOperation(),
        contractorId,
        body: undefined,
      }),
    );
    const started = await r().run((tx) =>
      c.createTechnicianProfile(tx, {
        actor: user(person),
        operationId: newOperation(),
        technicianId: invited.data.id,
        body: { expected_version: invited.data.version },
      }),
    );
    const submitted = await r().run((tx) =>
      c.submitTechnicianProfile(tx, {
        actor: user(person),
        operationId: newOperation(),
        technicianId: started.data.id,
        body: { expected_version: started.data.version },
      }),
    );
    return { contractorId, technician: submitted.data };
  }

  async function credentialOf(holder: { technicianId: string } | { contractorId: string }) {
    const submitted = await r().run((tx) =>
      r().app.commands.submitCredential(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder,
        body: { credential_code: 'FIXTURE_OTHER', kind: 'OTHER', expires_at: FUTURE },
      }),
    );
    return submitted.data;
  }

  /** Requests an upload slot; `confirm` stores the object and confirms it (a document a reviewer may open). */
  async function evidence(credentialId: string, confirm: boolean): Promise<string> {
    const before = store.issued().length;
    const slot = await r().run((tx) =>
      r().app.commands.requestCredentialEvidenceUpload(tx, {
        actor: user(admin),
        operationId: newOperation(),
        credentialId,
        body: { content_type: 'application/pdf', size_bytes: 1000 },
      }),
    );
    const key = store.issued()[before]?.key;
    if (key === undefined) throw new Error('no upload link was issued');
    if (confirm) {
      store.put(key, { contentType: 'application/pdf', sizeBytes: 1000 });
      await r().run((tx) =>
        r().app.commands.confirmCredentialEvidenceUpload(tx, {
          actor: user(admin),
          operationId: newOperation(),
          credentialId,
          evidenceId: slot.data.evidence_id,
          body: undefined,
        }),
      );
    }
    return slot.data.evidence_id;
  }

  /** A read inside a unit-of-work context, as the API's request pipeline gives every handler. */
  const readEvidence = (credentialId: string, app = r().app) =>
    runWithContext({ correlation_id: newId(), request_id: newId() }, () =>
      app.queries.getCredentialEvidence({ credentialId, actor: user(reviewer) }),
    );

  test('a reviewer is given one short-lived link per confirmed document, never a key, and the read is audited first', async () => {
    const { technician } = await submittedTechnician();
    const credential = await credentialOf({ technicianId: technician.id });
    const confirmed = await evidence(credential.id, true);
    await evidence(credential.id, false); // an open slot is no document
    const gets = () => store.issued().filter((link) => link.method === 'GET').length;
    const before = gets();

    const answer = await readEvidence(credential.id);
    expect(answer.credential).toEqual(credential);
    expect(answer.evidence).toHaveLength(1);
    const [item] = answer.evidence;
    expect(Object.keys(item ?? {}).sort()).toEqual([
      'content_type',
      'evidence_id',
      'expires_at',
      'read_url',
      'size_bytes',
      'uploaded_at',
    ]);
    expect(item?.evidence_id).toBe(confirmed);
    expect(item?.content_type).toBe('application/pdf');
    expect(item?.size_bytes).toBe(1000);
    // the link lives 300 seconds, not the store's longer 900
    expect(new Date(item?.expires_at ?? 0).getTime() - NOW.getTime()).toBe(300_000);
    expect(gets()).toBe(before + 1);
    // an OTHER credential carries no typed detail: every field is null (OD-SUP-007-01)
    expect(answer.typed_detail).toEqual({
      license_number: null,
      issuing_authority: null,
      jurisdiction: null,
      carrier_name: null,
      policy_number: null,
    });
    // the restricted view only: no number, no decider, no key or bucket outside the link itself
    const text = JSON.stringify({
      credential: answer.credential,
      evidence: answer.evidence.map((item) =>
        Object.fromEntries(Object.entries(item).filter(([field]) => field !== 'read_url')),
      ),
    });
    expect(text).not.toMatch(
      /object_key|bucket|license_number|policy_number|carrier|issuing|jurisdiction|decided_by|memory-bucket|technicians\//,
    );

    // one audit row per read: the credential, its status, a count and no typed field; no key, no link
    const audits = await readAudits(credential.id);
    expect(audits).toEqual([
      {
        actor_id: reviewer,
        after_summary: { status: 'SUBMITTED', evidence_count: 1, typed_detail_fields: [] },
      },
    ]);
    await readEvidence(credential.id);
    expect(await readAudits(credential.id)).toHaveLength(2);
    // no link was written to a log line
    for (const record of r().sink.records) {
      expect(JSON.stringify(record)).not.toContain('?read');
    }
  });

  /** Every audit row on one credential by the reviewer or the company, whole (summaries and reason). */
  const wholeAuditRows = async (credentialId: string) => {
    const rows = [
      ...(await readAuditEvents(db(), { actorId: reviewer })),
      ...(await readAuditEvents(db(), { actorId: admin })),
    ].filter((row) => row.resource_id === credentialId);
    expect(rows.map((row) => row.action)).toContain('credential-evidence.read');
    return rows;
  };

  test('OD-SUP-007-01: the reviewer read shows the typed licence detail beside the document; no audit row, log line or queue item carries it', async () => {
    const { technician } = await submittedTechnician();
    const submitted = await r().run((tx) =>
      r().app.commands.submitCredential(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { technicianId: technician.id },
        body: {
          credential_code: 'FIXTURE_LICENSE',
          kind: 'LICENSE',
          expires_at: FUTURE,
          license: {
            license_number: 'needle-rr-number-41',
            issuing_authority: 'needle-rr-authority-41',
            jurisdiction: 'US-RRQ',
          },
        },
      }),
    );
    await evidence(submitted.data.id, true);
    const answer = await readEvidence(submitted.data.id);
    expect(answer.typed_detail).toEqual({
      license_number: 'needle-rr-number-41',
      issuing_authority: 'needle-rr-authority-41',
      jurisdiction: 'US-RRQ',
      carrier_name: null,
      policy_number: null,
    });
    // the credential view beside it stays the restricted DTO
    expect(answer.credential).toEqual(submitted.data);

    // the audit row names the fields shown, never a value
    expect(await readAudits(submitted.data.id)).toEqual([
      {
        actor_id: reviewer,
        after_summary: {
          status: 'SUBMITTED',
          evidence_count: 1,
          typed_detail_fields: ['issuing_authority', 'jurisdiction', 'license_number'],
        },
      },
    ]);
    const needles = /needle-rr-number-41|needle-rr-authority-41|US-RRQ/;
    expect(JSON.stringify(await wholeAuditRows(submitted.data.id))).not.toMatch(needles);
    expect(JSON.stringify(r().sink.records)).not.toMatch(needles);

    // the review queue, the other staff read of this credential, withholds every field
    const queued = (await wholeQueue()).find((item) => item.technician_id === technician.id);
    expect(queued?.credentials.map((c) => c.id)).toEqual([submitted.data.id]);
    expect(JSON.stringify(queued)).not.toMatch(needles);
    expect(JSON.stringify(queued)).not.toMatch(
      /license_number|issuing_authority|jurisdiction|carrier_name|policy_number|typed_detail/,
    );
  });

  test('OD-SUP-007-01: the reviewer read shows the typed policy detail of an insurance credential; no audit row or log line carries it', async () => {
    const { contractorId } = await submittedTechnician();
    const recorded = await r().run((tx) =>
      r().app.commands.recordInsurance(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { contractorId },
        body: {
          credential_code: 'FIXTURE_INSURANCE',
          carrier_name: 'needle-rr-carrier-42',
          policy_number: 'needle-rr-policy-42',
          effective_at: '2026-01-01T00:00:00Z',
          expires_at: FUTURE,
        },
      }),
    );
    await evidence(recorded.data.id, true);
    const answer = await readEvidence(recorded.data.id);
    expect(answer.typed_detail).toEqual({
      license_number: null,
      issuing_authority: null,
      jurisdiction: null,
      carrier_name: 'needle-rr-carrier-42',
      policy_number: 'needle-rr-policy-42',
    });
    expect(answer.credential).toEqual(recorded.data);
    expect(await readAudits(recorded.data.id)).toEqual([
      {
        actor_id: reviewer,
        after_summary: {
          status: 'SUBMITTED',
          evidence_count: 1,
          typed_detail_fields: ['carrier_name', 'policy_number'],
        },
      },
    ]);
    const needles = /needle-rr-carrier-42|needle-rr-policy-42/;
    expect(JSON.stringify(await wholeAuditRows(recorded.data.id))).not.toMatch(needles);
    expect(JSON.stringify(r().sink.records)).not.toMatch(needles);
  });

  test('OD-SUP-007-01: with no confirmed document, nothing typed is shown (lead ruling, fail closed)', async () => {
    const { technician } = await submittedTechnician();
    const submitted = await r().run((tx) =>
      r().app.commands.submitCredential(tx, {
        actor: user(admin),
        operationId: newOperation(),
        holder: { technicianId: technician.id },
        body: {
          credential_code: 'FIXTURE_LICENSE',
          kind: 'LICENSE',
          expires_at: FUTURE,
          license: {
            license_number: 'needle-nd-number-43',
            issuing_authority: 'needle-nd-authority-43',
            jurisdiction: 'US-NDZ',
          },
        },
      }),
    );
    await evidence(submitted.data.id, false); // an open slot only: no confirmed document
    const answer = await readEvidence(submitted.data.id);
    expect(answer.evidence).toEqual([]);
    expect(answer.typed_detail).toEqual({
      license_number: null,
      issuing_authority: null,
      jurisdiction: null,
      carrier_name: null,
      policy_number: null,
    });
    expect(await readAudits(submitted.data.id)).toEqual([
      {
        actor_id: reviewer,
        after_summary: { status: 'SUBMITTED', evidence_count: 0, typed_detail_fields: [] },
      },
    ]);
    const needles = /needle-nd-number-43|needle-nd-authority-43|US-NDZ/;
    expect(JSON.stringify(answer)).not.toMatch(needles);
    expect(JSON.stringify(await wholeAuditRows(submitted.data.id))).not.toMatch(needles);
    expect(JSON.stringify(r().sink.records)).not.toMatch(needles);
  });

  test('a store shorter than 300 seconds shortens the link', async () => {
    const { technician } = await submittedTechnician();
    const credential = await credentialOf({ technicianId: technician.id });
    await evidence(credential.id, true);
    const short = createMemoryObjectStore({ now: () => NOW, ttlSeconds: 60 });
    const shorter: TestStore = { ...store, signRead: (input) => short.signRead(input) };
    const shortRig = buildRig(db(), shorter);
    const answer = await readEvidence(credential.id, shortRig.app);
    expect(new Date(answer.evidence[0]?.expires_at ?? 0).getTime() - NOW.getTime()).toBe(60_000);
  });

  test('every link is signed as a download (attachment), never to be rendered from the storage origin', async () => {
    const { technician } = await submittedTechnician();
    const credential = await credentialOf({ technicianId: technician.id });
    await evidence(credential.id, true);
    await evidence(credential.id, true);
    const asked: SignReadInput[] = [];
    const recording: TestStore = {
      ...store,
      signRead: (input) => {
        asked.push(input);
        return store.signRead(input);
      },
    };
    const answer = await readEvidence(credential.id, buildRig(db(), recording).app);
    expect(answer.evidence).toHaveLength(2);
    expect(asked.map((input) => input.disposition)).toEqual(['attachment', 'attachment']);
  });

  test('the read is refused, with no link and no audit row, for an unknown credential, without a store, and once the credential is decided', async () => {
    const { technician } = await submittedTechnician();
    const credential = await credentialOf({ technicianId: technician.id });
    await evidence(credential.id, true);
    const gets = () => store.issued().filter((link) => link.method === 'GET').length;
    const before = gets();

    expect((await appRejection(readEvidence(newId()))).code).toBe('SUPPLY_CREDENTIAL_NOT_FOUND');
    expect((await appRejection(readEvidence('not-a-uuid'))).code).toBe(
      'SUPPLY_CREDENTIAL_NOT_FOUND',
    );
    const noStore = buildRig(db(), store, { objectStore: undefined });
    expect((await appRejection(readEvidence(credential.id, noStore.app))).code).toBe(
      'SUPPLY_STORAGE_UNAVAILABLE',
    );

    // VERIFYING is still under review
    const started = await r().run((tx) =>
      r().app.commands.startCredentialVerification(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId: credential.id,
        body: { expected_version: credential.version },
      }),
    );
    expect((await readEvidence(credential.id)).credential.status).toBe('VERIFYING');
    const audited = (await readAudits(credential.id)).length;
    const linked = gets();
    await r().run((tx) =>
      r().app.commands.rejectCredential(tx, {
        actor: user(staff),
        operationId: newOperation(),
        credentialId: credential.id,
        body: { expected_version: started.data.version, reason_code: 'DOCUMENT_UNREADABLE' },
      }),
    );
    expect((await appRejection(readEvidence(credential.id))).code).toBe(
      'SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW',
    );
    expect(await readAudits(credential.id)).toHaveLength(audited);
    expect(gets()).toBe(linked);
    expect(linked).toBe(before + 1);
  });

  test('when the audit row cannot be written, no link is issued', async () => {
    const { technician } = await submittedTechnician();
    const credential = await credentialOf({ technicianId: technician.id });
    await evidence(credential.id, true);
    const failing = buildRig(db(), store, {
      audit: () => Promise.reject(new Error('audit unavailable')),
    });
    const gets = () => store.issued().filter((link) => link.method === 'GET').length;
    const before = gets();
    await expect(readEvidence(credential.id, failing.app)).rejects.toThrow('audit unavailable');
    expect(gets()).toBe(before);
  });

  /** Every page of the queue, for the statuses asked; the suite shares the database with others. */
  async function wholeQueue(
    status?: Parameters<Rig['app']['queries']['listTechnicianActivationReview']>[0]['status'],
  ): Promise<TechnicianActivationReviewItem[]> {
    const items: TechnicianActivationReviewItem[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 100; guard += 1) {
      const page = await r().app.queries.listTechnicianActivationReview({
        limit: 50,
        ...(after === undefined ? {} : { after }),
        ...(status === undefined ? {} : { status }),
      });
      items.push(...page.items);
      if (page.next_after === null) return items;
      after = page.next_after;
    }
    throw new Error('the queue did not end');
  }

  test('the review queue lists the technicians a staff step is open for, with their own credentials and counts, and decides nothing', async () => {
    const { contractorId, technician } = await submittedTechnician();
    const own = await credentialOf({ technicianId: technician.id });
    await evidence(own.id, true);
    await evidence(own.id, false);
    await credentialOf({ contractorId }); // a company-held credential, under review
    // an invited slot of the same company waits for its person: not in the queue
    const invited = await r().run((tx) =>
      r().app.commands.inviteTechnician(tx, {
        actor: user(admin),
        operationId: newOperation(),
        contractorId,
        body: undefined,
      }),
    );

    const queue = await wholeQueue();
    expect(queue.some((item) => item.technician_id === invited.data.id)).toBe(false);
    const mine = queue.find((item) => item.technician_id === technician.id);
    expect(mine).toEqual({
      technician_id: technician.id,
      contractor_id: contractorId,
      status: 'IDENTITY_PENDING',
      status_changed_at: technician.status_changed_at,
      created_at: technician.created_at,
      profile_started_at: technician.profile_started_at,
      version: technician.version,
      service_profile_approved: false,
      background_check_recorded: false,
      credentials: [{ ...own, evidence_count: 1 }],
      contractor_credentials_under_review: 1,
    });
    // identifiers, statuses, timestamps and counts only: nothing that decides or names a person
    expect(JSON.stringify(mine)).not.toMatch(
      /eligible|reason_codes|user_id|legal_name|Fixture Review/,
    );
    for (const item of queue) {
      expect([
        'IDENTITY_PENDING',
        'DOCUMENTS_PENDING',
        'PAYMENT_PENDING',
        'TRAINING_PENDING',
        'SANDBOX_TEST',
        'REVIEW',
        'APPROVED',
      ]).toContain(item.status);
    }
    // the filter
    const review = await wholeQueue('REVIEW');
    expect(review.every((item) => item.status === 'REVIEW')).toBe(true);
    expect(review.some((item) => item.technician_id === technician.id)).toBe(false);
    expect((await wholeQueue('IDENTITY_PENDING')).map((i) => i.technician_id)).toContain(
      technician.id,
    );
    // reading the queue writes nothing: an application whose audit writer counts its calls is never
    // asked to write, with or without the filter
    let audited = 0;
    const counting = buildRig(db(), store, {
      audit: () => {
        audited += 1;
        return Promise.resolve();
      },
    });
    await counting.app.queries.listTechnicianActivationReview({ limit: 50 });
    await counting.app.queries.listTechnicianActivationReview({
      limit: 50,
      status: 'IDENTITY_PENDING',
    });
    expect(audited).toBe(0);
  });

  test('the queue pages on a stable order: no technician twice, none skipped', async () => {
    const made: string[] = [];
    for (let i = 0; i < 3; i += 1) made.push((await submittedTechnician()).technician.id);
    const all = await wholeQueue('IDENTITY_PENDING');
    const pages: string[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 1000; guard += 1) {
      const page = await r().app.queries.listTechnicianActivationReview({
        limit: 2,
        status: 'IDENTITY_PENDING',
        ...(after === undefined ? {} : { after }),
      });
      expect(page.items.length).toBeLessThanOrEqual(2);
      pages.push(...page.items.map((item) => item.technician_id));
      if (page.next_after === null) break;
      after = page.next_after;
    }
    expect(pages).toEqual(all.map((item) => item.technician_id));
    expect(new Set(pages).size).toBe(pages.length);
    for (const id of made) expect(pages).toContain(id);
  });
});
