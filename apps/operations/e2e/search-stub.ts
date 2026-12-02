import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';

/**
 * A real-shaped stand-in for `searchOperationalEntities` (FIX-OPSW-003): the server's key rule (a
 * uuid is an identifier, an exact email an email, anything else refused), the email permission by
 * the `emailAllowed` switch, and the contract's envelope. It records every call; any other route, a
 * query string or a body other than `{ query }` is a violation a test asserts is empty. It proves
 * this app against the contract; it does not prove the server.
 */

export const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const NIL = '00000000-0000-4000-8000-000000000000';
export const CASE_ID = '00000801-0000-4000-8000-000000000000';
export const WO_ID = '00000501-0000-4000-8000-000000000000';
export const SR_ID = '00000301-0000-4000-8000-000000000000';
export const USER_ID = '00000101-0000-4000-8000-000000000000';
export const EMAIL = 'needle.person@example.test';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDRESS = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

export const meWith = (permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ADMIN_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: ['diagnostic.review.read', ...permissions],
    },
    meta: {},
  },
});

const ok = (data: unknown): ApiAnswer => ({
  status: 200,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
});
export const err = (status: number, code: string, details: object = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});

export class SearchStub {
  readonly requests: { readonly method: string; readonly path: string; readonly body: unknown }[] =
    [];
  readonly violations: string[] = [];
  emailAllowed = true;
  failNext: ApiAnswer | undefined;

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path, query, body } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/diagnostic-reviews') return undefined;
    this.requests.push({ method, path, body });
    if (method !== 'POST' || path !== '/api/v1/manage/ops/search') {
      this.violations.push(`${method} ${path}: not the search`);
      return err(405, 'NOT_ALLOWED');
    }
    if (Object.keys(query).length > 0) this.violations.push(`${path}: a query string`);
    if (request.headers['idempotency-key'] !== undefined) {
      this.violations.push(`${path}: an idempotency key on a read`);
    }
    const record = body as Record<string, unknown> | null;
    if (
      record === null ||
      typeof record !== 'object' ||
      Object.keys(record).join() !== 'query' ||
      typeof record.query !== 'string'
    ) {
      this.violations.push(`${path}: body ${JSON.stringify(body)}`);
      return err(400, 'OPERATIONS_REQUEST_INVALID', { fields: ['body'] });
    }
    if (this.failNext !== undefined) {
      const answer = this.failNext;
      this.failNext = undefined;
      return answer;
    }
    const text = record.query.trim();
    if (UUID.test(text)) {
      const id = text.toLowerCase();
      if (id === CASE_ID) {
        return ok({
          key: 'identifier',
          results: [{ kind: 'OPS_CASE', id, status: 'OPEN', service_request_id: null }],
        });
      }
      if (id === WO_ID) {
        return ok({
          key: 'identifier',
          results: [
            { kind: 'WORK_ORDER', id, status: 'IN_PROGRESS', service_request_id: SR_ID },
            { kind: 'PAYMENT', id, status: 'AUTHORIZED', service_request_id: null },
          ],
        });
      }
      return ok({ key: 'identifier', results: [] });
    }
    if (ADDRESS.test(text)) {
      if (!this.emailAllowed) {
        return err(400, 'OPERATIONS_SEARCH_KEY_REFUSED', { key: 'email_not_permitted' });
      }
      return ok({
        key: 'email',
        results:
          text === EMAIL
            ? [{ kind: 'CUSTOMER', id: USER_ID, status: 'ACTIVE', service_request_id: null }]
            : [],
      });
    }
    return err(400, 'OPERATIONS_SEARCH_KEY_REFUSED', { key: 'unsupported' });
  };
}
