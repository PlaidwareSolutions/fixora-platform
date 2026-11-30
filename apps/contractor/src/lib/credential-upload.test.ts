import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { isExpiredAnswer } from './commands';
import { uploadEvidence } from './credential-upload';
import { scriptedProvider } from './test-services';
import type { Transport } from './uploader';

/**
 * G-CMD-RETRY-PERSON-1 review MAJOR 1 (contractor): one document upload is one action, bound once to
 * the person who chose the file, on the real session controller.
 */
const CREDENTIAL = '77777777-7777-4777-8777-777777777777';
const good = <T>(data: T): ApiResult<T> => ({ ok: true, data, replayed: false }) as ApiResult<T>;
const expired: ApiResult<never> = {
  ok: false,
  failure: {
    kind: 'api',
    status: 401,
    code: 'AUTH_CREDENTIAL_EXPIRED',
    message: 'm',
    retryable: false,
    details: {},
    correlationId: '66666666-6666-4666-8666-666666666666',
  } satisfies ApiFailure,
};

async function world(changeDuringPut: boolean) {
  let person = 'person-a';
  const session = createSessionController({
    provider: scriptedProvider({ subject: () => person }),
  });
  await session.restore();
  const sent: string[] = [];
  const api = {
    call: (operation: string) => {
      sent.push(operation);
      return Promise.resolve(
        operation === 'requestCredentialEvidenceUpload'
          ? good({
              evidence_id: 'e-1',
              upload_url: 'https://storage.example.test/e-1',
              method: 'PUT',
              required_headers: {},
              expires_at: new Date(2_000_000_000_000).toISOString(),
            })
          : good({}),
      );
    },
  };
  const transport: Transport = async () => {
    if (changeDuringPut) {
      // another call's renewal names someone else while the file is being sent
      person = 'person-b';
      await session.withRenewal(() => Promise.resolve(expired), isExpiredAnswer);
    }
    return { status: 200 };
  };
  return { session, sent, deps: { api: api as never, session, transport, now: () => 1_000_000 } };
}

describe('uploadEvidence: the request and the confirm go out for one person', () => {
  it('the person changes during the PUT: the confirm is NOT sent, the action is gone', async () => {
    const w = await world(true);
    const result = await uploadEvidence(
      w.deps,
      CREDENTIAL,
      new Blob(['pdf'], { type: 'application/pdf' }),
    );
    expect(result).toEqual({ kind: 'gone' });
    expect(w.sent).toEqual(['requestCredentialEvidenceUpload']);
    expect(w.session.getState()).toMatchObject({ status: 'signed_in', epoch: 1 });
  });

  it('the same person throughout: request, PUT, confirm, received', async () => {
    const w = await world(false);
    const result = await uploadEvidence(
      w.deps,
      CREDENTIAL,
      new Blob(['pdf'], { type: 'application/pdf' }),
    );
    expect(result).toEqual({ kind: 'received' });
    expect(w.sent).toEqual(['requestCredentialEvidenceUpload', 'confirmCredentialEvidenceUpload']);
  });
});

describe('the command hook binds once per mount (source scan)', () => {
  it('useCommand sends on the mount binding and drops an aborted intent', () => {
    const source = readFileSync(resolve(__dirname, './use-server.ts'), 'utf8');
    expect(source).toContain('const [owner] = useState(() => session.bind());');
    expect(source).toMatch(/submitCommand\(\{\s*session: owner,/);
    expect(source).toContain("result.ok || result.state === 'aborted' ? undefined : result.intent");
  });
});
