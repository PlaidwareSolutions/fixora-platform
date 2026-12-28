import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, ME_ID, type Recorded } from './geography-stub';

/**
 * A real-shaped stand-in for the Customer & Identity staff routes the access screens call
 * (FIX-MGMT-012 D-9). It keeps state and answers with the contract's envelopes and codes, applying
 * the server's rules the screens depend on: the role catalog (`IDENTITY_ROLE_NOT_FOUND`, scope
 * `IDENTITY_ROLE_SCOPE_NOT_ALLOWED`), the one-person refusal of a staff role
 * (`IDENTITY_SECOND_PERSON_REQUIRED` on assign and revoke), the two-person rules of a proposal (the
 * proposer and the subject of an assignment may not approve it; the subject may not decline what they
 * did not propose), a second open proposal (`IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED`), the account
 * state machine (`IDENTITY_TRANSITION_NOT_ALLOWED` with `current_state`), the expected version
 * (`VERSION_CONFLICT`), the power-action rule (`AUTH_RECENT_SIGN_IN_REQUIRED` while `recentSignIn`
 * is false) and idempotency (a replay of the same key and body). `actor` stands for the signed-in
 * staff member: the stub cannot tell two sessions apart. It checks the bearer, the key of every
 * command, no key on a read, and the closed body fields; anything else is a violation a test asserts
 * is empty. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const AT = '2026-11-20T10:00:00.000Z';

export const ADMIN_B = '11111111-1111-4111-8111-11111111111b';
export const PERSON = '80000000-0000-4000-8000-000000000001';
export const SUSPENDED = '80000000-0000-4000-8000-000000000002';
export const AGENT = '80000000-0000-4000-8000-000000000003';
export const PERSON_EMAIL = 'person@example.test';
export const PERSON_PHONE = '+15125550100';

const KEYS = [
  'policy-version.read',
  'user.read',
  'user.find-by-email',
  'user.contact.reveal',
  'role-assignment.read',
  'role.assign',
  'role.revoke',
  'role-change.propose',
  'role-change.decide',
  'user.suspend',
  'user.reinstate',
  'user.close',
];

const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;

export const meAs = (userId: string, permissions: readonly string[] = KEYS): MeAnswer => ({
  status: 200,
  body: { data: { ...data, user_id: userId, permissions }, meta: {} },
});

export const ACCESS_ME = meAs(ME_ID);

/** Admitted to the shell, may read accounts, may change nothing. */
export const READ_ONLY_ACCESS_ME = meAs(ME_ID, ['policy-version.read', 'user.read']);

/** Admitted to the shell without `user.read`. */
export const NO_ACCESS_ME = meAs(ME_ID, ['policy-version.read']);

const CATALOG = [
  { role_key: 'contractor_admin', role_kind: 'partner', scope_type: 'organization' },
  { role_key: 'homeowner', role_kind: 'customer', scope_type: 'platform' },
  { role_key: 'ops_agent', role_kind: 'staff', scope_type: 'platform' },
  { role_key: 'platform_admin', role_kind: 'staff', scope_type: 'platform' },
];

interface StubUser {
  id: string;
  status: 'PENDING_VERIFICATION' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
  version: number;
  email: string;
}
interface StubAssignment {
  id: string;
  user_id: string;
  role_key: string;
  assigned_at: string;
  revoked_at: string | null;
}
interface StubRequest {
  id: string;
  kind: 'assign' | 'revoke';
  user_id: string;
  role_key: string;
  role_assignment_id: string | null;
  status: 'PROPOSED' | 'APPROVED' | 'DECLINED';
  proposed_by: string;
  proposed_at: string;
  decided_by: string | null;
  decided_at: string | null;
  version: number;
}

const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (payload: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data: payload, meta: { request_id: NIL, correlation_id: NIL } },
});

const FIELDS: Record<string, readonly string[]> = {
  assign: ['role_key', 'scope', 'reason'],
  revoke: ['reason'],
  propose: ['kind', 'user_id', 'role_key', 'role_assignment_id', 'reason'],
  approve: ['reason'],
  decline: ['reason'],
  suspend: ['expected_version', 'reason'],
  reinstate: ['expected_version', 'reason'],
  close: ['expected_version', 'reason'],
  reveal: ['reason'],
  lookup: ['email'],
};

const NOT_POWER = new Set(['decline']);

let next = 100;
const newId = (prefix: string): string =>
  `${prefix}-0000-4000-8000-${String(++next).padStart(12, '0')}`;

export class AccessStub {
  readonly users: StubUser[] = [
    { id: ME_ID, status: 'ACTIVE', version: 1, email: 'admin-a@example.test' },
    { id: ADMIN_B, status: 'ACTIVE', version: 1, email: 'admin-b@example.test' },
    { id: PERSON, status: 'ACTIVE', version: 2, email: PERSON_EMAIL },
    { id: SUSPENDED, status: 'SUSPENDED', version: 4, email: 'suspended@example.test' },
    { id: AGENT, status: 'ACTIVE', version: 1, email: 'agent@example.test' },
  ];
  readonly assignments: StubAssignment[] = [
    {
      id: newId('81000000'),
      user_id: ME_ID,
      role_key: 'platform_admin',
      assigned_at: AT,
      revoked_at: null,
    },
    {
      id: newId('81000000'),
      user_id: ADMIN_B,
      role_key: 'platform_admin',
      assigned_at: AT,
      revoked_at: null,
    },
    {
      id: newId('81000000'),
      user_id: PERSON,
      role_key: 'homeowner',
      assigned_at: AT,
      revoked_at: null,
    },
    {
      id: newId('81000000'),
      user_id: AGENT,
      role_key: 'ops_agent',
      assigned_at: AT,
      revoked_at: null,
    },
  ];
  readonly proposals: StubRequest[] = [];
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  /** False: every power action is refused without a recent sign-in. */
  recentSignIn = true;
  /** The signed-in staff member. */
  actor: string = ME_ID;
  /** The page size of `listUsers` (the server's is 50). */
  pageSize = 50;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  user(id: string): StubUser | undefined {
    return this.users.find((u) => u.id === id);
  }

  active(userId: string): StubAssignment[] {
    return this.assignments.filter((a) => a.user_id === userId && a.revoked_at === null);
  }

  private summary(u: StubUser) {
    return {
      user_id: u.id,
      status: u.status,
      status_changed_at: AT,
      created_at: AT,
      erased: false,
      version: u.version,
      role_assignments: this.active(u.id).map((a) => ({
        role_assignment_id: a.id,
        role_key: a.role_key,
        role_kind: kindOf(a.role_key),
        scope: { type: 'platform' },
        assigned_at: a.assigned_at,
      })),
    };
  }

  private requestDto(r: StubRequest) {
    const { id, ...rest } = r;
    return { role_change_request_id: id, ...rest, scope: { type: 'platform' } };
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path, query } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (method === 'GET') {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      return this.read(path, query);
    }
    const route = method === 'POST' ? routeOf(path) : undefined;
    if (route === undefined) {
      this.violations.push(`${method} ${path}: not a route of this screen`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const extra = Object.keys(body).filter((f) => !(FIELDS[route.kind] ?? []).includes(f));
    if (extra.length > 0) this.violations.push(`${method} ${path}: fields ${extra.join(',')}`);
    if (route.kind === 'lookup' || route.kind === 'reveal') {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      if (route.kind === 'lookup') {
        const email = body.email;
        return ok({
          users: this.users.filter((u) => u.email === email).map((u) => this.summary(u)),
        });
      }
      if (!this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
      if (typeof body.reason !== 'string' || body.reason.trim() === '') {
        return err(422, 'IDENTITY_REASON_REQUIRED');
      }
      const u = this.user(route.id);
      if (u === undefined) return err(404, 'IDENTITY_USER_NOT_FOUND');
      return ok({
        user_id: u.id,
        contact_addresses:
          u.id === PERSON
            ? [
                { channel: 'email', address: PERSON_EMAIL, state: 'VERIFIED', verified_at: AT },
                { channel: 'sms', address: PERSON_PHONE, state: 'UNVERIFIED', verified_at: null },
              ]
            : [],
      });
    }
    if (key === undefined || key === '') {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    // the power-action check runs before the command, so nothing is stored for the key
    if (!this.recentSignIn && !NOT_POWER.has(route.kind)) {
      return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    }
    const fingerprint = `${path} ${JSON.stringify(body)}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return { ...stored.answer, headers: { 'idempotency-replayed': 'true' } };
    }
    if (typeof body.reason !== 'string' || body.reason.trim() === '' || body.reason.length > 500) {
      return err(422, 'IDENTITY_REASON_REQUIRED');
    }
    const answer = this.apply(route, body);
    if (answer.status < 500) this.stored.set(key, { fingerprint, answer });
    return answer;
  };

  private read(path: string, query: Readonly<Record<string, string>>): ApiAnswer {
    if (path === '/api/v1/manage/roles') return ok({ roles: CATALOG });
    if (path === '/api/v1/manage/users') {
      const after = query.after;
      const list = this.users
        .filter((u) => query.status === undefined || u.status === query.status)
        .filter(
          (u) =>
            query.role_key === undefined ||
            this.active(u.id).some((a) => a.role_key === query.role_key),
        )
        .sort((a, b) => a.id.localeCompare(b.id))
        .filter((u) => after === undefined || u.id > after);
      const page = list.slice(0, this.pageSize);
      return ok({
        users: page.map((u) => this.summary(u)),
        next_after: list.length > this.pageSize ? (page[page.length - 1]?.id ?? null) : null,
      });
    }
    const one = /^\/api\/v1\/manage\/users\/([0-9a-f-]{36})$/.exec(path);
    if (one !== null) {
      const u = this.user(one[1] ?? '');
      return u === undefined ? err(404, 'IDENTITY_USER_NOT_FOUND') : ok(this.summary(u));
    }
    if (path === '/api/v1/manage/role-assignments') {
      if (query.include_revoked !== 'true')
        this.violations.push('history read without include_revoked');
      return ok({
        role_assignments: this.assignments
          .filter((a) => a.user_id === query.user_id)
          .map((a) => ({
            role_assignment_id: a.id,
            user_id: a.user_id,
            role_key: a.role_key,
            role_kind: kindOf(a.role_key),
            scope: { type: 'platform' },
            assigned_at: a.assigned_at,
            revoked_at: a.revoked_at,
          })),
        next_after: null,
      });
    }
    if (path === '/api/v1/manage/role-change-requests') {
      return ok({
        role_change_requests: this.proposals
          .filter((r) => query.status === undefined || r.status === query.status)
          .map((r) => this.requestDto(r)),
        next_after: null,
      });
    }
    this.violations.push(`GET ${path}: not a route of this screen`);
    return err(404, 'API_ROUTE_NOT_FOUND');
  }

  private assign(userId: string, roleKey: string): StubAssignment {
    const made = {
      id: newId('81000000'),
      user_id: userId,
      role_key: roleKey,
      assigned_at: new Date().toISOString(),
      revoked_at: null,
    };
    this.assignments.push(made);
    return made;
  }

  private apply(route: { kind: string; id: string }, body: Record<string, unknown>): ApiAnswer {
    const now = new Date().toISOString();
    switch (route.kind) {
      case 'assign': {
        const u = this.user(route.id);
        if (u === undefined) return err(404, 'IDENTITY_USER_NOT_FOUND');
        const role = CATALOG.find((r) => r.role_key === body.role_key);
        if (role === undefined) return err(422, 'IDENTITY_ROLE_NOT_FOUND');
        const scope = body.scope as { type?: unknown } | undefined;
        if (scope?.type !== role.scope_type) return err(422, 'IDENTITY_ROLE_SCOPE_NOT_ALLOWED');
        if (role.role_kind === 'staff') return err(409, 'IDENTITY_SECOND_PERSON_REQUIRED');
        if (u.status === 'CLOSED') {
          return err(422, 'IDENTITY_ACCOUNT_RESTRICTED', {
            operation: 'AssignRole',
            account_status: u.status,
          });
        }
        // the server refuses a role already held (FIX-ID-003, already in that state)
        if (this.active(u.id).some((a) => a.role_key === role.role_key)) {
          return err(409, 'IDENTITY_TRANSITION_NOT_ALLOWED');
        }
        const made = this.assign(u.id, role.role_key);
        return ok(
          {
            role_assignment_id: made.id,
            user_id: u.id,
            role_key: role.role_key,
            scope: { type: 'platform' },
          },
          201,
        );
      }
      case 'revoke': {
        const a = this.assignments.find((x) => x.id === route.id);
        if (a?.revoked_at !== null) return err(409, 'IDENTITY_TRANSITION_NOT_ALLOWED');
        if (kindOf(a.role_key) === 'staff') return err(409, 'IDENTITY_SECOND_PERSON_REQUIRED');
        a.revoked_at ??= now;
        return ok({ role_assignment_id: a.id, state: 'revoked' });
      }
      case 'propose': {
        let made: StubRequest;
        if (body.kind === 'assign') {
          if (kindOf(String(body.role_key)) !== 'staff' || typeof body.user_id !== 'string') {
            return err(400, 'IDENTITY_REQUEST_INVALID', { fields: ['role_key'] });
          }
          made = {
            id: newId('82000000'),
            kind: 'assign',
            user_id: body.user_id,
            role_key: String(body.role_key),
            role_assignment_id: null,
            status: 'PROPOSED',
            proposed_by: this.actor,
            proposed_at: now,
            decided_by: null,
            decided_at: null,
            version: 1,
          };
        } else {
          const a = this.assignments.find(
            (x) => x.id === body.role_assignment_id && x.revoked_at === null,
          );
          if (a === undefined) return err(409, 'IDENTITY_TRANSITION_NOT_ALLOWED');
          made = {
            id: newId('82000000'),
            kind: 'revoke',
            user_id: a.user_id,
            role_key: a.role_key,
            role_assignment_id: a.id,
            status: 'PROPOSED',
            proposed_by: this.actor,
            proposed_at: now,
            decided_by: null,
            decided_at: null,
            version: 1,
          };
        }
        const same = this.proposals.some(
          (r) =>
            r.status === 'PROPOSED' &&
            r.kind === made.kind &&
            r.user_id === made.user_id &&
            r.role_key === made.role_key,
        );
        if (same) return err(409, 'IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED');
        this.proposals.push(made);
        return ok(this.requestDto(made), 201);
      }
      case 'approve':
      case 'decline': {
        const r = this.proposals.find((x) => x.id === route.id);
        if (r === undefined) return err(404, 'IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND');
        if (r.status !== 'PROPOSED') return err(409, 'IDENTITY_TRANSITION_NOT_ALLOWED');
        if (route.kind === 'approve') {
          if (r.proposed_by === this.actor || (r.kind === 'assign' && r.user_id === this.actor)) {
            return err(409, 'IDENTITY_SECOND_PERSON_REQUIRED');
          }
          if (r.kind === 'assign' && this.user(r.user_id)?.status === 'CLOSED') {
            return err(422, 'IDENTITY_ACCOUNT_RESTRICTED', {
              operation: 'AssignRole',
              account_status: 'CLOSED',
            });
          }
          if (r.kind === 'assign') {
            r.role_assignment_id = this.assign(r.user_id, r.role_key).id;
          } else {
            const a = this.assignments.find((x) => x.id === r.role_assignment_id);
            if (a !== undefined) a.revoked_at ??= now;
          }
          r.status = 'APPROVED';
        } else {
          if (r.user_id === this.actor && r.proposed_by !== this.actor) {
            return err(409, 'IDENTITY_SECOND_PERSON_REQUIRED');
          }
          r.status = 'DECLINED';
        }
        r.decided_by = this.actor;
        r.decided_at = now;
        r.version += 1;
        return ok(this.requestDto(r));
      }
      default: {
        const u = this.user(route.id);
        if (u === undefined) return err(404, 'IDENTITY_USER_NOT_FOUND');
        if (body.expected_version !== u.version) {
          return err(409, 'VERSION_CONFLICT', { current_version: u.version });
        }
        const from: Record<string, readonly string[]> = {
          suspend: ['ACTIVE'],
          reinstate: ['SUSPENDED'],
          close: ['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED'],
        };
        if (!(from[route.kind] ?? []).includes(u.status)) {
          return err(409, 'IDENTITY_TRANSITION_NOT_ALLOWED', {
            machine: 'account',
            operation: route.kind,
            current_state: u.status,
          });
        }
        u.status =
          route.kind === 'suspend' ? 'SUSPENDED' : route.kind === 'reinstate' ? 'ACTIVE' : 'CLOSED';
        u.version += 1;
        if (route.kind === 'close') {
          // closure ends organization-scope roles only; this catalog's platform roles stay on record
          return ok({
            user_id: u.id,
            account_status: u.status,
            version: u.version,
            ended_memberships: [],
            promotions: [],
            ended_organization_memberships: [],
          });
        }
        return ok({ user_id: u.id, account_status: u.status, version: u.version });
      }
    }
  }
}

function kindOf(roleKey: string): string {
  return CATALOG.find((r) => r.role_key === roleKey)?.role_kind ?? 'unknown';
}

function routeOf(path: string): { kind: string; id: string } | undefined {
  if (path === '/api/v1/manage/user-lookups/email') return { kind: 'lookup', id: '' };
  if (path === '/api/v1/manage/role-change-requests') return { kind: 'propose', id: '' };
  const user =
    /^\/api\/v1\/manage\/users\/([0-9a-f-]{36})\/(suspend|reinstate|close|role-assignments|contact-details\/reveal)$/.exec(
      path,
    );
  if (user !== null) {
    const verb = user[2] ?? '';
    const kind =
      verb === 'role-assignments' ? 'assign' : verb === 'contact-details/reveal' ? 'reveal' : verb;
    return { kind, id: user[1] ?? '' };
  }
  const revoke = /^\/api\/v1\/manage\/role-assignments\/([0-9a-f-]{36})\/revoke$/.exec(path);
  if (revoke !== null) return { kind: 'revoke', id: revoke[1] ?? '' };
  const decide =
    /^\/api\/v1\/manage\/role-change-requests\/([0-9a-f-]{36})\/(approve|decline)$/.exec(path);
  if (decide !== null) return { kind: decide[2] ?? '', id: decide[1] ?? '' };
  return undefined;
}
