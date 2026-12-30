import type { ApiFailure, ApiResult, Intent } from '@fixora/api-client';
import { createSessionController } from '@fixora/auth-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createCaptureFlow } from './capture/flow';
import type { Transport } from './capture/uploader';
import { isExpiredAnswer, submitCommand } from './commands';
import type { Change } from './diagnose/answers';
import { createIntakeFlow } from './diagnose/flow';
import { createIntentBook } from './onboarding-property/intent-book';
import { createReporter } from './reporting';
import { attemptAction } from './service-work/completion-actions';
import { scriptedProvider } from './test-services';

/**
 * G-CMD-RETRY-PERSON-1 review MAJOR 1: one user action that makes several commands is bound once, to
 * the person who started it, on the real session controller. A person change during a wait (another
 * call's renewal names someone else) or a sign-out stops the action: nothing more is sent, and
 * nothing of the first person's is sent later under the second.
 */
const CASE = '33333333-3333-4333-8333-333333333333';
const WO = '55555555-5555-4555-8555-555555555555';

const apiFailure = (status: number, code: string): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'm',
  retryable: false,
  details: {},
  correlationId: '66666666-6666-4666-8666-666666666666',
});
const fail = <T>(failure: ApiFailure): ApiResult<T> => ({ ok: false, failure });
const good = <T>(data: T): ApiResult<T> => ({ ok: true, data, replayed: false }) as ApiResult<T>;
const expiredAnswer = fail(apiFailure(401, 'AUTH_CREDENTIAL_EXPIRED'));

/** A real controller whose provider names `person`; `becomes(b)` is another call's renewal finding b. */
async function people() {
  let person = 'person-a';
  const session = createSessionController({
    provider: scriptedProvider({ subject: () => person }),
  });
  await session.restore();
  return {
    session,
    async becomes(next: string) {
      person = next;
      await session.withRenewal(() => Promise.resolve(expiredAnswer), isExpiredAnswer);
    },
  };
}

interface Sent {
  readonly operation: string;
  readonly key: string | undefined;
  readonly params: unknown;
}

describe('an upload run is bound to the person who chose the file (capture)', () => {
  it('a 503 on an abandon, the person changes during the wait: zero further sends, and nothing of A is sent later', async () => {
    const p = await people();
    const sent: Sent[] = [];
    let now = 1_000_000;
    const api = {
      call: (operation: string, input: Record<string, unknown>) => {
        sent.push({
          operation,
          key: input.idempotencyKey as string | undefined,
          params: input.params,
        });
        if (operation === 'requestMediaUpload') {
          // a link that has already ended: the PUT is not made, the asset is to be freed
          return Promise.resolve(
            good({
              asset_id: 'asset-a',
              upload_url: 'https://storage.example.test/a',
              method: 'PUT',
              expires_at: new Date(now - 1).toISOString(),
              required_headers: {},
            }),
          );
        }
        if (operation === 'abandonMediaUpload') {
          return Promise.resolve(fail(apiFailure(503, 'DATABASE_UNAVAILABLE')));
        }
        return Promise.resolve(good({}));
      },
    };
    let puts = 0;
    const transport: Transport = () => {
      puts += 1;
      return Promise.resolve({ status: 200 });
    };
    let waits = 0;
    const flow = createCaptureFlow(
      {
        api: api as never,
        session: p.session,
        reporter: createReporter(() => undefined),
        transport,
        now: () => now,
        online: () => true,
        sleep: async () => {
          waits += 1;
          // during the wait of the abandon's retry, someone else is signed in on this tab
          if (waits === 1) await p.becomes('person-b');
        },
      },
      () => '/diagnose/capture',
    );
    const upload = flow.createUpload(CASE, {
      localId: 'f1',
      blob: new Blob(['abcd'], { type: 'video/webm' }),
      contentType: 'video/webm',
    });
    const result = await upload.run();
    expect(result).toEqual({ ok: false, reason: 'cancelled', retryable: false });
    expect(sent.map((s) => s.operation)).toEqual(['requestMediaUpload', 'abandonMediaUpload']);
    expect(puts).toBe(0);
    expect(p.session.getState()).toMatchObject({ status: 'signed_in', epoch: 1 });
    // later: another run of A's handle, and a discard, send nothing for anyone
    now += 1_000;
    expect((await upload.run()).ok).toBe(false);
    await upload.discard();
    expect(sent).toHaveLength(2);
  });

  it('the person changes during the PUT: nothing is confirmed, freed or requested afterwards', async () => {
    const p = await people();
    const sent: string[] = [];
    const api = {
      call: (operation: string) => {
        sent.push(operation);
        if (operation === 'requestMediaUpload') {
          return Promise.resolve(
            good({
              asset_id: 'asset-a',
              upload_url: 'https://storage.example.test/a',
              method: 'PUT',
              expires_at: new Date(2_000_000_000_000).toISOString(),
              required_headers: {},
            }),
          );
        }
        return Promise.resolve(good({}));
      },
    };
    const transport: Transport = async () => {
      await p.becomes('person-b');
      return { status: 200 };
    };
    const flow = createCaptureFlow(
      {
        api: api as never,
        session: p.session,
        reporter: createReporter(() => undefined),
        transport,
        now: () => 1_000_000,
        online: () => true,
        sleep: () => Promise.resolve(),
      },
      () => '/diagnose/capture',
    );
    const result = await flow
      .createUpload(CASE, { localId: 'f1', blob: new Blob(['abcd']), contentType: 'video/webm' })
      .run();
    expect(result).toEqual({ ok: false, reason: 'cancelled', retryable: false });
    expect(sent).toEqual(['requestMediaUpload']);
  });
});

describe('an upload run checks its person at every iteration (capture loop)', () => {
  it('a failed PUT, the person changes during the backoff: the file is NOT sent again, nothing more is reported', async () => {
    const p = await people();
    const sent: string[] = [];
    const reports: string[] = [];
    const api = {
      call: (operation: string) => {
        sent.push(operation);
        return Promise.resolve(
          good({
            asset_id: 'asset-a',
            upload_url: 'https://storage.example.test/a',
            method: 'PUT',
            expires_at: new Date(2_000_000_000_000).toISOString(),
            required_headers: {},
          }),
        );
      },
    };
    let puts = 0;
    const transport: Transport = () => {
      puts += 1;
      return Promise.reject(new Error('network'));
    };
    const flow = createCaptureFlow(
      {
        api: api as never,
        session: p.session,
        reporter: createReporter((report) => {
          if (report.kind === 'funnel') reports.push(report.name);
        }),
        transport,
        now: () => 1_000_000,
        online: () => true,
        sleep: () => p.becomes('person-b'),
      },
      () => '/diagnose/capture',
    );
    const result = await flow
      .createUpload(CASE, { localId: 'f1', blob: new Blob(['abcd']), contentType: 'video/webm' })
      .run();
    expect(result).toEqual({ ok: false, reason: 'cancelled', retryable: false });
    expect(puts).toBe(1);
    expect(sent).toEqual(['requestMediaUpload']);
    expect(reports).not.toContain('upload_retried');
  });
});

describe('saveAnswers is bound once per save (diagnose)', () => {
  it('the person changes while answer 1 is answered: answer 2 is not sent, the save ends aborted', async () => {
    const p = await people();
    const sent: string[] = [];
    const api = {
      call: async (operation: string, input: { body: { question_key: string } }) => {
        sent.push(input.body.question_key);
        if (input.body.question_key === 'q1') await p.becomes('person-b');
        return good({ version: 2 });
      },
    };
    const flow = createIntakeFlow(
      {
        api: api as never,
        session: p.session,
        reporter: createReporter(() => undefined),
        sleep: () => Promise.resolve(),
      },
      () => '/diagnose',
    );
    const changes = [
      { question: { question_key: 'q1' }, wire: 'yes' },
      { question: { question_key: 'q2' }, wire: 'no' },
    ] as unknown as Change[];
    const result = await flow.saveAnswers(CASE, 1, changes);
    expect(sent).toEqual(['q1']);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.outcome.state).toBe('aborted');
  });

  it('the same person throughout: every answer is saved', async () => {
    const p = await people();
    const sent: string[] = [];
    const api = {
      call: (_operation: string, input: { body: { question_key: string } }) => {
        sent.push(input.body.question_key);
        return Promise.resolve(good({ version: 2 }));
      },
    };
    const flow = createIntakeFlow(
      { api: api as never, session: p.session, reporter: createReporter(() => undefined) },
      () => '/diagnose',
    );
    const changes = [
      { question: { question_key: 'q1' }, wire: 'yes' },
      { question: { question_key: 'q2' }, wire: 'no' },
    ] as unknown as Change[];
    expect((await flow.saveAnswers(CASE, 1, changes)).ok).toBe(true);
    expect(sent).toEqual(['q1', 'q2']);
  });
});

describe('an answer belongs to its case (diagnose)', () => {
  it('the same answer in another case is not sent with the key of one that got no answer', async () => {
    const p = await people();
    const sent: { of: string; key: string }[] = [];
    const api = {
      call: (
        _operation: string,
        input: { params: { diagnosticId: string }; idempotencyKey: string },
      ) => {
        sent.push({ of: input.params.diagnosticId, key: input.idempotencyKey });
        return Promise.resolve({ ok: false, failure: { kind: 'network', correlationId: 'c' } });
      },
    };
    const flow = createIntakeFlow(
      {
        api: api as never,
        session: p.session,
        reporter: createReporter(() => undefined),
        sleep: () => Promise.resolve(),
      },
      () => '/diagnose',
    );
    const changes = [{ question: { question_key: 'q1' }, wire: 'yes' }] as unknown as Change[];
    const OTHER = '99999999-9999-4999-8999-999999999999';
    for (const of of [CASE, CASE, OTHER]) await flow.saveAnswers(of, 1, changes);
    const keys = (of: string) => new Set(sent.filter((one) => one.of === of).map((one) => one.key));
    expect(keys(CASE).size).toBe(1);
    expect(keys(OTHER).size).toBe(1);
    expect([...keys(OTHER)]).not.toEqual([...keys(CASE)]);
  });
});

describe('an intent book never keeps the intent of an aborted run', () => {
  it('a later run of the same step and payload gets a new key', async () => {
    const p = await people();
    const book = createIntentBook();
    const keys: string[] = [];
    const run = async () => {
      const known = book.intentFor('step', 'payload');
      const outcome = await submitCommand({
        session: p.session,
        send: (intent: Intent) => {
          keys.push(intent.idempotencyKey);
          return Promise.resolve(fail<never>(apiFailure(503, 'DATABASE_UNAVAILABLE')));
        },
        ...(known === undefined ? {} : { intent: known }),
        sleep: async () => {
          if (keys.length === 1) await p.becomes('person-b');
        },
      });
      book.record('step', 'payload', outcome);
      return outcome;
    };
    expect((await run()).ok).toBe(false);
    expect(book.intentFor('step', 'payload')).toBeUndefined();
    await run();
    expect(keys[1]).not.toBe(keys[0]); // B never sends A's key
  });
});

describe("the completion page's command book belongs to the mounted screen (session B's FIX-HO-014 controls)", () => {
  /** The book of one mount of the screen, as `useCommandBook` runs it (the hook without React). */
  /** One mount of the screen: bound once, as `useCommandBook` does (`useState(() => session.bind())`). */
  function mountOf(session: ReturnType<typeof createSessionController>) {
    const owner = session.bind();
    const book = createIntentBook();
    return {
      run: async (
        step: string,
        payload: string,
        send: (intent: Intent) => Promise<ApiResult<unknown>>,
      ) => {
        const known = book.intentFor(step, payload);
        const outcome = await submitCommand({
          session: owner,
          send,
          ...(known === undefined ? {} : { intent: known }),
        });
        book.record(step, payload, outcome);
        return outcome;
      },
    };
  }

  it('the same person after an in-place step-up reuses the kept key; another person never sends it', async () => {
    let person = 'person-a';
    const session = createSessionController({
      provider: scriptedProvider({ subject: () => person }),
    });
    await session.restore();
    const keys: string[] = [];
    let refuse = true;
    const api = {
      call: (_operation: string, input: { idempotencyKey: string }) => {
        keys.push(input.idempotencyKey);
        return Promise.resolve(refuse ? expiredAnswer : good({}));
      },
    };
    const action = { kind: 'signoff', version: 7 } as const;
    const epochOf = () => session.getState().epoch ?? 0;
    const mount = mountOf(session);
    const mountedAt = epochOf();
    expect(
      (await attemptAction({ api: api as never, online: () => true, run: mount.run }, WO, action))
        .kind,
    ).toBe('step_up');
    const aKey = keys[0];
    expect(new Set(keys)).toEqual(new Set([aKey]));
    // the same person signs in again in place: the screen is not remounted, the key is kept
    session.markExpired();
    await session.signIn({ method: 'email_code', step: 'confirm', code: '1' });
    expect(epochOf()).toBe(mountedAt);
    refuse = false;
    expect(
      (await attemptAction({ api: api as never, online: () => true, run: mount.run }, WO, action))
        .kind,
    ).toBe('recorded');
    expect(keys.at(-1)).toBe(aKey);

    // a second attempt that fails for A, then another person signs in in place: a new epoch, so
    // `Protected` remounts the screen and its book; B's attempt is a new mount with a new key
    refuse = true;
    const second = mountOf(session);
    await attemptAction({ api: api as never, online: () => true, run: second.run }, WO, {
      ...action,
      version: 8,
    });
    const kept = keys.at(-1);
    session.markExpired();
    person = 'person-b';
    await session.signIn({ method: 'email_code', step: 'confirm', code: '1' });
    expect(epochOf()).not.toBe(mountedAt);
    refuse = false;
    // the SAME (old) mount runs again after B signed in in place: nothing is sent, it is aborted
    const before = keys.length;
    const stale = await second.run(`signoff:${WO}`, '8', () =>
      Promise.reject(new Error('must not be called')),
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.state).toBe('aborted');
    expect(
      (
        await attemptAction({ api: api as never, online: () => true, run: second.run }, WO, {
          ...action,
          version: 8,
        })
      ).kind,
    ).toBe('failed');
    expect(keys.length).toBe(before);
    // the remount (a new mount, bound to B) sends with a new key, never A's kept one
    const remounted = mountOf(session);
    await attemptAction({ api: api as never, online: () => true, run: remounted.run }, WO, {
      ...action,
      version: 8,
    });
    expect(keys.at(-1)).not.toBe(kept);
  });

  it('the screen keeps its book in the mount: a hook ref under Protected, keyed by the epoch', () => {
    const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
    const screen = read('../components/service-work/completion-screen.tsx');
    const hook = read('./onboarding-property/use-command-book.ts');
    const guard = read('../components/protected.tsx');
    expect(screen).toMatch(/function CompletionScreen\([\s\S]*?useCommandBook\(retry\)/);
    expect(screen).toMatch(/<Protected>[\s\S]*<CompletionScreen key=\{requestId\}/);
    expect(hook).toContain('useRef(createIntentBook())');
    expect(guard).toContain('const mountId = `${mountBase}-${String(epoch)}`');
    expect(guard).toContain('<div key={mountId}');
  });
});

describe('every command hook binds once per mount (source scan; the hooks have no DOM test here)', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
  for (const path of [
    './onboarding-property/use-command-book.ts',
    './booking/use-booking.ts',
    './tracking/use-appointment-action.ts',
    './use-server.ts',
  ]) {
    it(path, () => {
      const source = read(path);
      expect(source).toContain('const [owner] = useState(() => session.bind());');
      // every submission of the hook goes out on the mount's binding, never on the raw controller
      expect(source.match(/submitCommand\(\{\s*session: owner,/g)?.length ?? 0).toBe(
        source.match(/submitCommand\(\{/g)?.length ?? -1,
      );
    });
  }
  it('the capture and intake flows bind at creation and send every command on it', () => {
    for (const [path, sentOn] of [
      // the capture flow has no other session to choose: `run` takes none
      ['./capture/flow.ts', /await submitCommand<T>\(\{\s*session: owner,/],
      ['./diagnose/flow.ts', /session: SubmitSession = owner,/],
    ] as const) {
      const source = read(path);
      expect(source).toContain('const owner = deps.session.bind();');
      expect(source).toMatch(sentOn);
      // one place only, so no command goes round it
      expect(source.match(/await submitCommand/g)).toHaveLength(1);
      expect(source).not.toMatch(/deps\.session\.bind\(\)[\s\S]*deps\.session\.bind\(\)/);
    }
  });
});
