import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SecretValue } from '@fixora/platform-config';
import {
  dropIsolatedDatabase,
  provisionIsolatedDatabase,
} from '@fixora/platform-database/testing-isolation';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  type TrialCommand,
  intoForm,
  labelTrialCommand,
  readTrialKey,
  rehearsalFetch,
  runLabelTrial,
} from './test-support/label-trial.js';

/**
 * FIX-DIAG-013, box 7: the command of the label trial with a scripted provider. No key is real and
 * nothing reaches the network. Fails closed without `DATABASE_URL`.
 */
const KEY = 'test-key-not-real-0000-abcdef';
const RECORD = join(
  import.meta.dirname,
  '../../../docs/implementation/FIX-DIAG-013-label-trial-record.md',
);
const CEILING = 70_400;
const CALL_COST = 14_300;
const LOCAL = String(process.env.DATABASE_URL);

let folder = '';
let form = '';
let said = '';
let sent: RequestInit[] = [];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'label-trial-'));
  form = join(folder, 'record.md');
  // the committed form, emptied: once a real run fills it, these tests still have their two places
  const empty = (await readFile(RECORD, 'utf8')).replaceAll(
    /(<!-- (?:first|second)-run:start -->)[\s\S]*?(<!-- (?:first|second)-run:end -->)/g,
    '$1\n\nNot run.\n\n$2',
  );
  await writeFile(form, empty);
  said = '';
  sent = [];
});
afterEach(() => rm(folder, { recursive: true }));

const saveKey = (text = `${KEY}\n`, mode = 0o600) =>
  writeFile(join(folder, 'label-trial-key'), text, { mode });
const counted =
  (answer: typeof fetch): typeof fetch =>
  (url, init) => {
    sent.push(init ?? {});
    return answer(url, init);
  };
const run = (args: string[], over: Partial<TrialCommand> = {}) =>
  labelTrialCommand({
    args,
    env: { DATABASE_URL: LOCAL },
    folder,
    form,
    fetch: counted(rehearsalFetch()),
    write: (text) => {
      said += text;
    },
    ...over,
  });
const noteOf = async (word: string) =>
  JSON.parse(await readFile(join(folder, `label-trial-${word}-run.json`), 'utf8')) as {
    finished: boolean;
    reads: { answer: unknown }[];
  };

describe('FIX-DIAG-013: the command of the label trial', () => {
  test('without a word it rehearses: the paid provider is not called and nothing is written', async () => {
    const before = await readFile(form, 'utf8');
    expect(await run([]), said).toBe(0);
    expect(sent).toHaveLength(0);
    expect(said).toContain('Answered by a scripted provider: no accuracy is measured. 14 labels.');
    expect(await readFile(form, 'utf8')).toBe(before);
    expect(await readdir(folder)).toEqual(['record.md']);
  });

  test('a paid run sends each label once, fills the form and shows the key to the provider only', async () => {
    await saveKey();
    expect(await run(['--pay', 'first']), said).toBe(0);
    expect(sent).toHaveLength(14);
    expect(new Set(sent.map(({ body }) => body)).size).toBe(14);
    for (const { headers } of sent) expect(headers).toMatchObject({ 'x-api-key': KEY });

    const filled = await readFile(form, 'utf8');
    expect(filled).toContain('| Labels sent | 14 of 14 |');
    expect(filled).toContain('| Cost as the limit counts it | 0.2002 US dollars |');
    expect(filled).toContain('| make | 11 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |');
    expect(filled).toContain('| serialNumber | 9 | 0 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |');
    const note = await noteOf('first');
    expect([note.finished, note.reads.length]).toEqual([true, 14]);
    expect((await stat(join(folder, 'label-trial-first-run.json'))).mode & 0o777).toBe(0o600);
    // what was answered stays in the private note; the key is in none of them
    expect(JSON.stringify(note)).toContain('Quillon');
    expect(filled + said).not.toContain('Quillon');
    expect(filled + said + JSON.stringify(note)).not.toContain(KEY);
  });

  test('each word works once, the second only after the first, and there is no third', async () => {
    await saveKey();
    expect(await run(['--pay', 'second'])).toBe(1);
    expect(said).toContain('There was no first run yet');
    expect(sent).toHaveLength(0);

    expect(await run(['--pay', 'first'])).toBe(0);
    expect(await run(['--pay', 'first'])).toBe(1);
    expect(said).toContain('needs the word: --pay second');
    expect(sent).toHaveLength(14);

    expect(await run(['--pay', 'second']), said).toBe(0);
    expect(sent).toHaveLength(28);
    expect(await run(['--pay', 'second'])).toBe(1);
    expect(said).toContain('needs a new yes from the owner');
    expect(await run(['--pay', 'third'])).toBe(1);
    expect(sent).toHaveLength(28);
  });

  test('of two runs started at once only one sends anything', async () => {
    await saveKey();
    // two databases, so that nothing but the word keeps the two apart
    const other = new URL(LOCAL);
    other.pathname += '_b';
    const codes = await Promise.all([
      run(['--pay', 'first']),
      run(['--pay', 'first'], { env: { DATABASE_URL: other.toString() } }),
    ]);
    expect(codes.sort(), said).toEqual([0, 1]);
    expect(said).toContain('The first run was already started');
    expect(sent).toHaveLength(14);
  });

  test('two calls in a row that the provider does not take end the run, and the word is used', async () => {
    await saveKey();
    const refuses = counted(() =>
      Promise.resolve(new Response(`{"message":"bad ${KEY}"}`, { status: 401 })),
    );
    expect(await run(['--pay', 'first'], { fetch: refuses })).toBe(1);
    expect(sent).toHaveLength(2);
    const filled = await readFile(form, 'utf8');
    expect(filled).toContain('| Complete | NO, so box 7 stays open.');
    expect(filled).toContain('it answered with status 401');
    expect(filled + said).not.toContain(KEY);
    expect(await run(['--pay', 'first'], { fetch: refuses })).toBe(1);
    expect(sent).toHaveLength(2);
  });

  test('no connection is named as such', async () => {
    await saveKey();
    const offline = counted(() => Promise.reject(new TypeError('fetch failed')));
    expect(await run(['--pay', 'first'], { fetch: offline })).toBe(1);
    expect(sent).toHaveLength(2);
    expect(said).toContain('there was no connection');
  });
});

describe('what the command refuses before it touches anything', () => {
  test.each([
    ['a database elsewhere', { DATABASE_URL: 'postgres://u@db.example:5432/x_test' }],
    ['another host in the query', { DATABASE_URL: `${LOCAL}?host=db.example` }],
    ['no database', { DATABASE_URL: undefined }],
    ['a CI machine', { CI: 'true' }],
    ['a deployed service', { RAILWAY_ENVIRONMENT_NAME: 'staging' }],
    ['staging', { APP_ENV: 'staging' }],
    ['production', { NODE_ENV: 'production' }],
  ])('%s', async (_what, env) => {
    await saveKey();
    expect(await run(['--pay', 'first'], { env: { DATABASE_URL: LOCAL, ...env } })).toBe(1);
    expect(said).toMatch(/your own computer|on this computer|development only/);
    expect(sent).toHaveLength(0);
    expect(await readdir(folder)).toEqual(['label-trial-key', 'record.md']);
  });

  test.each([[[KEY]], [['--pay']], [['--pay', KEY]], [['--pay', 'first', KEY]], [['--key', KEY]]])(
    'other words, and it does not repeat them (%#)',
    async (args) => {
      await saveKey();
      expect(await run(args)).toBe(1);
      expect(said).toContain('Nothing was started.');
      expect(said).not.toContain(KEY);
      expect(sent).toHaveLength(0);
    },
  );

  test('a key in the settings is not used', async () => {
    const env = { DATABASE_URL: LOCAL, LABEL_READING_PROVIDER_API_KEY: KEY };
    expect(await run(['--pay', 'first'], { env })).toBe(1);
    expect(said).toContain('There is no key file');
    expect(sent).toHaveLength(0);
  });

  test('a record form whose place is filled or gone', async () => {
    await saveKey();
    await writeFile(form, intoForm(await readFile(form, 'utf8'), 'first', 'something'));
    expect(await run(['--pay', 'first'])).toBe(1);
    expect(said).toContain('no empty place for the first run');
    expect(sent).toHaveLength(0);
  });

  test('the real provider, when a test runs it', async () => {
    await saveKey();
    const env = { DATABASE_URL: LOCAL, VITEST: 'true' };
    expect(await run(['--pay', 'first'], { env, fetch: globalThis.fetch })).toBe(1);
    expect(said).toContain('No test reaches the provider.');
  });
});

describe('the key file', () => {
  test('is read when it is private', async () => {
    await saveKey();
    expect((await readTrialKey(folder)).reveal()).toBe(KEY);
  });

  test('is refused when others can read it', async () => {
    await saveKey();
    await chmod(join(folder, 'label-trial-key'), 0o644);
    await expect(readTrialKey(folder)).rejects.toThrow(/chmod 600/);
  });

  test('is refused when it is a link', async () => {
    await writeFile(join(folder, 'elsewhere'), KEY, { mode: 0o600 });
    await symlink(join(folder, 'elsewhere'), join(folder, 'label-trial-key'));
    await expect(readTrialKey(folder)).rejects.toThrow(/no key file/);
  });

  test.each(['', 'short', `${KEY}\n${KEY}`, `KEY=${KEY}`, 'x'.repeat(2000)])(
    'is refused when it holds something else (%#)',
    async (text) => {
      await saveKey(text);
      const error: unknown = await readTrialKey(folder).catch((caught: unknown) => caught);
      expect(String(error)).toContain('one line and nothing else');
      expect(String(error)).not.toContain(KEY);
    },
  );

  test('is refused when it is an admin key', async () => {
    await saveKey(`sk-ant-admin01-${KEY}`);
    await expect(readTrialKey(folder)).rejects.toThrow(/admin key/);
  });
});

describe('one run', () => {
  const url = new URL(LOCAL);
  url.pathname += '__label_trial_run';
  const databaseUrl = url.toString();
  beforeAll(() => provisionIsolatedDatabase(databaseUrl));
  afterAll(() => dropIsolatedDatabase(databaseUrl));
  const trial = (fetch: typeof globalThis.fetch, limitMicroUsd?: number) =>
    runLabelTrial({
      databaseUrl,
      apiKey: new SecretValue(KEY),
      fetch: counted(fetch),
      ...(limitMicroUsd === undefined ? {} : { limitMicroUsd }),
    });

  test('the money limit stops it before the next label, which is not sent', async () => {
    // room for the fourth call at its most, and one micro-dollar too little for the fifth
    const result = await trial(rehearsalFetch(), 4 * CALL_COST + CEILING - 1);
    expect(sent).toHaveLength(4);
    expect(result.reads).toHaveLength(4);
    expect(result.costMicroUsd).toBe(4 * CALL_COST);
    expect(result.stopped).toContain('The money limit of the run was reached');
  });

  test('a cut-off answer is a result of its own and does not end the run', async () => {
    const result = await trial(() =>
      Promise.resolve(
        Response.json({
          content: [],
          stop_reason: 'max_tokens',
          usage: { input_tokens: 5000, output_tokens: 4000 },
        }),
      ),
    );
    expect(result.stopped).toBeUndefined();
    expect(result.reads.map(({ answer, call }) => [answer, call.kind])).toEqual(
      Array.from({ length: 14 }, () => ['FAILED', 'ANSWERED']),
    );
  });

  test('a call without an answer in time counts at its most, and the run goes on', async () => {
    const answers = rehearsalFetch();
    const result = await trial((target, init) =>
      sent.length > 1
        ? answers(target, init)
        : new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          }),
    );
    expect(result.stopped).toBeUndefined();
    expect(result.reads[0]).toMatchObject({ answer: 'FAILED', call: { kind: 'TIMED_OUT' } });
    expect(result.costMicroUsd).toBe(CEILING + 13 * CALL_COST);
  });
});
