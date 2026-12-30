import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, ME_ID, type Recorded } from './geography-stub';

/**
 * A stand-in for the business setting staff routes (FIX-MGMT-008 Part 2): it keeps state, answers with
 * the contract's envelopes and codes and applies the server's rules the page depends on. `actor` is the
 * signed-in staff member. What else the page sends is a violation a test asserts is empty. Rule R-1:
 * stubs only.
 */
const NIL = '00000000-0000-4000-8000-000000000000';
export const ADMIN_B = '11111111-1111-4111-8111-11111111111b';
const KEYS = [
  'policy-version.read',
  'business-setting.read',
  'business-setting.draft',
  'business-setting.decide',
];
const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;
export const configMe = (userId = ME_ID, permissions: readonly string[] = KEYS): MeAnswer => ({
  status: 200,
  body: { data: { ...data, user_id: userId, permissions }, meta: {} },
});
export const CONFIG_ME = configMe();
export const NO_CONFIG_ME = configMe(ME_ID, ['policy-version.read']);

const ok = (answer: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data: answer, meta: { request_id: NIL, correlation_id: NIL } },
});
const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'x', retryable: false, details, request_id: NIL, correlation_id: NIL },
  },
});

interface Contact {
  phone: string;
  email: string;
  hours: string;
  placeholder: boolean;
}
interface Change {
  business_setting_change_id: string;
  setting_key: string;
  kind: string;
  base_version: number;
  value: Contact;
  restores_version: number | null;
  status: string;
  drafted_by: string;
  drafted_at: string;
  approved_by: string | null;
  approved_at: string | null;
  applied_version: number | null;
  version: number;
}

const NEXT: Readonly<Record<string, readonly [string, string]>> = {
  validate: ['DRAFT', 'VALIDATED'],
  approve: ['VALIDATED', 'APPROVED'],
  activate: ['APPROVED', 'ACTIVATED'],
};

export class ConfigStub {
  readonly versions: { value: Contact; since: string }[] = [];
  readonly changes: Change[] = [];
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  /** False in Production. */
  examplesAccepted = true;
  recentSignIn = true;
  actor: string = ME_ID;

  open(): Change | undefined {
    return this.changes.find((c) => ['DRAFT', 'VALIDATED', 'APPROVED'].includes(c.status));
  }

  private stored(version: number) {
    const found = this.versions[version - 1];
    return found === undefined ? null : { version, value: found.value, in_use_since: found.since };
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (method === 'GET' && path === '/api/v1/manage/business-settings') {
      const open = this.open();
      return ok({
        business_settings: [
          {
            setting_key: 'SUPPORT_CONTACT',
            description: 'x',
            current: this.stored(this.versions.length),
            previous: this.stored(this.versions.length - 1),
            open_changes: open === undefined ? [] : [open],
            placeholders_permitted: this.examplesAccepted,
          },
        ],
      });
    }
    const match =
      /^\/api\/v1\/manage\/business-settings\/SUPPORT_CONTACT\/changes(?:\/([0-9a-f-]{36})\/(validate|approve|activate|decline))?$/.exec(
        path,
      );
    if (method !== 'POST' || match === null) {
      this.violations.push(`${method} ${path}: not a route of this page`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    if (key === undefined) this.violations.push(`${method} ${path}: no Idempotency-Key`);
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (typeof body.reason !== 'string' || body.reason.trim() === '')
      return err(422, 'BUSINESS_SETTING_REASON_REQUIRED');
    const [, id, step] = match;
    return id === undefined || step === undefined ? this.draft(body) : this.step(id, step, body);
  };

  private draft(body: Record<string, unknown>): ApiAnswer {
    const current = this.versions.length;
    if (this.open() !== undefined) return err(409, 'BUSINESS_SETTING_CHANGE_ALREADY_OPEN');
    if ((body.expected_version ?? 0) !== current)
      return err(409, 'VERSION_CONFLICT', { current_version: current });
    const back = body.kind === 'rollback';
    const earlier = back ? this.versions[current - 2]?.value : undefined;
    const change: Change = {
      business_setting_change_id: `90000000-0000-4000-8000-${String(this.changes.length + 1).padStart(12, '0')}`,
      setting_key: 'SUPPORT_CONTACT',
      kind: back ? 'rollback' : 'change',
      base_version: current,
      value: earlier ?? (body.value as Contact),
      restores_version: back ? current - 1 : null,
      status: 'DRAFT',
      drafted_by: this.actor,
      drafted_at: '2026-12-29T09:00:00.000Z',
      approved_by: null,
      approved_at: null,
      applied_version: null,
      version: 1,
    };
    this.changes.push(change);
    return ok(change, 201);
  }

  private step(id: string, step: string, body: Record<string, unknown>): ApiAnswer {
    const change = this.changes.find((c) => c.business_setting_change_id === id);
    if (change === undefined) return err(404, 'BUSINESS_SETTING_CHANGE_NOT_FOUND');
    if (!this.recentSignIn && (step === 'approve' || step === 'activate'))
      return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    if (body.expected_version !== change.version)
      return err(409, 'VERSION_CONFLICT', { current_version: change.version });
    const [from, to] = NEXT[step] ?? [change.status, 'DECLINED'];
    if (change.status !== from) return err(409, 'BUSINESS_SETTING_TRANSITION_NOT_ALLOWED');
    if (step === 'approve' && change.drafted_by === this.actor)
      return err(409, 'BUSINESS_SETTING_SECOND_PERSON_REQUIRED');
    change.status = to;
    change.version += 1;
    if (step === 'approve') change.approved_by = this.actor;
    if (step === 'activate') {
      this.versions.push({ value: change.value, since: '2026-12-29T10:00:00.000Z' });
      change.applied_version = this.versions.length;
    }
    return ok(change);
  }
}
