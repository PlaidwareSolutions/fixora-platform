import { TECHNICIAN_AVAILABILITY_REASONS, isListed } from '../src/lib/reason-codes';
import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { STORAGE_ORIGIN } from './playwright.config';

/**
 * A real-shaped stand-in for the Marketplace Supply and Trust & Risk staff routes the credential
 * review screens call (FIX-OPSW-007 D-14). It keeps state, answers with the contract's envelopes and
 * codes, and applies the server's rules where the screens depend on them (the transition table,
 * versions, evidence before verification, the independence refusal, eligibility before activation,
 * the evidence read only under review, the clear's fresh sign-in, the reason limits, idempotency).
 * It also checks what it is sent: the bearer, the `Idempotency-Key` of every POST and the closed set
 * of body fields; anything else is recorded as a violation a test asserts is empty. It counts the
 * audited reads as the server would write their audit rows. It proves this app against the
 * contract; it does not prove the server.
 */

export const ME_ID = '11111111-1111-4111-8111-111111111111';
const NIL = '00000000-0000-4000-8000-000000000000';

export const CREDENTIAL_REVIEWER_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ME_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: [
        'diagnostic.review.read',
        'credential.review.read',
        'credential.verify',
        'risk.eligibility-block.read',
        'risk.manual-override.read',
        'risk.manual-override.create',
      ],
    },
    meta: {},
  },
};

/** A reviewer who also holds the keys of the onboarding legs around the review (Part 2). */
export const ONBOARDING_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ME_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: [
        'diagnostic.review.read',
        'credential.review.read',
        'credential.verify',
        'risk.eligibility-block.read',
        'risk.manual-override.read',
        'risk.manual-override.create',
        'contractor.create',
        'contractor.read',
        'organization-invitation.create',
        'organization-invitation.revoke',
        'risk.eligibility-block.create',
        'technician.skills.revise',
        'technician.availability.override',
        'trade.manage',
        'ops-case.create',
        'ops-case.read',
      ],
    },
    meta: {},
  },
};

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const technicianId = (n: number): string => uuid(500 + n);
export const contractorId = (n: number): string => uuid(600 + n);
export const credentialId = (n: number): string => uuid(700 + n);
export const blockId = (n: number): string => uuid(800 + n);
export const newCompanyId = (n: number): string => uuid(650 + n);
export const invitationId = (n: number): string => uuid(1100 + n);
export interface StubWindow {
  starts_at: string;
  ends_at: string;
}
/** Three to eleven in the evening, UTC, on a day of December 2026. */
export const stubWindow = (day: number): StubWindow => ({
  starts_at: `2026-12-${String(day)}T15:00:00.000Z`,
  ends_at: `2026-12-${String(day)}T23:00:00.000Z`,
});
export const skillId = (n: number): string => uuid(1200 + n);
export const caseId = (n: number): string => uuid(1300 + n);
const newBlockId = (n: number): string => uuid(850 + n);
const evidenceId = (n: number): string => uuid(900 + n);

type TechStatus =
  | 'INVITED'
  | 'PROFILE_STARTED'
  | 'IDENTITY_PENDING'
  | 'DOCUMENTS_PENDING'
  | 'PAYMENT_PENDING'
  | 'TRAINING_PENDING'
  | 'SANDBOX_TEST'
  | 'REVIEW'
  | 'APPROVED'
  | 'ACTIVE'
  | 'REJECTED'
  | 'SUSPENDED'
  | 'INACTIVE';
type CredStatus = 'SUBMITTED' | 'VERIFYING' | 'VERIFIED' | 'REJECTED' | 'EXPIRING' | 'EXPIRED';

export interface StubTechnician {
  id: string;
  contractor_id: string;
  status: TechStatus;
  status_changed_at: string;
  created_at: string;
  profile_started_at: string | null;
  version: number;
  service_profile_approved: boolean;
  background_check_recorded: boolean;
}

export interface StubCredential {
  id: string;
  contractor_id: string;
  technician_id: string | null;
  kind: 'LICENSE' | 'INSURANCE' | 'OTHER';
  credential_code: string;
  status: CredStatus;
  expires_at: string | null;
  decision_reason_code: string | null;
  version: number;
  /** Confirmed documents (content types). */
  documents: string[];
  typed: {
    license_number: string | null;
    issuing_authority: string | null;
    jurisdiction: string | null;
    carrier_name: string | null;
    policy_number: string | null;
  };
}

export interface StubBlock {
  eligibility_block_id: string;
  subject: { type: 'technician' | 'contractor'; id: string };
  reason_code: 'CREDENTIAL_EXPIRED' | 'INSURANCE_EXPIRED' | 'MANUAL_STAFF_BLOCK';
  status: 'ACTIVE' | 'CLEARED' | 'EXPIRED';
  clear_reason_code: 'CREDENTIAL_RENEWED' | 'ISSUED_IN_ERROR' | 'MANUAL_STAFF_CLEAR' | null;
  cleared_at: string | null;
  version: number;
  created_at: string;
}

export interface StubCompany {
  id: string;
  legal_name: string;
  version: number;
}

export interface StubInvitation {
  id: string;
  organization_id: string;
  status: 'PENDING' | 'REVOKED' | 'ACCEPTED';
  /** The secret the first answer carried; nothing returns it again. */
  token: string;
}

export interface StubTrade {
  id: string;
  trade_code: string;
  retired_at: string | null;
  skills: { id: string; skill_code: string; retired_at: string | null }[];
}

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly key: string | undefined;
  readonly body: unknown;
  readonly authorization: string | undefined;
}

const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (data: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
});

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const VERSION = ['expected_version'];
const REASONED = ['expected_version', 'reason_code'];
const BODY_FIELDS: Record<string, readonly string[]> = {
  'start-verification': VERSION,
  verify: VERSION,
  'reject-credential': REASONED,
  step: VERSION,
  'payment-readiness': REASONED,
  approve: VERSION,
  activate: VERSION,
  'reject-technician': REASONED,
  suspend: REASONED,
  'background-checks': ['provider_key', 'provider_reference'],
  override: ['clear_reason_code', 'reason'],
  'create-company': ['legal_name'],
  invite: ['role_keys'],
  'cancel-invitation': [],
  'place-block': ['subject_type', 'subject_id', 'reason'],
  skills: ['expected_version', 'skill_ids', 'reason_code'],
  availability: ['expected_version', 'windows', 'reason_code'],
  'open-case': ['case_kind', 'subject_type', 'subject_id'],
};
const STEP_FROM: Record<string, [TechStatus, TechStatus]> = {
  identity: ['IDENTITY_PENDING', 'DOCUMENTS_PENDING'],
  documents: ['DOCUMENTS_PENDING', 'PAYMENT_PENDING'],
  training: ['TRAINING_PENDING', 'SANDBOX_TEST'],
  sandbox: ['SANDBOX_TEST', 'REVIEW'],
};
const QUEUE: readonly TechStatus[] = [
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
];

export function technician(n: number, overrides: Partial<StubTechnician> = {}): StubTechnician {
  return {
    id: technicianId(n),
    contractor_id: contractorId(1),
    status: 'REVIEW',
    status_changed_at: `2026-11-1${String(n)}T10:00:00.000Z`,
    created_at: `2026-11-0${String(n)}T18:00:00.000Z`,
    profile_started_at: `2026-11-0${String(n + 1)}T18:00:00.000Z`,
    version: 3,
    service_profile_approved: true,
    background_check_recorded: false,
    ...overrides,
  };
}

export function credential(n: number, overrides: Partial<StubCredential> = {}): StubCredential {
  return {
    id: credentialId(n),
    contractor_id: contractorId(1),
    technician_id: technicianId(1),
    kind: 'LICENSE',
    credential_code: `FIXTURE_LICENCE_${String(n)}`,
    status: 'SUBMITTED',
    expires_at: '2027-11-30T00:00:00.000Z',
    decision_reason_code: null,
    version: 1,
    documents: ['application/pdf'],
    typed: {
      license_number: `FIXTURE-LN-${String(n)}`,
      issuing_authority: 'FIXTURE AUTHORITY',
      jurisdiction: 'FIXTURE STATE',
      carrier_name: null,
      policy_number: null,
    },
    ...overrides,
  };
}

export function staffBlock(n: number, overrides: Partial<StubBlock> = {}): StubBlock {
  return {
    eligibility_block_id: blockId(n),
    subject: { type: 'technician', id: technicianId(1) },
    reason_code: 'MANUAL_STAFF_BLOCK',
    status: 'ACTIVE',
    clear_reason_code: null,
    cleared_at: null,
    version: 1,
    created_at: '2026-11-20T09:00:00.000Z',
    ...overrides,
  };
}

export const stubTrade = (): StubTrade => ({
  id: uuid(1290),
  trade_code: 'FIXTURE_TRADE',
  retired_at: null,
  skills: [
    { id: skillId(1), skill_code: 'FIXTURE_SKILL_ONE', retired_at: null },
    { id: skillId(2), skill_code: 'FIXTURE_SKILL_TWO', retired_at: null },
    { id: skillId(3), skill_code: 'FIXTURE_SKILL_OLD', retired_at: '2026-11-01T00:00:00.000Z' },
  ],
});

export class CredentialStub {
  technicians: StubTechnician[] = [];
  credentials: StubCredential[] = [];
  blocks: StubBlock[] = [];
  overrides: Record<string, unknown>[] = [];
  companies: StubCompany[] = [
    { id: contractorId(1), legal_name: 'FIXTURE COMPANY ONE', version: 1 },
  ];
  invitations: StubInvitation[] = [];
  trades: StubTrade[] = [];
  /** The skill ids each technician holds. */
  skills = new Map<string, string[]>();
  /** The times each technician can work. */
  availability = new Map<string, StubWindow[]>();
  cases: { id: string; subject_type: string; subject_id: string }[] = [];
  /** The next answer to a path that matches is applied and then lost on its way back. */
  loseAnswerTo: RegExp | undefined;
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  /** Audit rows the server would have written for the audited reads. */
  readonly audited: { evidence: number; blocks: number; history: number } = {
    evidence: 0,
    blocks: 0,
    history: 0,
  };
  /** The signed-in person holds `contractor.read`; an operations agent does not (G-OPSW-007-7). */
  companyReadAllowed = true;
  /** The signed-in person belongs to the technician's company (Supply invariant 4). */
  sameCompany = false;
  /** The session's sign-in is within the 15 minutes of a power action. */
  recentSignIn = true;
  /** The outcome the background-check provider returns; without one there is no provider. */
  checkOutcome: string | undefined;
  /** How long an evidence link lives. */
  linkLifetimeMs = 120_000;
  /** The queue's page size. */
  pageSize = 50;
  failNext: { match: RegExp; answer: ApiAnswer; times?: number } | undefined;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  find(id: string): StubTechnician | undefined {
    return this.technicians.find((t) => t.id === id);
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    // the shell's own reads are not this stub's
    if (path === '/api/v1/me' || path === '/api/v1/manage/diagnostic-reviews') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({
      method,
      path,
      query: request.query,
      key,
      body: request.body,
      authorization: request.headers.authorization,
    });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (this.failNext?.match.test(path) === true) {
      const { answer, times = 1 } = this.failNext;
      this.failNext = times > 1 ? { ...this.failNext, times: times - 1 } : undefined;
      return answer;
    }
    const answer = method === 'GET' ? this.read(request) : this.write(request, key);
    if (this.loseAnswerTo?.test(path) === true) {
      this.loseAnswerTo = undefined;
      return err(504, 'API_REQUEST_TIMEOUT');
    }
    return answer;
  };

  // reads -------------------------------------------------------------------------------------------

  private view(c: StubCredential) {
    return {
      id: c.id,
      contractor_id: c.contractor_id,
      technician_id: c.technician_id,
      kind: c.kind,
      credential_code: c.credential_code,
      status: c.status,
      expires_at: c.expires_at,
      decision_reason_code: c.decision_reason_code,
      version: c.version,
    };
  }

  private techView(t: StubTechnician) {
    return {
      id: t.id,
      contractor_id: t.contractor_id,
      status: t.status,
      status_changed_at: t.status_changed_at,
      created_at: t.created_at,
      profile_started_at: t.profile_started_at,
      version: t.version,
      service_profile_approved: t.service_profile_approved,
    };
  }

  private activeBlocks(t: StubTechnician): StubBlock[] {
    return this.blocks.filter(
      (b) =>
        b.status === 'ACTIVE' &&
        ((b.subject.type === 'technician' && b.subject.id === t.id) ||
          (b.subject.type === 'contractor' && b.subject.id === t.contractor_id)),
    );
  }

  private eligibilityOf(t: StubTechnician): { eligible: boolean; reason_codes: string[] } {
    const reasons: string[] = [];
    if (this.activeBlocks(t).length > 0) reasons.push('FIXTURE_BLOCKED');
    const own = this.credentials.filter((c) => c.technician_id === t.id);
    if (own.some((c) => c.status !== 'VERIFIED')) reasons.push('FIXTURE_CREDENTIAL_NOT_VERIFIED');
    return { eligible: reasons.length === 0, reason_codes: reasons };
  }

  private read(request: ApiRequestView): ApiAnswer | undefined {
    const { path, query } = request;
    if (path === '/api/v1/manage/technician-activation-reviews') {
      const listed = this.technicians
        .filter((t) => QUEUE.includes(t.status))
        .filter((t) => query.status === undefined || t.status === query.status)
        .sort((a, b) => a.id.localeCompare(b.id));
      const start =
        query.after === undefined ? 0 : listed.findIndex((t) => t.id === query.after) + 1;
      const page = listed.slice(start, start + this.pageSize);
      const more = start + this.pageSize < listed.length;
      return ok({
        items: page.map((t) => ({
          technician_id: t.id,
          contractor_id: t.contractor_id,
          status: t.status,
          status_changed_at: t.status_changed_at,
          created_at: t.created_at,
          profile_started_at: t.profile_started_at,
          version: t.version,
          service_profile_approved: t.service_profile_approved,
          background_check_recorded: t.background_check_recorded,
          credentials: this.credentials
            .filter((c) => c.technician_id === t.id)
            .map((c) => ({ ...this.view(c), evidence_count: c.documents.length })),
          contractor_credentials_under_review: this.credentials.filter(
            (c) =>
              c.contractor_id === t.contractor_id &&
              c.technician_id === null &&
              (c.status === 'SUBMITTED' || c.status === 'VERIFYING'),
          ).length,
        })),
        next_after: more ? (page.at(-1)?.id ?? null) : null,
      });
    }
    if (path === '/api/v1/manage/trades') return ok({ trades: this.trades });
    let m = /^\/api\/v1\/contractors\/([0-9a-f-]{36})(\/technicians)?$/.exec(path);
    if (m !== null) {
      const id = m[1] ?? '';
      if (m[2] === undefined && !this.companyReadAllowed) return err(403, 'AUTH_FORBIDDEN');
      const company = this.companies.find((c) => c.id === id);
      if (company === undefined) return err(404, 'SUPPLY_CONTRACTOR_NOT_FOUND');
      if (m[2] === undefined) return ok({ ...company });
      const all = this.technicians
        .filter((t) => t.contractor_id === id)
        .sort((a, b) => a.id.localeCompare(b.id));
      const start = query.after === undefined ? 0 : all.findIndex((t) => t.id === query.after) + 1;
      const page = all.slice(start, start + this.pageSize);
      return ok({
        contractor_id: id,
        technicians: page.map((t) => this.techView(t)),
        next_after: start + this.pageSize < all.length ? (page.at(-1)?.id ?? null) : null,
      });
    }
    m =
      /^\/api\/v1\/technicians\/([0-9a-f-]{36})(\/credentials|\/eligibility|\/skills|\/availability)?$/.exec(
        path,
      );
    if (m !== null) {
      const t = this.find(m[1] ?? '');
      if (t === undefined) return err(404, 'SUPPLY_TECHNICIAN_NOT_FOUND');
      if (m[2] === '/credentials') {
        return ok({
          technician_id: t.id,
          credentials: this.credentials
            .filter((c) => c.technician_id === t.id)
            .map((c) => this.view(c)),
        });
      }
      if (m[2] === '/skills') {
        return ok({
          technician_id: t.id,
          version: t.version,
          skill_ids: this.skills.get(t.id) ?? [],
        });
      }
      if (m[2] === '/availability') {
        return ok({
          technician_id: t.id,
          version: t.version,
          windows: this.availability.get(t.id) ?? [],
        });
      }
      if (m[2] === '/eligibility') {
        return ok({
          technician_id: t.id,
          ...this.eligibilityOf(t),
          policy_name: null,
          policy_version: null,
        });
      }
      return ok(this.techView(t));
    }
    m = /^\/api\/v1\/contractors\/([0-9a-f-]{36})\/credentials$/.exec(path);
    if (m !== null) {
      const id = m[1] ?? '';
      return ok({
        contractor_id: id,
        credentials: this.credentials
          .filter((c) => c.contractor_id === id && c.technician_id === null)
          .map((c) => this.view(c)),
      });
    }
    if (
      path === '/api/v1/manage/eligibility-blocks' ||
      path === '/api/v1/manage/manual-overrides'
    ) {
      const keys = Object.keys(query).sort().join(',');
      if (
        keys !== 'subject_id,subject_type' ||
        (query.subject_type !== 'technician' && query.subject_type !== 'contractor')
      ) {
        this.violations.push(`${path}: query ${keys}`);
        return err(400, 'RISK_REQUEST_INVALID');
      }
      const same = (s: { type: string; id: string }): boolean =>
        s.type === query.subject_type && s.id === query.subject_id;
      if (path.endsWith('eligibility-blocks')) {
        this.audited.blocks += 1;
        return ok({ blocks: this.blocks.filter((b) => same(b.subject)).reverse() });
      }
      this.audited.history += 1;
      return ok({
        overrides: this.overrides.filter((o) => same(o.subject as { type: string; id: string })),
      });
    }
    m = /^\/api\/v1\/manage\/credentials\/([0-9a-f-]{36})\/evidence$/.exec(path);
    if (m !== null) {
      const wanted = m[1];
      const c = this.credentials.find((x) => x.id === wanted);
      if (c === undefined) return err(404, 'SUPPLY_CREDENTIAL_NOT_FOUND');
      if (c.status !== 'SUBMITTED' && c.status !== 'VERIFYING') {
        return err(409, 'SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW');
      }
      this.audited.evidence += 1;
      const none = c.documents.length === 0;
      return ok({
        credential: this.view(c),
        typed_detail: none
          ? {
              license_number: null,
              issuing_authority: null,
              jurisdiction: null,
              carrier_name: null,
              policy_number: null,
            }
          : c.typed,
        evidence: c.documents.map((type, i) => ({
          evidence_id: evidenceId(i + 1),
          content_type: type,
          size_bytes: 20480,
          uploaded_at: '2026-11-19T10:00:00.000Z',
          read_url: `${STORAGE_ORIGIN}/signed/${c.id}/${String(i)}?signature=secret-signature`,
          expires_at: new Date(Date.now() + this.linkLifetimeMs).toISOString(),
        })),
      });
    }
    return undefined;
  }

  // writes ------------------------------------------------------------------------------------------

  private write(request: ApiRequestView, key: string | undefined): ApiAnswer | undefined {
    const { path } = request;
    const base = '/api/v1/manage';
    let m = new RegExp(
      `^${base}/credentials/([0-9a-f-]{36})/(start-verification|verify|reject)$`,
    ).exec(path);
    if (m !== null) {
      const name = m[2] === 'reject' ? 'reject-credential' : (m[2] ?? '');
      const id = m[1] ?? '';
      return this.command(name, request, key, () => this.credentialCommand(name, id, request.body));
    }
    m = new RegExp(
      `^${base}/technicians/([0-9a-f-]{36})/(steps/([a-z]+)/confirm|payment-readiness/confirm|approve|activate|reject|suspend|background-checks)$`,
    ).exec(path);
    if (m !== null) {
      const raw = m[2] ?? '';
      const name = raw.startsWith('steps/')
        ? 'step'
        : raw === 'payment-readiness/confirm'
          ? 'payment-readiness'
          : raw === 'reject'
            ? 'reject-technician'
            : raw;
      const id = m[1] ?? '';
      const step = m[3];
      return this.command(name, request, key, () =>
        this.technicianCommand(name, id, step, request.body),
      );
    }
    m = new RegExp(`^${base}/eligibility-blocks/([0-9a-f-]{36})/override$`).exec(path);
    if (m !== null) {
      // the pipeline checks the fresh sign-in before the key is read (F11): nothing is stored
      if (!this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
      const id = m[1] ?? '';
      return this.command('override', request, key, () => this.override(id, request.body));
    }
    if (path === `${base}/contractors`) {
      return this.command('create-company', request, key, () => this.createCompany(request.body));
    }
    if (path === `${base}/eligibility-blocks`) {
      if (!this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
      return this.command('place-block', request, key, () => this.placeBlock(request.body));
    }
    m = new RegExp(`^${base}/technicians/([0-9a-f-]{36})/availability$`).exec(path);
    if (m !== null) {
      const id = m[1] ?? '';
      return this.command('availability', request, key, () =>
        this.overrideAvailability(id, request.body),
      );
    }
    m = new RegExp(`^${base}/technicians/([0-9a-f-]{36})/skills$`).exec(path);
    if (m !== null) {
      if (!this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
      const id = m[1] ?? '';
      return this.command('skills', request, key, () => this.reviseSkills(id, request.body));
    }
    m =
      /^\/api\/v1\/organizations\/([0-9a-f-]{36})\/invitations(?:\/([0-9a-f-]{36})\/revoke)?$/.exec(
        path,
      );
    if (m !== null) {
      const organization = m[1] ?? '';
      const invitation = m[2];
      if (invitation === undefined) {
        return this.command('invite', request, key, () => this.invite(organization, request.body));
      }
      if (request.body !== undefined) this.violations.push(`${path}: a body was sent`);
      return this.command('cancel-invitation', { ...request, body: {} }, key, () =>
        this.cancelInvitation(organization, invitation),
      );
    }
    if (path === `${base}/ops/cases`) {
      return this.command('open-case', request, key, () => this.openCase(request.body));
    }
    return undefined;
  }

  // the onboarding legs around the review (Part 2) ----------------------------------------------------

  private createCompany(rawBody: unknown): ApiAnswer {
    const name = (rawBody as Record<string, unknown>).legal_name;
    if (typeof name !== 'string' || name.trim() === '' || name.length > 200) {
      return err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['legal_name'] });
    }
    const created = {
      id: newCompanyId(this.companies.length),
      legal_name: name.trim(),
      version: 1,
    };
    this.companies.push(created);
    return ok({ ...created }, 201);
  }

  private invitationView(i: StubInvitation) {
    return {
      organization_invitation_id: i.id,
      organization_id: i.organization_id,
      role_keys: ['contractor_admin'],
      status: i.status,
      expires_at: '2027-01-08T10:00:00.000Z',
    };
  }

  private invite(organizationId: string, rawBody: unknown): ApiAnswer {
    const roles = (rawBody as Record<string, unknown>).role_keys;
    if (JSON.stringify(roles) !== '["contractor_admin"]') {
      this.violations.push(`invited with the roles ${JSON.stringify(roles)}`);
      return err(400, 'IDENTITY_REQUEST_INVALID');
    }
    const n = this.invitations.length + 1;
    const invitation: StubInvitation = {
      id: invitationId(n),
      organization_id: organizationId,
      status: 'PENDING',
      token: `FIXTURE-SECRET-${String(n)}`.padEnd(43, 'x'),
    };
    this.invitations.push(invitation);
    return ok(
      {
        ...this.invitationView(invitation),
        acceptance_link: `/organization-invitations/accept#token=${invitation.token}`,
      },
      201,
    );
  }

  private cancelInvitation(organizationId: string, id: string): ApiAnswer {
    const invitation = this.invitations.find(
      (i) => i.id === id && i.organization_id === organizationId,
    );
    if (invitation === undefined) return err(404, 'IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND');
    if (invitation.status !== 'PENDING') return err(409, 'IDENTITY_TRANSITION_NOT_ALLOWED');
    invitation.status = 'REVOKED';
    return ok(this.invitationView(invitation));
  }

  private placeBlock(rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    if (typeof body.reason !== 'string' || body.reason.trim() === '') {
      return err(400, 'RISK_TRANSITION_REASON_REQUIRED', { reason: 'missing' });
    }
    const type = body.subject_type;
    const id = String(body.subject_id);
    if (type !== 'technician' && type !== 'contractor') return err(400, 'RISK_REQUEST_INVALID');
    const known = type === 'technician' ? this.find(id) : this.companies.find((c) => c.id === id);
    if (known === undefined) return err(422, 'ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN');
    const active = this.blocks.some(
      (b) =>
        b.status === 'ACTIVE' &&
        b.reason_code === 'MANUAL_STAFF_BLOCK' &&
        b.subject.type === type &&
        b.subject.id === id,
    );
    if (active) return err(409, 'ELIGIBILITY_BLOCK_ALREADY_ACTIVE');
    const placed = staffBlock(0, {
      eligibility_block_id: newBlockId(this.blocks.length),
      subject: { type, id },
    });
    this.blocks.push(placed);
    return ok({ ...placed }, 201);
  }

  private reviseSkills(id: string, rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const t = this.find(id);
    if (t === undefined) return err(404, 'SUPPLY_TECHNICIAN_NOT_FOUND');
    const conflict = this.versioned(body, t.version);
    if (conflict !== undefined) return conflict;
    const bad = this.reasonCode(body);
    if (bad !== undefined) return bad;
    if (!['REVIEW', 'APPROVED', 'ACTIVE', 'SUSPENDED'].includes(t.status)) {
      return err(409, 'SUPPLY_INVALID_STATE_TRANSITION', { from: t.status });
    }
    if (this.sameCompany) return err(403, 'SUPPLY_SELF_APPROVAL_REFUSED');
    const wanted = body.skill_ids as string[];
    const listed = this.trades.flatMap((trade) => trade.skills);
    if (wanted.some((s) => !listed.some((skill) => skill.id === s))) {
      return err(422, 'SUPPLY_REFERENCE_UNKNOWN', { fields: ['skill_ids'] });
    }
    const held = this.skills.get(id) ?? [];
    if (listed.some((s) => s.retired_at !== null && wanted.includes(s.id) && !held.includes(s.id)))
      return err(422, 'SUPPLY_REFERENCE_RETIRED', { fields: ['skill_ids'] });
    this.skills.set(id, [...wanted]);
    t.version += 1;
    return ok(this.techView(t));
  }

  /** The complete list, with the shape checks of Supply's `replaceAvailability`. */
  private overrideAvailability(id: string, rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const t = this.find(id);
    if (t === undefined) return err(404, 'SUPPLY_TECHNICIAN_NOT_FOUND');
    // Supply takes only its own list (`TECHNICIAN_AVAILABILITY_REASONS`), and the reason first
    if (!isListed(TECHNICIAN_AVAILABILITY_REASONS, String(body.reason_code))) {
      return err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['reason_code'] });
    }
    const windows = body.windows as StubWindow[];
    const wrong = windows.some(
      (w) =>
        Object.keys(w).sort().join() !== 'ends_at,starts_at' ||
        !(Date.parse(w.ends_at) > Date.parse(w.starts_at)),
    );
    if (wrong || windows.length > 200) {
      return err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['windows'] });
    }
    const conflict = this.versioned(body, t.version);
    if (conflict !== undefined) return conflict;
    if (this.sameCompany) return err(403, 'SUPPLY_SELF_APPROVAL_REFUSED');
    this.availability.set(id, [...windows]);
    t.version += 1;
    return ok(this.techView(t));
  }

  private openCase(rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    if (body.case_kind !== 'CREDENTIAL') return err(422, 'OPERATIONS_CASE_KIND_UNKNOWN');
    const subject = {
      subject_type: String(body.subject_type),
      subject_id: String(body.subject_id),
    };
    if (subject.subject_type !== 'TECHNICIAN' && subject.subject_type !== 'CONTRACTOR') {
      return err(422, 'OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED');
    }
    const working = this.cases.find(
      (c) => c.subject_type === subject.subject_type && c.subject_id === subject.subject_id,
    );
    if (working !== undefined) {
      return err(409, 'OPERATIONS_CASE_DUPLICATE', { case_id: working.id });
    }
    const opened = { id: caseId(this.cases.length + 1), ...subject };
    this.cases.push(opened);
    return ok({ case: { ...opened, case_kind: 'CREDENTIAL', state: 'OPEN', version: 1 } }, 201);
  }

  private command(
    name: string,
    request: ApiRequestView,
    key: string | undefined,
    run: () => ApiAnswer,
  ): ApiAnswer {
    const { method, path, body } = request;
    if (key === undefined || !/^[0-9a-f-]{36}$/.test(key)) {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      this.violations.push(`${method} ${path}: body is not an object`);
      return err(400, 'SUPPLY_REQUEST_INVALID');
    }
    const fields = Object.keys(body).sort();
    const allowed = [...(BODY_FIELDS[name] ?? [])].sort();
    if (fields.join(',') !== allowed.join(',')) {
      this.violations.push(`${method} ${path}: body fields ${JSON.stringify(fields)}`);
      return err(400, 'SUPPLY_REQUEST_INVALID');
    }
    const fingerprint = `${path}|${JSON.stringify(body)}`;
    const earlier = this.stored.get(key);
    if (earlier !== undefined) {
      if (earlier.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      // the one-time link is stored nowhere: a replay answers without it (FIX-ID-007)
      const { body: stored, ...rest } = earlier.answer;
      const { data, ...envelope } = stored as { data: Record<string, unknown> };
      const kept = Object.fromEntries(
        Object.entries(data).filter(([name]) => name !== 'acceptance_link'),
      );
      return {
        ...rest,
        body: { ...envelope, data: kept },
        headers: { 'idempotency-replayed': 'true' },
      };
    }
    const answer = run();
    if (answer.status < 300) this.stored.set(key, { fingerprint, answer });
    return answer;
  }

  private versioned(body: unknown, current: number): ApiAnswer | undefined {
    const record = body as Record<string, unknown>;
    return record.expected_version === current
      ? undefined
      : err(409, 'VERSION_CONFLICT', { current_version: current });
  }

  private reasonCode(body: unknown): ApiAnswer | undefined {
    const value = (body as Record<string, unknown>).reason_code;
    return typeof value === 'string' && CODE.test(value)
      ? undefined
      : err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['reason_code'] });
  }

  private credentialCommand(name: string, id: string, body: unknown): ApiAnswer {
    const c = this.credentials.find((x) => x.id === id);
    if (c === undefined) return err(404, 'SUPPLY_CREDENTIAL_NOT_FOUND');
    const conflict = this.versioned(body, c.version);
    if (conflict !== undefined) return conflict;
    if (name === 'reject-credential') {
      const bad = this.reasonCode(body);
      if (bad !== undefined) return bad;
    }
    const from = name === 'start-verification' ? 'SUBMITTED' : 'VERIFYING';
    if (c.status !== from) {
      return err(409, 'SUPPLY_INVALID_STATE_TRANSITION', { from: c.status, operation: name });
    }
    if (name !== 'start-verification' && this.sameCompany) {
      return err(403, 'SUPPLY_SELF_APPROVAL_REFUSED');
    }
    if (name === 'verify' && c.documents.length === 0) {
      return err(409, 'SUPPLY_CREDENTIAL_EVIDENCE_MISSING');
    }
    c.status =
      name === 'start-verification' ? 'VERIFYING' : name === 'verify' ? 'VERIFIED' : 'REJECTED';
    if (name === 'reject-credential') {
      c.decision_reason_code = String((body as Record<string, unknown>).reason_code);
    }
    c.version += 1;
    return ok(this.view(c));
  }

  private technicianCommand(
    name: string,
    id: string,
    step: string | undefined,
    body: unknown,
  ): ApiAnswer {
    const t = this.find(id);
    if (t === undefined) return err(404, 'SUPPLY_TECHNICIAN_NOT_FOUND');
    if (name === 'background-checks') {
      if (this.checkOutcome === undefined) return err(503, 'SUPPLY_BACKGROUND_CHECK_UNAVAILABLE');
      t.background_check_recorded = true;
      return ok(
        {
          technician_id: id,
          outcome_code: this.checkOutcome,
          occurred_at: new Date().toISOString(),
        },
        201,
      );
    }
    const conflict = this.versioned(body, t.version);
    if (conflict !== undefined) return conflict;
    if (name === 'payment-readiness' || name === 'reject-technician' || name === 'suspend') {
      const bad = this.reasonCode(body);
      if (bad !== undefined) return bad;
    }
    const table: Record<string, [TechStatus[], TechStatus]> = {
      'payment-readiness': [['PAYMENT_PENDING'], 'TRAINING_PENDING'],
      approve: [['REVIEW'], 'APPROVED'],
      'reject-technician': [['REVIEW'], 'REJECTED'],
      activate: [['APPROVED'], 'ACTIVE'],
      suspend: [['APPROVED', 'ACTIVE'], 'SUSPENDED'],
    };
    let transition: [TechStatus[], TechStatus] | undefined = table[name];
    if (name === 'step') {
      const pair = STEP_FROM[step ?? ''];
      if (pair === undefined) return err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['step'] });
      transition = [[pair[0]], pair[1]];
    }
    if (transition === undefined) return err(404, 'NOT_FOUND');
    if (!transition[0].includes(t.status)) {
      return err(409, 'SUPPLY_INVALID_STATE_TRANSITION', { from: t.status, operation: name });
    }
    if (name !== 'suspend' && this.sameCompany) return err(403, 'SUPPLY_SELF_APPROVAL_REFUSED');
    if (name === 'activate') {
      const eligibility = this.eligibilityOf(t);
      if (!eligibility.eligible) {
        return err(422, 'SUPPLY_NOT_ELIGIBLE', { reason_codes: eligibility.reason_codes });
      }
    }
    t.status = transition[1];
    t.version += 1;
    t.status_changed_at = new Date().toISOString();
    return ok(this.techView(t));
  }

  private override(id: string, rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const reason = body.reason;
    if (
      typeof reason !== 'string' ||
      reason.trim() === '' ||
      reason.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '_').length > 1000 ||
      /\p{Cc}/u.test(reason)
    ) {
      return err(400, 'RISK_TRANSITION_REASON_REQUIRED', { reason: 'missing' });
    }
    const b = this.blocks.find((x) => x.eligibility_block_id === id);
    if (b === undefined) return err(404, 'ELIGIBILITY_BLOCK_NOT_FOUND');
    if (this.sameCompany) return err(403, 'OVERRIDE_CONTRACTOR_PERSON_REFUSED');
    if (b.status !== 'ACTIVE') return err(409, 'ELIGIBILITY_BLOCK_TRANSITION_INVALID');
    const clear = body.clear_reason_code;
    if (clear === 'CREDENTIAL_RENEWED' && b.reason_code === 'MANUAL_STAFF_BLOCK') {
      return err(422, 'ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH');
    }
    if (
      clear !== 'MANUAL_STAFF_CLEAR' &&
      clear !== 'ISSUED_IN_ERROR' &&
      clear !== 'CREDENTIAL_RENEWED'
    ) {
      return err(400, 'RISK_REQUEST_INVALID');
    }
    b.status = 'CLEARED';
    b.clear_reason_code = clear;
    b.cleared_at = new Date().toISOString();
    b.version += 1;
    const entry = {
      manual_override_id: uuid(1000 + this.overrides.length),
      kind: 'ELIGIBILITY_BLOCK_CLEAR',
      subject: b.subject,
      eligibility_block_id: b.eligibility_block_id,
      clear_reason_code: clear,
      policy_name: 'fixture-eligibility',
      policy_version: null,
      created_at: b.cleared_at,
    };
    this.overrides.unshift({
      ...entry,
      actor_id: ME_ID,
      signed_in_at: b.cleared_at,
      before: { status: 'ACTIVE' },
      after: { status: 'CLEARED' },
    });
    return ok({ override: entry, block: { ...b } });
  }
}
