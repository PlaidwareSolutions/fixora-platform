import { readAuditEvents } from '@fixora/platform-audit/testing';
import { createPrivacyExportStorage } from '@fixora/platform-storage';
import { createMemoryObjectBytesStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-ID-006 Part C through the real pipeline, the real PostgreSQL and the real Customer & Identity
 * authoriser (founder round 15): the request and the download link behind a sign-in within 15
 * minutes, the requester's own export only, the closed account's access, the unavailable state when
 * no storage is composed, and no link in any audit row. Every response is checked against
 * `contracts/api/openapi.yaml` by `call`.
 */
const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SESSIONS = {
  stale: {
    authenticatedAt: minutesAgo(16),
    factors: ['email_code'],
    emailVerified: false,
    sessionStartedAt: minutesAgo(16),
  },
} as const;

interface Person {
  readonly principal: Principal;
  readonly userId: string;
  readonly version: number;
}

describe('FIX-ID-006 Part C data export through the API', () => {
  let api: IdentityApi | undefined;
  const store = createMemoryObjectBytesStore();
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => a().database.transaction(async (tx) => [...(await tx.query<Row>(text, params)).rows]);
  const call = (
    operationId: string,
    method: 'GET' | 'POST',
    path: string,
    principal: Principal,
  ): Promise<CallResult> => a().call({ operationId, method, path, principal });
  const request = (p: Principal) => call('requestDataExport', 'POST', '/api/v1/me/data-export', p);
  const status = (p: Principal) =>
    call('getPrivacyExportStatus', 'GET', '/api/v1/me/data-export', p);
  const link = (p: Principal) =>
    call('issueExportDownloadLink', 'POST', '/api/v1/me/data-export/download-link', p);
  /** What the preparation job leaves: PREPARING then READY with a bundle object (the job is proved elsewhere). */
  const makeReady = async (userId: string): Promise<string> => {
    const [row] = await sql<{ id: string }>(
      'SELECT id FROM identity.export_requests WHERE user_id = $1',
      [userId],
    );
    const id = row?.id ?? '';
    await sql("UPDATE identity.export_requests SET state = 'PREPARING' WHERE id = $1", [id]);
    await createPrivacyExportStorage(store).write(
      id,
      'bundle.zip',
      { bytes: new Uint8Array([1, 2, 3]), contentType: 'application/zip' },
      { correlationId: id, cancellation: new AbortController().signal },
    );
    await sql(
      "UPDATE identity.export_requests SET state = 'READY', ready_at = now(), bundle_bytes = 3 WHERE id = $1",
      [id],
    );
    return id;
  };

  describe('with export storage composed', () => {
    beforeAll(async () => {
      api = await startIdentityApi({
        sessions: SESSIONS,
        privacyExport: {
          storage: createPrivacyExportStorage(store),
          storageTimeoutMs: 5_000,
          downloadLinkSeconds: 300,
          failAfterMs: 24 * 3_600_000,
          readyWindowMs: 7 * 24 * 3_600_000,
        },
      });
      a().authorizer.useReal();
    });
    afterAll(async () => {
      await api?.close();
    });

    test('AC-02: a stale sign-in is refused for the request and for the download link, and nothing changes', async () => {
      const user: Person = await activeUser(a());
      const stale = sessionAs(user.principal, 'stale');
      const refusedRequest = await request(stale);
      expect([refusedRequest.status, refusedRequest.code]).toEqual([
        401,
        'AUTH_RECENT_SIGN_IN_REQUIRED',
      ]);
      expect(
        await sql('SELECT 1 FROM identity.export_requests WHERE user_id = $1', [user.userId]),
      ).toEqual([]);
      const refusedLink = await link(stale);
      expect([refusedLink.status, refusedLink.code]).toEqual([401, 'AUTH_RECENT_SIGN_IN_REQUIRED']);
      // the status read does not need a recent sign-in
      expect((await status(stale)).status).toBe(200);
    });

    test('AC-04, AC-05, AC-08, AC-09: request, repeat, ready, download for the requester only, never a link in the audit', async () => {
      const user: Person = await activeUser(a());
      const stranger: Person = await activeUser(a());
      expect((await status(user.principal)).data.request).toBeNull();
      const first = await request(user.principal);
      expect([first.status, first.data.state]).toEqual([201, 'REQUESTED']);
      const again = await request(user.principal);
      expect([again.status, again.data.export_id]).toEqual([200, first.data.export_id]);
      // nothing to download until it is ready; another user sees nothing
      expect((await link(user.principal)).code).toBe('IDENTITY_EXPORT_NOT_FOUND');
      expect((await status(stranger.principal)).data.request).toBeNull();
      expect((await link(stranger.principal)).status).toBe(404);
      const id = await makeReady(user.userId);
      const ready = await status(user.principal);
      expect(ready.data.request).toMatchObject({ export_id: id, state: 'READY' });
      expect(JSON.stringify(ready.body)).not.toMatch(/exports\/|bundle/);
      const download = await link(user.principal);
      expect(download.status).toBe(200);
      expect(String(download.data.download_url)).toContain('memory://');
      expect(store.issued().at(-1)).toMatchObject({ method: 'GET' });
      expect((await link(stranger.principal)).code).toBe('IDENTITY_EXPORT_NOT_FOUND');
      const audit = await readAuditEvents(a().database, { actorId: user.userId });
      expect(
        audit.filter((row) => row.action.startsWith('identity.export')).map((row) => row.action),
      ).toEqual(['identity.export.request', 'identity.export.download_link']);
      expect(JSON.stringify(audit)).not.toContain('memory://');
    });

    test('a closed account holder can still ask for and read the state of a copy; an erased principal reaches nothing', async () => {
      const user: Person = await activeUser(a());
      const closed = await a().call({
        operationId: 'closeOwnAccount',
        method: 'POST',
        path: '/api/v1/me/close',
        principal: user.principal,
        body: { expected_version: user.version },
      });
      expect(closed.status).toBe(200);
      expect((await request(user.principal)).status).toBe(201);
      expect((await status(user.principal)).data.request).toMatchObject({ state: 'REQUESTED' });
      // erase this user: the principal then resolves as unmapped
      for (const text of [
        'DELETE FROM identity.auth_identity_references WHERE user_id = $1',
        'DELETE FROM identity.communication_preferences WHERE user_id = $1',
        'DELETE FROM identity.user_profiles WHERE user_id = $1',
        'UPDATE identity.users SET erased_at = now(), updated_at = now(), version = version + 1 WHERE id = $1',
      ]) {
        await sql(text, [user.userId]);
      }
      for (const [op, method, path] of [
        ['getPrivacyExportStatus', 'GET', '/api/v1/me/data-export'],
        ['requestDataExport', 'POST', '/api/v1/me/data-export'],
        ['issueExportDownloadLink', 'POST', '/api/v1/me/data-export/download-link'],
      ] as const) {
        const answered = await call(op, method, path, user.principal);
        expect([op, answered.status, answered.code]).toEqual([op, 403, 'API_ACTOR_NOT_REGISTERED']);
      }
    });
  });

  describe('without export storage (the production default)', () => {
    beforeAll(async () => {
      api = await startIdentityApi({ sessions: SESSIONS });
      a().authorizer.useReal();
    });
    afterAll(async () => {
      await api?.close();
    });

    test('FAIL CLOSED: the request and the link answer 503 IDENTITY_EXPORT_UNAVAILABLE and write nothing', async () => {
      const user: Person = await activeUser(a());
      const refused = await request(user.principal);
      expect([refused.status, refused.code]).toEqual([503, 'IDENTITY_EXPORT_UNAVAILABLE']);
      expect((await link(user.principal)).code).toBe('IDENTITY_EXPORT_UNAVAILABLE');
      expect(
        await sql('SELECT 1 FROM identity.export_requests WHERE user_id = $1', [user.userId]),
      ).toEqual([]);
      expect((await status(user.principal)).data.request).toBeNull();
    });
  });
});
