import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { isExpiredAnswer } from './commands';
import { type EvidenceUpload, type UploadAttempt, uploadEvidence } from './credential-upload';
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

describe('uploadEvidence: a photo of a document', () => {
  const marker = (code: number, ...body: number[]) => [0xff, code, 0, body.length + 2, ...body];
  const PICTURE = [
    ...marker(0xc0, 8, 0, 20, 0, 40, 1, 1, 0x11, 0),
    ...marker(0xda, 1, 1, 0, 0, 63, 0),
    5,
    0xff,
    0xd9,
  ];
  const sending = async (file: Blob) => {
    const w = await world(false);
    const bodies: Blob[] = [];
    const transport: Transport = (request) => {
      bodies.push(request.body);
      return Promise.resolve({ status: 200 });
    };
    const result = await uploadEvidence({ ...w.deps, transport }, CREDENTIAL, file);
    return { result, bodies, sent: w.sent };
  };

  it('goes out without what the phone wrote beside the picture', async () => {
    const note = marker(0xe1, ...new TextEncoder().encode('Exif PLACE'));
    const photo = new Blob([Uint8Array.from([0xff, 0xd8, ...note, ...PICTURE])], {
      type: 'image/jpeg',
    });
    const { result, bodies } = await sending(photo);
    expect(result).toEqual({ kind: 'received' });
    expect(new Uint8Array((await bodies[0]?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(
      Uint8Array.from([0xff, 0xd8, ...PICTURE]),
    );
  });

  it('is not sent at all when that cannot be taken out; a PDF goes as it is', async () => {
    const odd = await sending(new Blob(['not a picture'], { type: 'image/heic' }));
    expect(odd).toEqual({ result: { kind: 'not_clean' }, bodies: [], sent: [] });
    const pdf = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
    expect((await sending(pdf)).bodies).toEqual([pdf]);
  });
});

/** A server that behaves like the Supply evidence commands: a key is answered once and then replayed. */
async function server(script: {
  /** The answer of the n-th confirm that the server carried out is lost or unreadable. */
  readonly confirm?: (n: number) => ApiFailure | undefined;
  readonly request?: (n: number) => ApiFailure | undefined;
  /** What became of the n-th send of the file; `lost`: it arrived, and the answer did not. */
  readonly put?: (n: number) => 'ok' | 'lost' | 'never';
}) {
  const session = createSessionController({
    provider: scriptedProvider({ subject: () => 'person-a' }),
  });
  await session.restore();
  const records: { id: string; stored: boolean; verified: boolean; ends: number }[] = [];
  const answers = new Map<string, unknown>();
  const sent: { readonly operation: string; readonly key: string }[] = [];
  let clock = 1_000_000;
  let puts = 0;
  const count = { request: 0, confirm: 0 };
  const recordOf = (id: string) => records.find((row) => row.id === id);
  const api = {
    call: (
      operation: string,
      input: { readonly idempotencyKey: string; readonly params: { readonly evidenceId?: string } },
    ): Promise<ApiResult<unknown>> => {
      sent.push({ operation, key: input.idempotencyKey });
      const isRequest = operation === 'requestCredentialEvidenceUpload';
      if (!answers.has(input.idempotencyKey)) {
        if (isRequest) {
          const id = `e-${String(records.length + 1)}`;
          records.push({ id, stored: false, verified: false, ends: clock + 900_000 });
          answers.set(input.idempotencyKey, {
            evidence_id: id,
            upload_url: `https://storage.example.test/${id}`,
            method: 'PUT',
            required_headers: {},
            expires_at: new Date(clock + 900_000).toISOString(),
          });
        } else {
          const record = recordOf(input.params.evidenceId ?? '');
          if (record?.stored !== true) {
            return Promise.resolve({
              ok: false,
              failure: apiFailure(409, 'SUPPLY_EVIDENCE_NOT_UPLOADED'),
            });
          }
          record.verified = true;
          answers.set(input.idempotencyKey, { verified: true });
        }
      }
      const step = isRequest ? 'request' : 'confirm';
      count[step] += 1;
      const lost = script[step]?.(count[step]);
      return Promise.resolve(
        lost === undefined ? good(answers.get(input.idempotencyKey)) : { ok: false, failure: lost },
      );
    },
  };
  const transport: Transport = ({ url }) => {
    puts += 1;
    const record = recordOf(url.split('/').at(-1) ?? '');
    const became = script.put?.(puts) ?? 'ok';
    if (record?.stored === true) return Promise.resolve({ status: 412 });
    if (record !== undefined && became !== 'never') record.stored = true;
    return became === 'ok'
      ? Promise.resolve({ status: 200 })
      : Promise.reject(new Error('upload failed'));
  };
  return {
    sent,
    records,
    puts: () => puts,
    later: (ms: number) => {
      clock += ms;
    },
    deps: {
      api: api as never,
      session,
      transport,
      now: () => clock,
      sleep: () => Promise.resolve(),
    },
  };
}

const apiFailure = (status: number, code: string): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'm',
  retryable: false,
  details: {},
  correlationId: 'ref-1',
});
const UNREADABLE: ApiFailure = { kind: 'malformed', status: 200, correlationId: 'ref-1' };
const PDF = () =>
  new File(['pdf'], 'license.pdf', { type: 'application/pdf', lastModified: 1_700_000_000_000 });
const keysOf = (sent: readonly { operation: string; key: string }[], operation: string) =>
  new Set(sent.filter((call) => call.operation === operation).map((call) => call.key));
const attemptOf = (result: EvidenceUpload): UploadAttempt => {
  if (!('attempt' in result)) throw new Error('no attempt kept');
  return result.attempt;
};

describe('uploadEvidence: one document never becomes two records', () => {
  it.each([
    ['an answer that cannot be read', UNREADABLE],
    ['no answer', { kind: 'timeout', correlationId: 'ref-1' } as const],
    ['a lost connection', { kind: 'network', correlationId: 'ref-1' } as const],
    ['a server error', apiFailure(500, 'INTERNAL_UNEXPECTED')],
  ])(
    'the confirm ends with %s: not confirmed; the same file asks again with its key',
    async (_name, lost) => {
      // every attempt of the first run is lost, retries included
      const w = await server({ confirm: (n) => (n <= 3 ? lost : undefined) });
      let result = await uploadEvidence(w.deps, CREDENTIAL, PDF());
      let runs = 1;
      while (result.kind === 'unconfirmed' && runs < 6) {
        runs += 1;
        // the person chooses the same file again: another File object
        result = await uploadEvidence(w.deps, CREDENTIAL, PDF(), attemptOf(result));
      }
      expect(runs).toBeGreaterThan(1);
      expect(result).toEqual({ kind: 'received' });
      expect(w.records).toEqual([expect.objectContaining({ id: 'e-1', verified: true })]);
      expect(w.puts()).toBe(1);
      expect(keysOf(w.sent, 'requestCredentialEvidenceUpload').size).toBe(1);
      expect(keysOf(w.sent, 'confirmCredentialEvidenceUpload').size).toBe(1);
    },
  );

  it('the answer to the request is lost: asked again with its key, one record', async () => {
    const w = await server({ request: (n) => (n === 1 ? UNREADABLE : undefined) });
    const first = await uploadEvidence(w.deps, CREDENTIAL, PDF());
    expect(first.kind).toBe('unconfirmed');
    expect(await uploadEvidence(w.deps, CREDENTIAL, PDF(), attemptOf(first))).toEqual({
      kind: 'received',
    });
    expect(w.records).toHaveLength(1);
    expect(keysOf(w.sent, 'requestCredentialEvidenceUpload').size).toBe(1);
  });

  it('the connection breaks while the file is sent: the server says whether it arrived', async () => {
    const arrived = await server({ put: (n) => (n === 1 ? 'lost' : 'ok') });
    const first = await uploadEvidence(arrived.deps, CREDENTIAL, PDF());
    expect(first).toMatchObject({ kind: 'not_stored', expired: false });
    expect(await uploadEvidence(arrived.deps, CREDENTIAL, PDF(), attemptOf(first))).toEqual({
      kind: 'received',
    });
    expect([arrived.records.length, arrived.puts()]).toEqual([1, 1]);

    const missing = await server({ put: (n) => (n === 1 ? 'never' : 'ok') });
    const second = await uploadEvidence(missing.deps, CREDENTIAL, PDF());
    expect(await uploadEvidence(missing.deps, CREDENTIAL, PDF(), attemptOf(second))).toEqual({
      kind: 'received',
    });
    expect([missing.records.length, missing.puts()]).toEqual([1, 2]);
  });

  it('nothing arrived and the first link has ended: one new record, and only one is received', async () => {
    const w = await server({ put: (n) => (n === 1 ? 'never' : 'ok') });
    const first = await uploadEvidence(w.deps, CREDENTIAL, PDF());
    w.later(1_000_000);
    expect(await uploadEvidence(w.deps, CREDENTIAL, PDF(), attemptOf(first))).toEqual({
      kind: 'received',
    });
    expect(w.records.map((row) => row.verified)).toEqual([false, true]);
  });

  it('another file is another document, with its own key', async () => {
    const w = await server({ confirm: (n) => (n === 1 ? UNREADABLE : undefined) });
    const first = await uploadEvidence(w.deps, CREDENTIAL, PDF());
    const other = new File(['fdp'], 'license.pdf', {
      type: 'application/pdf',
      lastModified: 1_700_000_000_001,
    });
    expect(await uploadEvidence(w.deps, CREDENTIAL, other, attemptOf(first))).toEqual({
      kind: 'received',
    });
    expect(w.records).toHaveLength(2);
    expect(keysOf(w.sent, 'requestCredentialEvidenceUpload').size).toBe(2);
  });

  it.each([
    [401, 'AUTH_SESSION_EXPIRED'],
    [429, 'RATE_LIMITED'],
  ])('a try turned away before it was read (%s) keeps the attempt', async (status, code) => {
    // the first run ends unconfirmed; every try of the second is turned away
    const w = await server({
      confirm: (n) => (n === 1 ? UNREADABLE : n <= 7 ? apiFailure(status, code) : undefined),
    });
    let result = await uploadEvidence(w.deps, CREDENTIAL, PDF());
    result = await uploadEvidence(w.deps, CREDENTIAL, PDF(), attemptOf(result));
    expect(result.kind).toBe('refused');
    for (let runs = 0; result.kind === 'refused' && runs < 6; runs += 1) {
      result = await uploadEvidence(w.deps, CREDENTIAL, PDF(), attemptOf(result));
    }
    expect(result).toEqual({ kind: 'received' });
    expect([w.records.length, w.puts()]).toEqual([1, 1]);
    expect(keysOf(w.sent, 'confirmCredentialEvidenceUpload').size).toBe(1);
  });

  it('a clear refusal keeps nothing', async () => {
    const w = await server({ request: () => apiFailure(422, 'SUPPLY_EVIDENCE_LIMIT_EXCEEDED') });
    const result = await uploadEvidence(w.deps, CREDENTIAL, PDF());
    expect(result.kind).toBe('refused');
    expect('attempt' in result).toBe(false);
  });
});

describe('the command hook binds once per mount (source scan)', () => {
  it('useCommand sends on the mount binding and by the rule of `repeatOf`', () => {
    const source = readFileSync(resolve(__dirname, './use-server.ts'), 'utf8');
    expect(source).toContain('const [owner] = useState(() => session.bind());');
    expect(source).toMatch(/submitCommand\(\{\s*session: owner,/);
    expect(source).toContain('...repeatOf(last.current, sent)');
  });
});
