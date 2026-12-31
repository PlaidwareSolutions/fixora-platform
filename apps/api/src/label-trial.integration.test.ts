import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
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
  trialReport,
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
  // the committed form with its two places empty, also once a real run has filled them, and approved
  const empty = (await readFile(RECORD, 'utf8'))
    .replaceAll(
      /(<!-- (?:first|second)-run:start -->)[\s\S]*?(<!-- (?:first|second)-run:end -->)/g,
      '$1\n\nNot run.\n\n$2',
    )
    .replaceAll('to be filled in', 'filled in by the test');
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
const SEEN = '--i-saw-the-2-dollar-limit-at-the-provider';
const pay = (word: string) => ['--pay', word, SEEN];
const run = (args: string[], over: Partial<TrialCommand> = {}) =>
  labelTrialCommand({
    args,
    env: { DATABASE_URL: LOCAL },
    folder,
    form,
    commit: () => 'c0ffee',
    now: () => new Date('2027-01-05T10:00:00Z'),
    fetch: counted(rehearsalFetch()),
    write: (text) => {
      said += text;
    },
    ...over,
  });
const noteOf = async (word: string) =>
  JSON.parse(await readFile(join(folder, `label-trial-${word}-run.json`), 'utf8')) as {
    complete: boolean;
    reads: { answer: unknown }[];
  };

describe('FIX-DIAG-013: the command of the label trial', () => {
  test('without a word it rehearses: the paid provider is not called and nothing is written', async () => {
    const before = await readFile(form, 'utf8');
    expect(await run([]), said).toBe(0);
    expect(sent).toHaveLength(0);
    expect(said).toContain('Answered by a scripted provider: no accuracy is measured. 14 labels.');
    expect(said).toContain('| Box 7 is met | NO, this was a rehearsal |');
    expect(await readFile(form, 'utf8')).toBe(before);
    expect(await readdir(folder)).toEqual(['record.md']);
  });

  test('a paid run sends each label once, fills the form and shows the key to the provider only', async () => {
    await saveKey();
    expect(await run(pay('first')), said).toBe(0);
    expect(sent).toHaveLength(14);
    expect(new Set(sent.map(({ body }) => body)).size).toBe(14);
    for (const { headers } of sent) expect(headers).toMatchObject({ 'x-api-key': KEY });

    const filled = await readFile(form, 'utf8');
    expect(filled).toContain('| Labels sent | 14 of 14 |');
    expect(filled).toContain('| Box 7 is met | yes |');
    expect(filled).toContain('| Commit | c0ffee |');
    expect(filled).toContain('| Model, effort | claude-sonnet-5-5, low |');
    expect(filled).toMatch(/\| Checksum of the prompt \| [0-9a-f]{64} \|/);
    expect(filled).toContain('| Tokens in, out, as the provider counted them | 70000, 4200 |');
    expect(filled).toContain('| Cost, a call without a count at its highest | 0.2002 US dollars |');
    expect(filled).toContain('drawn labels, one reading each, sideways not measured');
    expect(filled).toMatch(
      /\| water-heater-worn \| WATER_HEATER \| worn \| ANSWERED \| RIGHT \| RIGHT \| RIGHTLY_EMPTY \| \d/,
    );
    expect(filled).toContain('| make | 11 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |');
    expect(filled).toContain('| serialNumber | 9 | 0 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |');
    const note = await noteOf('first');
    expect([note.complete, note.reads.length]).toEqual([true, 14]);
    expect((await stat(join(folder, 'label-trial-first-run.json'))).mode & 0o777).toBe(0o600);
    // what was answered stays in the private note; the key is in none of them
    expect(JSON.stringify(note)).toContain('Quillon');
    expect(filled + said).not.toContain('Quillon');
    expect(filled + said + JSON.stringify(note)).not.toContain(KEY);
  });

  const refuses = () => counted(() => Promise.resolve(new Response('', { status: 401 })));

  test('each run works once, the second only after a first that stopped early, and there is no third', async () => {
    await saveKey();
    expect(await run(pay('second'))).toBe(1);
    expect(said).toContain('There was no first run yet');
    expect(sent).toHaveLength(0);

    expect(await run(pay('first'), { fetch: refuses() })).toBe(1);
    expect(sent).toHaveLength(2);
    expect(await run(pay('first'))).toBe(1);
    expect(said).toContain('The first run was already started');
    expect(sent).toHaveLength(2);

    expect(await run(pay('second')), said).toBe(0);
    expect(sent).toHaveLength(16);
    expect(await run(pay('second'))).toBe(1);
    expect(said).toContain('Both runs were used');
    expect(await run(pay('third'))).toBe(1);
    expect(sent).toHaveLength(16);
  });

  test('a complete first run is not repeated, whichever of its two traces is left', async () => {
    await saveKey();
    const before = await readFile(form, 'utf8');
    expect(await run(pay('first')), said).toBe(0);
    const note = join(folder, 'label-trial-first-run.json');
    const kept = await readFile(note, 'utf8');
    await rm(note);
    expect(await run(pay('second'))).toBe(1);
    await writeFile(note, kept);
    await writeFile(form, before);
    expect(await run(pay('second'))).toBe(1);
    expect(said.match(/The first run is complete/g)).toHaveLength(2);
    expect(sent).toHaveLength(14);
  });

  test('a run that broke off is written in the record, so a deleted note or another home gives no further run', async () => {
    await saveKey();
    const answers = rehearsalFetch();
    let during = '';
    // the note cannot be written any more from the 7th answer on: the run breaks off
    const breaks = counted(async (url, init) => {
      if (sent.length === 1) during = await readFile(form, 'utf8');
      if (sent.length === 7) {
        const note = join(folder, 'label-trial-first-run.json');
        await rm(note);
        await mkdir(note);
      }
      return answers(url, init);
    });
    expect(await run(pay('first'), { fetch: breaks })).toBe(1);
    expect(sent).toHaveLength(7);
    // written down before the first call
    expect(during).toMatch(/first-run:start -->\n\nStarted on \d{4}-\d\d-\d\d, not finished\./);

    await rm(join(folder, 'label-trial-first-run.json'), { recursive: true });
    expect(await run(pay('first'))).toBe(1);
    const home = await mkdtemp(join(tmpdir(), 'label-trial-home-'));
    await writeFile(join(home, 'label-trial-key'), KEY, { mode: 0o600 });
    expect(await run(pay('first'), { folder: home })).toBe(1);
    await rm(home, { recursive: true });
    expect(said.match(/The first run was already started/g)).toHaveLength(2);
    expect(sent).toHaveLength(7);
  });

  test('a rehearsal during a paid run does not take its database away', async () => {
    await saveKey();
    const answers = rehearsalFetch();
    let rehearsal: number | undefined;
    const paid = counted(async (url, init) => {
      const answer = await answers(url, init);
      if (sent.length === 1) void run([]).then((code) => (rehearsal = code));
      return answer;
    });
    expect(await run(pay('first'), { fetch: paid }), said).toBe(0);
    await expect.poll(() => rehearsal, { timeout: 30_000 }).toBe(0);
    expect(sent).toHaveLength(14);
  });

  test('the second run is refused while the first is still going, also from another copy or another home', async () => {
    await saveKey();
    const home = await mkdtemp(join(tmpdir(), 'label-trial-home-'));
    await writeFile(join(home, 'label-trial-key'), KEY, { mode: 0o600 });
    const copy = join(home, 'record.md');
    const answers = rehearsalFetch();
    const codes: number[] = [];
    const paid = counted(async (url, init) => {
      if (sent.length === 1 || sent.length === 14) {
        await writeFile(copy, await readFile(form, 'utf8'));
        codes.push(await run(pay('second')));
        codes.push(await run(pay('second'), { form: copy }));
        codes.push(await run(pay('second'), { folder: home }));
      }
      return answers(url, init);
    });
    expect(await run(pay('first'), { fetch: paid }), said).toBe(0);
    expect(codes).toEqual([1, 1, 1, 1, 1, 1]);
    expect(said.match(/Another paid run is still going/g)).toHaveLength(6);
    expect(sent).toHaveLength(14);
    // nothing is left behind, here or in the other home
    expect((await readdir(folder)).filter((name) => name.endsWith('.lock'))).toEqual([]);
    expect((await readdir(home)).filter((name) => name.endsWith('.lock'))).toEqual([]);
    await rm(home, { recursive: true });
  });

  test('a lock that a broken-off run left is named and never taken over', async () => {
    await saveKey();
    const lock = join(folder, 'label-trial.lock');
    await writeFile(lock, '999999999'); // no such process
    expect(await run(pay('first'))).toBe(1);
    expect(said).toContain(`broke off and left its lock. Delete ${lock}`);
    expect(sent).toHaveLength(0);
    expect(await readFile(lock, 'utf8')).toBe('999999999');
  });

  test('a clean-up that fails leaves a complete run complete, in both places', async () => {
    await saveKey();
    let atCleanUp = '';
    const dropDatabase = async (databaseUrl: string) => {
      atCleanUp = await readFile(form, 'utf8');
      await dropIsolatedDatabase(databaseUrl);
      throw new Error('the server went away');
    };
    expect(await run(pay('first'), { dropDatabase }), said).toBe(0);
    expect(atCleanUp).toContain('| Complete | yes |');
    expect(await readFile(form, 'utf8')).toBe(atCleanUp);
    expect((await noteOf('first')).complete).toBe(true);
    expect(said).toMatch(/The database \w+__label_trial_\w{8} could not be removed/);
    expect(await run(pay('second'))).toBe(1);
    expect(said).toContain('The first run is complete');
    expect(sent).toHaveLength(14);
  });

  test('both runs belong in one calendar month, whichever trace of the first is left', async () => {
    await saveKey();
    const before = await readFile(form, 'utf8');
    const january = () => new Date('2027-01-31T23:00:00Z');
    const february = () => new Date('2027-02-01T00:00:00Z');
    expect(await run(pay('first'), { fetch: refuses(), now: january })).toBe(1);
    const note = join(folder, 'label-trial-first-run.json');
    const kept = await readFile(note, 'utf8');
    await rm(note);
    expect(await run(pay('second'), { now: february })).toBe(1);
    await writeFile(note, kept);
    const filled = await readFile(form, 'utf8');
    await writeFile(form, before);
    expect(await run(pay('second'), { now: february })).toBe(1);
    expect(said.match(/in another calendar month/g)).toHaveLength(2);
    expect(sent).toHaveLength(2);
    await writeFile(form, filled);
    expect(await run(pay('second'), { now: january }), said).toBe(0);
  });

  test('of two runs started at once only one sends anything', async () => {
    await saveKey();
    const codes = await Promise.all([run(pay('first')), run(pay('first'))]);
    expect(codes.sort(), said).toEqual([0, 1]);
    expect(said).toMatch(/The first run was already started|Another paid run is still going/);
    expect(sent).toHaveLength(14);
  });

  test('two calls in a row that the provider does not take end the run, and the word is used', async () => {
    await saveKey();
    const refuses = counted(() =>
      Promise.resolve(new Response(`{"message":"bad ${KEY}"}`, { status: 401 })),
    );
    expect(await run(pay('first'), { fetch: refuses })).toBe(1);
    expect(sent).toHaveLength(2);
    const filled = await readFile(form, 'utf8');
    expect(filled).toContain('| Box 7 is met | NO, the run is not complete |');
    expect(filled).toContain('it answered with status 401');
    expect(filled).toContain(
      '| hvac-clean | HVAC | clean | PROVIDER 401 | FAILED | FAILED | FAILED |',
    );
    expect(filled + said).not.toContain(KEY);
    expect(await run(pay('first'), { fetch: refuses })).toBe(1);
    expect(sent).toHaveLength(2);
  });

  test('no connection is named as such', async () => {
    await saveKey();
    const offline = counted(() => Promise.reject(new TypeError('fetch failed')));
    expect(await run(pay('first'), { fetch: offline })).toBe(1);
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
    expect(await run(pay('first'), { env: { DATABASE_URL: LOCAL, ...env } })).toBe(1);
    expect(said).toMatch(/your own computer|on this computer|development only/);
    expect(sent).toHaveLength(0);
    expect(await readdir(folder)).toEqual(['label-trial-key', 'record.md']);
  });

  test.each([
    [[KEY]],
    [['--pay']],
    [['--pay', KEY]],
    [['--pay', 'first', KEY]],
    [[...pay('first'), KEY]],
    [['--key', KEY]],
  ])('other words, and it does not repeat them (%#)', async (args) => {
    await saveKey();
    expect(await run(args)).toBe(1);
    expect(said).toContain('Nothing was started.');
    expect(said).not.toContain(KEY);
    expect(sent).toHaveLength(0);
  });

  test('a key in the settings is not used', async () => {
    const env = { DATABASE_URL: LOCAL, LABEL_READING_PROVIDER_API_KEY: KEY };
    expect(await run(pay('first'), { env })).toBe(1);
    expect(said).toContain('There is no key file');
    expect(sent).toHaveLength(0);
  });

  test('a paid run without the word that the limit at the provider was seen', async () => {
    await saveKey();
    expect(await run(['--pay', 'first'])).toBe(1);
    expect(said).toContain('does the workspace of the key have a monthly limit of 2 US dollars?');
    expect(sent).toHaveLength(0);
  });

  test('a record form whose place is filled or gone', async () => {
    await saveKey();
    await writeFile(form, intoForm(await readFile(form, 'utf8'), 'first', 'something'));
    expect(await run(pay('first'))).toBe(1);
    expect(said).toContain('The first run was already started');
    await writeFile(form, 'nothing');
    expect(await run(pay('first'))).toBe(1);
    expect(said).toContain('no place for the first run');
    expect(sent).toHaveLength(0);
  });

  test('a record form without the yes of the owner or the limit at the provider', async () => {
    await saveKey();
    const at = await readFile(form, 'utf8');
    await writeFile(form, at.replace('filled in by the test', 'to be filled in'));
    expect(await run(pay('first'))).toBe(1);
    expect(said).toContain('has no approval yet');
    expect(sent).toHaveLength(0);
  });

  test('code that is not committed, for a paid run only', async () => {
    await saveKey();
    expect(await run(pay('first'), { commit: () => undefined })).toBe(1);
    expect(said).toContain('changes that are not committed');
    expect(sent).toHaveLength(0);
  });

  test('the real provider, when a test runs it', async () => {
    await saveKey();
    const env = { DATABASE_URL: LOCAL, VITEST: 'true' };
    expect(await run(pay('first'), { env, fetch: globalThis.fetch })).toBe(1);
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
  const report = (result: Awaited<ReturnType<typeof trial>>) =>
    trialReport({ reader: 'a scripted provider', day: '2026-12-31', commit: 'c0ffee' }, result);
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

  test('a condition without a single answer is not measured, and the run is not stopped for it', async () => {
    const answers = rehearsalFetch();
    const result = await trial(async (target, init) => {
      const right = await answers(target, init);
      // the 11th label is the only blurred one; one refusal by itself stops nothing either
      return sent.length === 11 ? new Response('', { status: 529 }) : right;
    });
    expect(result.stopped).toBeUndefined();
    expect(report(result)).toContain('| Labels sent | 14 of 14 |');
    expect(report(result)).toContain(
      '| Box 7 is met | NO, there is no answer at all for: blurred |',
    );
  });

  test('a call that took more tokens in than its cost was counted with ends the run', async () => {
    const usage = (input: number) => ({ input_tokens: input, output_tokens: 300 });
    const answer = { make: null, model: null, serialNumber: null };
    const result = await trial(() =>
      Promise.resolve(
        Response.json({
          content: [{ type: 'text', text: JSON.stringify(answer) }],
          stop_reason: 'end_turn',
          usage: usage(sent.length === 1 ? 12_000 : 12_001),
        }),
      ),
    );
    expect(sent).toHaveLength(2);
    expect(result.reads.map(({ inputTokens }) => inputTokens)).toEqual([12_000, 12_001]);
    expect(result.stopped).toContain('took 12001 tokens in');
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
      Array.from({ length: 14 }, () => ['FAILED', 'MALFORMED']),
    );
    expect(report(result)).toContain('| Box 7 is met | NO, there is no answer at all for: HVAC,');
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
    expect(result.reads[0]).toMatchObject({ answer: 'FAILED', call: { kind: 'TIMEOUT' } });
    expect(report(result)).toContain('| Box 7 is met | yes |');
    expect(result.costMicroUsd).toBe(CEILING + 13 * CALL_COST);
  });
});
