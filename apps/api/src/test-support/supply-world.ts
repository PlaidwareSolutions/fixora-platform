/**
 * Fixtures of the FIX-SUP-005 proving suites: a cast of signed-in people (staff, a company's
 * administrator and technicians, strangers), a technician walked through the onboarding path over
 * the real HTTP pipeline and the real Customer & Identity `Authorizer`, credentials with a confirmed
 * upload, and a fingerprint of what a request may have written. Test-only: excluded from the build.
 *
 * A principal pool holds 120 people for one `startIdentityApi`, so a suite shares its cast and
 * creates fresh resources (slots, credentials), not fresh people, wherever it can.
 */
import { randomUUID } from 'node:crypto';

import { type CallResult, type IdentityApi, type Principal, activeUser } from './identity-api.js';

export interface Person {
  readonly principal: Principal;
  readonly userId: string;
}

export interface Company {
  readonly id: string;
  readonly admin: Person;
  readonly tech: Person;
}

export interface TechnicianRef {
  readonly id: string;
  readonly version: number;
  /** The signed-in technician who claimed the slot, once claimed. */
  readonly person?: Person;
}

export type OnboardingStatus =
  | 'INVITED'
  | 'PROFILE_STARTED'
  | 'IDENTITY_PENDING'
  | 'DOCUMENTS_PENDING'
  | 'PAYMENT_PENDING'
  | 'TRAINING_PENDING'
  | 'SANDBOX_TEST'
  | 'REVIEW'
  | 'APPROVED'
  | 'ACTIVE';

/** An opaque fixture code: not a real credential (OD-W3-02 is open). */
export const FIXTURE_CODE = 'FIXTURE_CODE_ALPHA';

export class SupplyWorld {
  /** An independent reviewer: staff, a member of no company. */
  reviewer!: Person;

  constructor(readonly api: IdentityApi) {}

  sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ): Promise<Row[]> =>
    this.api.database.transaction(async (tx) => [...(await tx.query<Row>(text, params)).rows]);

  /** Everything a suite may have changed back to the harness default. */
  reset(): void {
    const control = this.api.supply.control;
    control.scope = 'real';
    control.gate = 'allow';
    control.requirements = 'none';
    control.block = 'CLEAR';
    control.area = 'COVERED';
    control.regionLookupFails = false;
    control.timeZonesFail = false;
    control.store = 'ok';
    control.agreement = null;
    for (const key of Object.keys(control.backgroundChecks)) {
      Reflect.deleteProperty(control.backgroundChecks, key);
    }
    this.api.authorizer.useReal();
    this.api.faults.unavailable(undefined);
    this.api.faults.beforeCommit(undefined);
  }

  async start(): Promise<void> {
    this.api.authorizer.useReal();
    this.reviewer = await this.staffUser();
  }

  call(
    who: Person | undefined,
    method: 'GET' | 'POST',
    operationId: string,
    path: string,
    body?: unknown,
    key?: string | null,
  ): Promise<CallResult> {
    return this.api.call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(who === undefined ? {} : { principal: who.principal }),
      ...(body === undefined ? {} : { body }),
      ...(key === undefined ? {} : { key }),
    });
  }
  post = (who: Person | undefined, operationId: string, path: string, body?: unknown) =>
    this.call(who, 'POST', operationId, path, body);
  get = (who: Person | undefined, operationId: string, path: string) =>
    this.call(who, 'GET', operationId, path);

  /** A signed-in person with no role at all. */
  user(): Promise<Person> {
    return activeUser(this.api);
  }

  /** A `platform_admin` (the only staff role), with two factors and a young session. */
  async staffUser(): Promise<Person> {
    const user = await activeUser(this.api);
    await this.sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = 'platform_admin'",
      [user.userId],
    );
    return user;
  }

  /** A member of a company with a partner role, written to the tables the authoriser reads. */
  async member(
    organizationId: string,
    roleKey: 'contractor_admin' | 'technician',
  ): Promise<Person> {
    const user = await activeUser(this.api);
    await this.enroll(user, organizationId, roleKey);
    return user;
  }

  async enroll(
    user: Person,
    organizationId: string,
    roleKey: 'contractor_admin' | 'technician',
  ): Promise<void> {
    await this.sql(
      'INSERT INTO identity.organization_memberships (organization_id, user_id) VALUES ($1, $2)',
      [organizationId, user.userId],
    );
    await this.sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) SELECT $1, id, 'organization', $2 FROM identity.roles WHERE key = $3",
      [user.userId, organizationId, roleKey],
    );
  }

  async endMembership(organizationId: string, userId: string): Promise<void> {
    await this.sql(
      'UPDATE identity.organization_memberships SET ended_at = now() WHERE organization_id = $1 AND user_id = $2',
      [organizationId, userId],
    );
  }

  /** A company with its administrator and one technician-role member (not yet a technician row). */
  async company(): Promise<Company> {
    const created = await this.post(this.reviewer, 'createContractor', '/manage/contractors', {
      legal_name: 'Fixture Heating LLC',
    });
    if (created.status !== 201)
      throw new Error(`createContractor answered ${String(created.status)}`);
    const id = created.data.id as string;
    return {
      id,
      admin: await this.member(id, 'contractor_admin'),
      tech: await this.member(id, 'technician'),
    };
  }

  async invite(c: Company): Promise<TechnicianRef> {
    const invited = await this.post(
      c.admin,
      'inviteTechnician',
      `/contractors/${c.id}/technicians`,
    );
    if (invited.status !== 201)
      throw new Error(`inviteTechnician answered ${String(invited.status)}`);
    return { id: invited.data.id as string, version: invited.data.version as number };
  }

  /** A technician of the company walked to `target` with the given person as the signed-in technician. */
  async technicianAt(
    c: Company,
    target: OnboardingStatus,
    options: { readonly person?: Person } = {},
  ): Promise<TechnicianRef> {
    const slot = await this.invite(c);
    if (target === 'INVITED') return slot;
    const person = options.person ?? (await this.member(c.id, 'technician'));
    let version = slot.version;
    const step = async (
      who: Person,
      operationId: string,
      path: string,
      body: Record<string, unknown> = {},
    ): Promise<number> => {
      const done = await this.post(who, operationId, path, { expected_version: version, ...body });
      if (done.status !== 200) {
        throw new Error(
          `${operationId} answered ${String(done.status)} ${String(done.code)} ${JSON.stringify(done.body)}`,
        );
      }
      return done.data.version as number;
    };
    const ladder: readonly OnboardingStatus[] = [
      'PROFILE_STARTED',
      'IDENTITY_PENDING',
      'DOCUMENTS_PENDING',
      'PAYMENT_PENDING',
      'TRAINING_PENDING',
      'SANDBOX_TEST',
      'REVIEW',
      'APPROVED',
      'ACTIVE',
    ];
    const staff = this.reviewer;
    const t = slot.id;
    for (const status of ladder) {
      if (status === 'PROFILE_STARTED') {
        version = await step(person, 'createTechnicianProfile', `/technicians/${t}/profile`);
      } else if (status === 'IDENTITY_PENDING') {
        version = await step(person, 'submitTechnicianProfile', `/technicians/${t}/profile/submit`);
      } else if (status === 'DOCUMENTS_PENDING') {
        version = await step(
          staff,
          'confirmOnboardingStep',
          `/manage/technicians/${t}/steps/identity/confirm`,
        );
      } else if (status === 'PAYMENT_PENDING') {
        version = await step(
          staff,
          'confirmOnboardingStep',
          `/manage/technicians/${t}/steps/documents/confirm`,
        );
      } else if (status === 'TRAINING_PENDING') {
        version = await step(
          staff,
          'confirmPaymentReadiness',
          `/manage/technicians/${t}/payment-readiness/confirm`,
          {
            reason_code: 'PAYEE_DETAILS_VERIFIED',
          },
        );
      } else if (status === 'SANDBOX_TEST') {
        version = await step(
          staff,
          'confirmOnboardingStep',
          `/manage/technicians/${t}/steps/training/confirm`,
        );
      } else if (status === 'REVIEW') {
        version = await step(
          staff,
          'confirmOnboardingStep',
          `/manage/technicians/${t}/steps/sandbox/confirm`,
        );
      } else if (status === 'APPROVED') {
        version = await step(staff, 'approveTechnician', `/manage/technicians/${t}/approve`);
      } else {
        await this.makeActivatable(c, t);
        version = await step(staff, 'activateTechnician', `/manage/technicians/${t}/activate`);
      }
      if (status === target) break;
    }
    return { id: t, version, person };
  }

  /**
   * The inputs of an eligible technician under the harness fakes: a requirement set naming the
   * fixture code, a current verified credential of that code, a covered service zone.
   */
  async makeActivatable(c: Company, technicianId: string): Promise<void> {
    const control = this.api.supply.control;
    control.requirements = { codes: [FIXTURE_CODE] };
    await this.verifiedCredential(c, technicianId, FIXTURE_CODE);
    await this.zone(c);
  }

  async zone(c: Company): Promise<void> {
    const region = randomUUID();
    this.api.supply.control.regions.add(region);
    const before = await this.get(
      c.admin,
      'getContractorServiceZones',
      `/contractors/${c.id}/service-zones`,
    );
    const set = await this.post(
      c.admin,
      'setContractorServiceZones',
      `/contractors/${c.id}/service-zones`,
      {
        expected_version: before.data.version,
        zones: [{ service_region_id: region, postal_code: '77001' }],
      },
    );
    if (set.status !== 200)
      throw new Error(`setContractorServiceZones answered ${String(set.status)}`);
  }

  /** A credential of a technician (or the company when `technicianId` is `null`), submitted. */
  async credential(
    c: Company,
    technicianId: string | null,
    code = FIXTURE_CODE,
    expiresAt = '2035-01-01T00:00:00Z',
  ): Promise<{ id: string; version: number }> {
    const submitted =
      technicianId === null
        ? await this.post(
            c.admin,
            'submitContractorCredential',
            `/contractors/${c.id}/credentials`,
            {
              credential_code: code,
              kind: 'OTHER',
              expires_at: expiresAt,
            },
          )
        : await this.post(
            c.admin,
            'submitTechnicianCredential',
            `/technicians/${technicianId}/credentials`,
            {
              credential_code: code,
              kind: 'OTHER',
              expires_at: expiresAt,
            },
          );
    if (submitted.status !== 201)
      throw new Error(`submit credential answered ${String(submitted.status)}`);
    return { id: submitted.data.id as string, version: submitted.data.version as number };
  }

  /** The upload slot of a credential, requested and (optionally) uploaded and confirmed. */
  async evidence(
    c: Company,
    credentialId: string,
    options: { readonly upload?: boolean; readonly confirm?: boolean } = {},
  ): Promise<{ evidenceId: string }> {
    const requested = await this.post(
      c.admin,
      'requestCredentialEvidenceUpload',
      `/credentials/${credentialId}/evidence-uploads`,
      {
        content_type: 'application/pdf',
        size_bytes: 100,
      },
    );
    if (requested.status !== 201)
      throw new Error(`request upload answered ${String(requested.status)}`);
    const evidenceId = requested.data.evidence_id as string;
    if (options.upload !== false) {
      const [row] = await this.sql<{ object_key: string }>(
        'SELECT object_key FROM supply.evidence_objects WHERE id = $1',
        [evidenceId],
      );
      if (row === undefined) throw new Error('no evidence row');
      this.api.supply.store.put(row.object_key, { contentType: 'application/pdf', sizeBytes: 100 });
    }
    if (options.confirm !== false && options.upload !== false) {
      const confirmed = await this.post(
        c.admin,
        'confirmCredentialEvidenceUpload',
        `/credentials/${credentialId}/evidence-uploads/${evidenceId}/confirm`,
      );
      if (confirmed.status !== 200)
        throw new Error(`confirm upload answered ${String(confirmed.status)}`);
    }
    return { evidenceId };
  }

  /** A credential taken through upload, start of verification and verification by the reviewer. */
  async verifiedCredential(
    c: Company,
    technicianId: string | null,
    code = FIXTURE_CODE,
    expiresAt = '2035-01-01T00:00:00Z',
  ): Promise<{ id: string; version: number }> {
    const credential = await this.credential(c, technicianId, code, expiresAt);
    await this.evidence(c, credential.id);
    const started = await this.post(
      this.reviewer,
      'startCredentialVerification',
      `/manage/credentials/${credential.id}/start-verification`,
      {
        expected_version: credential.version,
      },
    );
    if (started.status !== 200)
      throw new Error(`start verification answered ${String(started.status)}`);
    const verified = await this.post(
      this.reviewer,
      'verifyCredential',
      `/manage/credentials/${credential.id}/verify`,
      {
        expected_version: started.data.version,
      },
    );
    if (verified.status !== 200) {
      throw new Error(`verify answered ${String(verified.status)} ${String(verified.code)}`);
    }
    return { id: credential.id, version: verified.data.version as number };
  }

  /** A credential in `VERIFYING` with a confirmed upload (what `verify` and `reject` need). */
  async verifyingCredential(
    c: Company,
    technicianId: string | null,
  ): Promise<{ id: string; version: number }> {
    const credential = await this.credential(c, technicianId);
    await this.evidence(c, credential.id);
    const started = await this.post(
      this.reviewer,
      'startCredentialVerification',
      `/manage/credentials/${credential.id}/start-verification`,
      {
        expected_version: credential.version,
      },
    );
    if (started.status !== 200)
      throw new Error(`start verification answered ${String(started.status)}`);
    return { id: credential.id, version: started.data.version as number };
  }

  /**
   * What a request may have written for these resources: the technicians' and credentials' status
   * and version, their operation records, audit rows, outbox rows and manual confirmations.
   */
  async fingerprint(ids: {
    readonly technicians?: readonly string[];
    readonly credentials?: readonly string[];
    readonly contractors?: readonly string[];
  }): Promise<string> {
    const technicians = [...(ids.technicians ?? [])];
    const credentials = [...(ids.credentials ?? [])];
    const contractors = [...(ids.contractors ?? [])];
    const all = [...technicians, ...credentials, ...contractors];
    const rows = {
      technicians: await this.sql(
        'SELECT id, status, version, user_id FROM supply.technicians WHERE id = ANY($1::uuid[]) OR contractor_id = ANY($2::uuid[]) ORDER BY id',
        [`{${technicians.join(',')}}`, `{${contractors.join(',')}}`],
      ),
      credentials: await this.sql(
        'SELECT id, status, version FROM supply.credentials WHERE id = ANY($1::uuid[]) OR technician_id = ANY($2::uuid[]) OR contractor_id = ANY($3::uuid[]) ORDER BY id',
        [`{${credentials.join(',')}}`, `{${technicians.join(',')}}`, `{${contractors.join(',')}}`],
      ),
      agreements: await this.sql(
        'SELECT contractor_id, version_label, accepted_by_user_id FROM supply.contractor_agreement_acceptances WHERE contractor_id = ANY($1::uuid[]) ORDER BY contractor_id, version_label',
        [`{${contractors.join(',')}}`],
      ),
      contractors: await this.sql(
        'SELECT id, version FROM supply.contractors WHERE id = ANY($1::uuid[]) ORDER BY id',
        [`{${contractors.join(',')}}`],
      ),
      operations: await this.sql(
        'SELECT aggregate_id, count(*)::text AS n FROM supply.aggregate_operations WHERE aggregate_id = ANY($1::uuid[]) GROUP BY aggregate_id ORDER BY aggregate_id',
        [`{${all.join(',')}}`],
      ),
      audit: await this.sql(
        'SELECT resource_id, count(*)::text AS n FROM platform.audit_events WHERE resource_id = ANY($1::text[]) GROUP BY resource_id ORDER BY resource_id',
        [`{${all.join(',')}}`],
      ),
      outbox: await this.sql(
        'SELECT aggregate_id, count(*)::text AS n FROM platform.outbox_events WHERE aggregate_id = ANY($1::uuid[]) GROUP BY aggregate_id ORDER BY aggregate_id',
        [`{${all.join(',')}}`],
      ),
      confirmations: await this.sql(
        'SELECT technician_id, count(*)::text AS n FROM supply.manual_confirmations WHERE technician_id = ANY($1::uuid[]) GROUP BY technician_id ORDER BY technician_id',
        [`{${technicians.join(',')}}`],
      ),
      evidence: await this.sql(
        "SELECT owner_entity_id, count(*)::text AS n, string_agg(processing_status, ',' ORDER BY id) AS statuses FROM supply.evidence_objects WHERE owner_entity_id = ANY($1::uuid[]) GROUP BY owner_entity_id ORDER BY owner_entity_id",
        [`{${[...credentials, ...technicians].join(',')}}`],
      ),
    };
    return JSON.stringify(rows);
  }
}

export type DecisionName =
  | 'confirmOnboardingStep'
  | 'confirmPaymentReadiness'
  | 'approveTechnician'
  | 'rejectTechnician'
  | 'activateTechnician'
  | 'suspendTechnician'
  | 'startCredentialVerification'
  | 'verifyCredential'
  | 'rejectCredential';

export interface PreparedDecision {
  readonly operationId: DecisionName;
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly technicianId: string;
  readonly credentialId?: string;
  readonly contractorId: string;
}

/** The names of the decisions a staff member takes, in the order the onboarding path meets them. */
export const DECISION_NAMES: readonly DecisionName[] = [
  'confirmOnboardingStep',
  'confirmPaymentReadiness',
  'approveTechnician',
  'rejectTechnician',
  'activateTechnician',
  'suspendTechnician',
  'startCredentialVerification',
  'verifyCredential',
  'rejectCredential',
];

/** A fresh resource in the state the decision needs, and the call that takes the decision. */
export async function prepareDecision(
  world: SupplyWorld,
  company: Company,
  name: DecisionName,
): Promise<PreparedDecision> {
  const base = { operationId: name, contractorId: company.id };
  switch (name) {
    case 'confirmOnboardingStep': {
      const t = await world.technicianAt(company, 'IDENTITY_PENDING');
      return {
        ...base,
        path: `/manage/technicians/${t.id}/steps/identity/confirm`,
        body: { expected_version: t.version },
        technicianId: t.id,
      };
    }
    case 'confirmPaymentReadiness': {
      const t = await world.technicianAt(company, 'PAYMENT_PENDING');
      return {
        ...base,
        path: `/manage/technicians/${t.id}/payment-readiness/confirm`,
        body: { expected_version: t.version, reason_code: 'PAYEE_DETAILS_VERIFIED' },
        technicianId: t.id,
      };
    }
    case 'approveTechnician':
    case 'rejectTechnician': {
      const t = await world.technicianAt(company, 'REVIEW');
      const approve = name === 'approveTechnician';
      return {
        ...base,
        path: `/manage/technicians/${t.id}/${approve ? 'approve' : 'reject'}`,
        body: approve
          ? { expected_version: t.version }
          : { expected_version: t.version, reason_code: 'REQUIREMENTS_NOT_MET' },
        technicianId: t.id,
      };
    }
    case 'activateTechnician': {
      const t = await world.technicianAt(company, 'APPROVED');
      await world.makeActivatable(company, t.id);
      return {
        ...base,
        path: `/manage/technicians/${t.id}/activate`,
        body: { expected_version: t.version },
        technicianId: t.id,
      };
    }
    case 'suspendTechnician': {
      const t = await world.technicianAt(company, 'APPROVED');
      return {
        ...base,
        path: `/manage/technicians/${t.id}/suspend`,
        body: { expected_version: t.version, reason_code: 'CREDENTIAL_EXPIRED' },
        technicianId: t.id,
      };
    }
    case 'startCredentialVerification': {
      const t = await world.invite(company);
      const credential = await world.credential(company, t.id);
      return {
        ...base,
        path: `/manage/credentials/${credential.id}/start-verification`,
        body: { expected_version: credential.version },
        technicianId: t.id,
        credentialId: credential.id,
      };
    }
    case 'verifyCredential':
    case 'rejectCredential': {
      const t = await world.invite(company);
      const credential = await world.verifyingCredential(company, t.id);
      const verify = name === 'verifyCredential';
      return {
        ...base,
        path: `/manage/credentials/${credential.id}/${verify ? 'verify' : 'reject'}`,
        body: verify
          ? { expected_version: credential.version }
          : { expected_version: credential.version, reason_code: 'DOCUMENT_UNREADABLE' },
        technicianId: t.id,
        credentialId: credential.id,
      };
    }
  }
}
