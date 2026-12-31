import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SecretValue } from '@fixora/platform-config';
import {
  dropIsolatedDatabase,
  isLocalDatabaseHost,
  provisionIsolatedDatabase,
} from '@fixora/platform-database/testing-isolation';

import { MAX_INPUT_TOKENS, composeLabelReader } from '../label-reading/index.js';
import { LABEL_EFFORT } from '../label-reading/prompt.js';
import { LABEL_READ_BUCKET } from '../routes/diagnosis.js';
import { createPropertyCall, grantHousehold, homeowner } from './home-api.js';
import { startIdentityApi } from './identity-api.js';
import { ROOM_FOR_THE_DAY } from './label-reader.js';
import { activateLabelRollout } from './label-rollout.js';
import {
  type LabelAnswer,
  type LabelTruth,
  labelPhoto,
  labelSet,
  reportOf,
  scoresOf,
} from './label-set.js';

/**
 * The label trial (FIX-DIAG-013, box 7; plan D-40): the synthetic label set, read once by the code a
 * real read runs. It stays out of the repository's main line until the owner approved the trial.
 *
 * - Without a word it is a rehearsal: a scripted provider, no key, no money, nothing written.
 * - A paid run needs `--pay first` or `--pay second`, and a word that the limit at the provider is set.
 *   Each run works once; the second only when the first stopped early; there is no third. A run is
 *   written down in two places before its first call: a private note and the record in the repository.
 *   Only one paid run goes at a time, and both belong in one calendar month, as the provider's limit.
 * - Only on this machine, against a database of its own that is dropped after it.
 * - The key comes from one private file. It is never an argument, a setting or a line of output.
 */
export const LABELS_PER_RUN = 14;
/** One US dollar. The reader keeps the most the next call can cost free under it, before it sends. */
export const RUN_LIMIT_MICRO_USD = 1_000_000;
const WORDS = ['first', 'second'] as const;
type RunWord = (typeof WORDS)[number];
const KEY_FILE = 'label-trial-key';
const LIMIT_IS_SET = '--i-saw-the-2-dollar-limit-at-the-provider';
/** Two calls in a row the provider did not take: a wrong key or setting, not a result. */
const REFUSED_IN_A_ROW = 2;

/** Something a person has to put right. Its text is shown, so it never holds a value it was given. */
export class TrialRefusal extends Error {}

/** How a call ended: an answer the platform took, or one of the platform's own three failures. */
interface CallOutcome {
  readonly kind: 'ANSWERED' | 'TIMEOUT' | 'MALFORMED' | 'PROVIDER';
  /** With `PROVIDER`: what the provider answered; absent when there was no connection. */
  readonly status?: number;
}

export interface TrialRead {
  readonly truth: LabelTruth;
  readonly answer: LabelAnswer;
  readonly call: CallOutcome;
  readonly milliseconds: number;
  /** Zero when the provider reported none. */
  readonly inputTokens: number;
}
export interface TrialResult {
  readonly model: string;
  readonly promptChecksum: string;
  readonly reads: readonly TrialRead[];
  /** Why not every label was read; absent for a complete run. */
  readonly stopped?: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** As the limit counts it: a call that reported no use counts at the most it can cost. */
  readonly costMicroUsd: number;
}

/** Reads the set over HTTP, one label after the other, each once. */
export async function runLabelTrial(input: {
  readonly databaseUrl: string;
  readonly apiKey: SecretValue;
  readonly fetch: typeof fetch;
  readonly limitMicroUsd?: number;
  /** Runs when everything on this machine is ready and before the first call. */
  readonly beforeFirstCall?: () => Promise<void>;
  readonly afterEach?: (reads: readonly TrialRead[]) => Promise<void>;
  /** Runs with the whole result, before anything is closed or cleaned up. */
  readonly whenDone?: (result: TrialResult) => Promise<void>;
}): Promise<TrialResult> {
  const set = labelSet();
  if (set.length !== LABELS_PER_RUN)
    throw new TrialRefusal('The label set is not the approved one.');
  const limit = input.limitMicroUsd ?? RUN_LIMIT_MICRO_USD;
  let calls = 0;
  /** The call of the label being read; a late answer still writes into its own. */
  let current: { outcome: CallOutcome; readonly signal: AbortSignal | undefined } | undefined;
  const composition = composeLabelReader(
    {
      apiKey: input.apiKey,
      monthlySpendLimitMicroUsd: limit,
      rate: { limit: LABELS_PER_RUN, windowMs: 3_600_000 },
      day: {
        readsPerPerson: LABELS_PER_RUN,
        readsPerHome: LABELS_PER_RUN,
        reads: LABELS_PER_RUN,
        spendMicroUsd: limit,
        placeholder: false,
      },
      maxPhotoBytes: 5_000_000,
      maxReadsAtOnce: 1,
    },
    {
      fetch: async (url, init) => {
        calls += 1;
        // the limits above already hold this; money gets a second lock
        if (calls > LABELS_PER_RUN) throw new Error('more calls than labels');
        const signal = init?.signal ?? undefined;
        const call: NonNullable<typeof current> = { outcome: { kind: 'TIMEOUT' }, signal };
        current = call;
        try {
          const response = await input.fetch(url, init);
          call.outcome = response.ok
            ? { kind: 'ANSWERED' }
            : { kind: 'PROVIDER', status: response.status };
          return response;
        } catch (error) {
          if (signal?.aborted !== true) call.outcome = { kind: 'PROVIDER' };
          throw error;
        }
      },
    },
  );
  const api = await startIdentityApi({
    databaseUrl: input.databaseUrl,
    // the counts of a day are not what is tried here; the limits of money and reads are, and hold
    labelReading: { ...composition, dayAllowance: ROOM_FOR_THE_DAY.dayAllowance },
    rateLimiter: {
      buckets: [LABEL_READ_BUCKET],
      hit: () => Promise.resolve({ outcome: 'allowed' }),
    },
  });
  try {
    api.authorizer.useReal();
    const home = await homeowner(api);
    const created = await createPropertyCall(api, home.principal, home.householdId);
    if (created.status !== 201) throw new Error('the home of the trial could not be made');
    const propertyId = String(created.data.property_id);
    await grantHousehold(api, propertyId, home.householdId);
    api.diagnosis.consent.grant(home.userId);
    await activateLabelRollout(api.database, composition.runsAs);

    const used = async () => {
      const { rows } = await api.database.transaction((tx) =>
        tx.query<{ input: string; output: string; cost: string }>(
          `SELECT coalesce(sum(p.input_units), 0) AS input, coalesce(sum(p.output_units), 0) AS output,
                  coalesce(sum(coalesce(p.cost_micro_usd, s.cost_ceiling_micro_usd)), 0) AS cost
             FROM diagnosis.label_read_calls s
             LEFT JOIN diagnosis.ai_provider_calls p ON p.id = s.id`,
          [],
        ),
      );
      const [row] = rows;
      if (row === undefined) throw new Error('the cost of the run could not be read');
      return {
        inputTokens: Number(row.input),
        outputTokens: Number(row.output),
        costMicroUsd: Number(row.cost),
      };
    };

    await input.beforeFirstCall?.();
    const reads: TrialRead[] = [];
    let refused = 0;
    let inputTokens = 0;
    let stopped: string | undefined;
    for (const truth of set) {
      current = undefined;
      const started = performance.now();
      const { status, code, data } = await api.call({
        operationId: 'readEquipmentLabel',
        method: 'POST',
        path: `/api/v1/properties/${propertyId}/equipment-label-reads`,
        principal: home.principal,
        key: randomUUID(),
        body: {
          purpose: 'HOMEOWNER_EQUIPMENT',
          photo_base64: labelPhoto(truth.id).toString('base64'),
        },
      });
      const milliseconds = Math.round(performance.now() - started);
      // written inside the call above, which the compiler does not see
      const call = current as { outcome: CallOutcome; signal?: AbortSignal } | undefined;
      if (call === undefined) {
        const full = (await used()).costMicroUsd + composition.callCostCeilingMicroUsd > limit;
        stopped =
          code === 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE' && full
            ? 'The money limit of the run was reached. The next label was not sent.'
            : `The label ${truth.id} was not sent: the platform answered ${String(status)} ${String(code)}.`;
        break;
      }
      if (status !== 200 && code !== 'DIAGNOSIS_LABEL_READ_FAILED') {
        stopped = `After the label ${truth.id} the platform answered ${String(status)} ${String(code)}.`;
        break;
      }
      const { make, model, serial_number: serialNumber } = data;
      const answer = status === 200 ? ({ make, model, serialNumber } as LabelAnswer) : 'FAILED';
      // the provider answered and the platform took nothing from it: too late, or no use
      const outcome: CallOutcome =
        answer === 'FAILED' && call.outcome.kind === 'ANSWERED'
          ? { kind: call.signal?.aborted === true ? 'TIMEOUT' : 'MALFORMED' }
          : call.outcome;
      const before = inputTokens;
      ({ inputTokens } = await used());
      const tokens = inputTokens - before;
      reads.push({ truth, answer, call: outcome, milliseconds, inputTokens: tokens });
      await input.afterEach?.(reads);
      if (tokens > MAX_INPUT_TOKENS) {
        stopped = `The label ${truth.id} took ${String(tokens)} tokens in. The highest cost of a call is counted with ${String(MAX_INPUT_TOKENS)}, so the money limit no longer holds.`;
        break;
      }
      refused = outcome.kind === 'PROVIDER' ? refused + 1 : 0;
      if (refused === REFUSED_IN_A_ROW) {
        const last =
          outcome.status !== undefined
            ? `it answered with status ${String(outcome.status)}`
            : 'there was no connection';
        stopped = `The provider did not take ${String(REFUSED_IN_A_ROW)} calls in a row (${last}). That is a wrong key or setting, not a result.`;
        break;
      }
    }
    const result: TrialResult = {
      model: composition.runsAs.modelKey,
      promptChecksum: composition.runsAs.promptChecksum,
      reads,
      ...(stopped === undefined ? {} : { stopped }),
      ...(await used()),
    };
    await input.whenDone?.(result);
    return result;
  } finally {
    await api.close();
  }
}

const dollars = (microUsd: number) => (microUsd / 1_000_000).toFixed(4);

/** Types and conditions of the set without a single answer: nothing is measured for them. */
function notMeasured(reads: readonly TrialRead[]): string[] {
  return (['equipment', 'condition'] as const).flatMap((by) =>
    [...new Set(labelSet().map((truth) => truth[by]))].filter(
      (name) => !reads.some(({ truth, answer }) => truth[by] === name && answer !== 'FAILED'),
    ),
  );
}

const COMPLETE = '| Complete | yes |';

/** Whether box 7 is met (plan section 14): every label sent, an answer for every type and condition. */
function measured({ reads, stopped }: TrialResult): string {
  if (stopped !== undefined) return 'NO, the run is not complete';
  const missing = notMeasured(reads);
  return missing.length === 0 ? 'yes' : `NO, there is no answer at all for: ${missing.join(', ')}`;
}

const seconds = (milliseconds: number) => (milliseconds / 1000).toFixed(1);

/** Markdown with our own words and numbers only: what the provider answered is untrusted text. */
export function trialReport(
  run: {
    readonly reader: string;
    readonly day: string;
    readonly commit: string;
    readonly rehearsal?: boolean;
  },
  result: TrialResult,
): string {
  const { reads } = result;
  const duration = reads.reduce((sum, { milliseconds }) => sum + milliseconds, 0);
  const mostIn = Math.max(0, ...reads.map(({ inputTokens }) => inputTokens));
  const [totals = ''] = reportOf(
    run.reader,
    reads.map(({ truth, answer }) => [truth, answer] as const),
  ).split('\n- '); // the misses it lists are in the table by label
  return [
    '| What | Value |',
    '| --- | --- |',
    `| Day (UTC) | ${run.day} |`,
    `| Commit | ${run.commit} |`,
    `| Model, effort | ${result.model}, ${LABEL_EFFORT} |`,
    `| Checksum of the prompt | ${result.promptChecksum} |`,
    `| Labels sent | ${String(reads.length)} of ${String(LABELS_PER_RUN)} |`,
    result.stopped === undefined ? COMPLETE : `| Complete | NO. ${result.stopped} |`,
    `| Box 7 is met | ${run.rehearsal === true ? 'NO, this was a rehearsal' : measured(result)} |`,
    `| Tokens in, out, as the provider counted them | ${String(result.inputTokens)}, ${String(result.outputTokens)} |`,
    `| Most tokens in for one label | ${String(mostIn)}; the cost limit assumes at most ${String(MAX_INPUT_TOKENS)} |`,
    `| Cost, a call without a count at its highest | ${dollars(result.costMicroUsd)} US dollars |`,
    `| Duration of all calls | ${seconds(duration)} seconds |`,
    '| What it shows | drawn labels, one reading each, sideways not measured |',
    '',
    '| Label | Type | Condition | Call | make | model | serialNumber | Seconds |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...reads.map(({ truth, answer, call, milliseconds }) => {
      const scores = scoresOf([[truth, answer]]);
      const cells = [
        truth.id,
        truth.equipment,
        truth.condition,
        [call.kind, call.status].join(' ').trim(),
        ...Object.values(scores).map((score) => Object.keys(score).join()),
        seconds(milliseconds),
      ];
      return `| ${cells.join(' | ')} |`;
    }),
    '',
    totals.trimEnd(),
  ].join('\n');
}

/** Refuses everything that is not a person's own machine. */
function assertThisMachine(env: NodeJS.ProcessEnv): string {
  const deployed = Object.keys(env).find((name) => /^(?:CI$|GITHUB_|RAILWAY_)/.test(name));
  if (deployed !== undefined) {
    throw new TrialRefusal(`The trial runs on your own computer only (${deployed} is set here).`);
  }
  if ((env.APP_ENV ?? 'development') !== 'development' || env.NODE_ENV === 'production') {
    throw new TrialRefusal('The trial runs in development only (look at APP_ENV and NODE_ENV).');
  }
  if (env.DATABASE_URL === undefined || !isLocalDatabaseHost(env.DATABASE_URL)) {
    throw new TrialRefusal('DATABASE_URL has to name a PostgreSQL on this computer.');
  }
  const url = new URL(env.DATABASE_URL);
  // of its own for each start: another start never takes the database of a run away
  url.pathname += `__label_trial_${randomUUID().slice(0, 8)}`;
  return url.toString();
}

/** The word of a paid run, or `undefined` for a rehearsal. What was typed is never repeated: it could be a key. */
function wordOf(args: readonly string[]): RunWord | undefined {
  if (args.length === 0) return undefined;
  const word = WORDS.find((one) => one === args[1]);
  const [pay, , limit] = args;
  if (
    args.length > 3 ||
    pay !== '--pay' ||
    word === undefined ||
    (limit ?? LIMIT_IS_SET) !== LIMIT_IS_SET
  ) {
    throw new TrialRefusal(
      `Nothing was started. Type nothing after the command for a rehearsal, or --pay first ${LIMIT_IS_SET}. A key is never typed here; if you typed one, delete it at the provider.`,
    );
  }
  if (limit === undefined) {
    throw new TrialRefusal(
      `Nothing was started. Look at the provider: does the workspace of the key have a monthly limit of 2 US dollars? If you see it there, add ${LIMIT_IS_SET}`,
    );
  }
  return word;
}

/** The key from its private file, which nobody else on the computer can read. */
export async function readTrialKey(folder: string): Promise<SecretValue> {
  const path = join(folder, KEY_FILE);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
    throw new TrialRefusal(
      `There is no key file that can be read at ${path} (a link is not taken).`,
    );
  });
  try {
    const about = await file.stat();
    if (!about.isFile() || about.uid !== process.getuid?.() || (about.mode & 0o077) !== 0) {
      throw new TrialRefusal(`The key file must be yours alone. Run: chmod 600 ${path}`);
    }
    const key = about.size > 1000 ? '' : (await file.readFile('utf8')).trim();
    if (!/^[\w-]{20,}$/.test(key)) {
      throw new TrialRefusal(`${path} has to hold the key on one line and nothing else.`);
    }
    if (key.startsWith('sk-ant-admin')) {
      throw new TrialRefusal(
        'This is an admin key. The trial needs a normal key of its own workspace.',
      );
    }
    return new SecretValue(key);
  } finally {
    await file.close();
  }
}

const noteOf = (folder: string, word: RunWord) => join(folder, `label-trial-${word}-run.json`);

const NOT_RUN = 'Not run.';
const STARTED = 'Started on';
const TO_FILL = 'to be filled in';
const markers = (word: RunWord) =>
  [`<!-- ${word}-run:start -->\n\n`, `\n\n<!-- ${word}-run:end -->`] as const;

/** What the record form says about a run; refuses a form without its place. */
function placeIn(form: string, word: RunWord): string {
  const [start, end] = markers(word);
  const [, after, more] = form.split(start);
  const [place, rest] = after?.split(end) ?? [];
  if (place === undefined || rest === undefined || more !== undefined) {
    throw new TrialRefusal(`The record form has no place for the ${word} run.`);
  }
  return place;
}

export function intoForm(form: string, word: RunWord, text: string): string {
  const [start, end] = markers(word);
  const place = placeIn(form, word);
  return form.replace(`${start}${place}${end}`, () => `${start}${text.trimEnd()}${end}`);
}

type RunState = 'FREE' | 'STOPPED_EARLY' | 'COMPLETE';

/** From the note and the record: either one is enough to say that a run was started, or completed. */
async function stateOf(
  command: TrialCommand,
  form: string,
  word: RunWord,
): Promise<{ readonly state: RunState; readonly month?: string | undefined }> {
  const place = placeIn(form, word);
  const note = await readFile(noteOf(command.folder, word), 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw new TrialRefusal(`The note of the ${word} run cannot be read.`);
  });
  if (place === NOT_RUN && note === undefined) return { state: 'FREE' };
  const complete = place.includes(COMPLETE) || note?.includes('"complete": true') === true;
  return {
    state: complete ? 'COMPLETE' : 'STOPPED_EARLY',
    // both begin with the day of the run
    month: /\d{4}-\d\d(?=-\d\d)/.exec(place === NOT_RUN ? (note ?? '') : place)?.[0],
  };
}

/** A run that was started stays used, whatever became of it. */
async function assertMayStart(command: TrialCommand, word: RunWord, day: string): Promise<string> {
  const form = await readFile(command.form, 'utf8');
  if (form.slice(0, form.indexOf(markers('first')[0])).includes(TO_FILL)) {
    throw new TrialRefusal(
      'The record form has no approval yet. Fill in the yes of the owner and the limit at the provider first.',
    );
  }
  const { state: first, month } = await stateOf(command, form, 'first');
  if (word === 'first' && first !== 'FREE') {
    throw new TrialRefusal(
      'The first run was already started. A second one is there only if the first stopped early.',
    );
  }
  if (word === 'second') {
    if (first === 'FREE') throw new TrialRefusal('There was no first run yet. Use --pay first');
    if (first === 'COMPLETE') {
      throw new TrialRefusal(
        'The first run is complete, so there is no second one. Another run needs a new yes from the owner.',
      );
    }
    if ((await stateOf(command, form, 'second')).state !== 'FREE') {
      throw new TrialRefusal('Both runs were used. Another one needs a new yes from the owner.');
    }
    if (month !== day.slice(0, 7)) {
      throw new TrialRefusal(
        'The first run was in another calendar month (UTC). The limit at the provider counts by the month, so the second one needs a new yes from the owner.',
      );
    }
  }
  return form;
}

/**
 * Keeps every other paid run out until this one has ended, clean-up included. Two locks: one beside
 * the key for another copy of the repository, one beside the record for another home folder.
 */
async function holdLocks(command: TrialCommand): Promise<() => Promise<void>> {
  const held: string[] = [];
  const release = async () => {
    for (const lock of held) await rm(lock, { force: true });
  };
  for (const lock of [join(command.folder, 'label-trial.lock'), `${command.form}.lock`]) {
    try {
      await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      held.push(lock);
    } catch (error) {
      await release();
      throw new TrialRefusal(
        error instanceof Error && 'code' in error && error.code === 'EEXIST'
          ? await whoHolds(lock)
          : `${lock} cannot be written. Is the folder there?`,
      );
    }
  }
  return release;
}

/** A lock is never taken over: after a crash a person removes it, and only then can go on. */
async function whoHolds(lock: string): Promise<string> {
  const pid = Number(await readFile(lock, 'utf8').catch(() => ''));
  let gone = false;
  if (Number.isSafeInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0); // asks only whether it is there
    } catch (error) {
      gone = error instanceof Error && 'code' in error && error.code === 'ESRCH';
    }
  }
  return gone
    ? `A paid run broke off and left its lock. Delete ${lock} and start again.`
    : `Another paid run is still going (${lock}). Wait until it has ended.`;
}

/** Writes the run down in both places, before its first call. The caller holds the locks. */
async function claim(command: TrialCommand, word: RunWord, note: string, day: string) {
  const form = await assertMayStart(command, word, day);
  await writeFile(noteOf(command.folder, word), note, { flag: 'wx', mode: 0o600 });
  await writeFile(command.form, intoForm(form, word, `${STARTED} ${day}, not finished.`));
}

/** Answers every label as printed: it rehearses the command and measures nothing. */
export function rehearsalFetch(): typeof fetch {
  const answers = labelSet().map(({ expected }) => expected);
  let next = 0;
  const clear = (value: string | null) => (value === null ? null : { value, confidence: 'CLEAR' });
  return () => {
    const { make, model, serialNumber } = answers[next++] ?? {};
    const text = JSON.stringify({
      make: clear(make ?? null),
      model: clear(model ?? null),
      serialNumber: clear(serialNumber ?? null),
    });
    return Promise.resolve(
      Response.json({
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 5000, output_tokens: 300 },
      }),
    );
  };
}

export interface TrialCommand {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  /** The private folder of this computer, outside the repository. */
  readonly folder: string;
  /** The record form a paid run fills. */
  readonly form: string;
  /** The commit that runs, or `undefined` when the code differs from it. */
  readonly commit: () => string | undefined;
  /** The provider of a paid run. */
  readonly fetch: typeof fetch;
  readonly write: (text: string) => void;
  readonly now?: () => Date;
  /** Removes the database of the run. */
  readonly dropDatabase?: (databaseUrl: string) => Promise<void>;
}

/** The whole command. Resolves to the exit code. */
export async function labelTrialCommand(command: TrialCommand): Promise<number> {
  const { folder } = command;
  const now = command.now ?? (() => new Date());
  let key = new SecretValue('rehearsal-no-key-needed');
  let release: (() => Promise<void>) | undefined;
  const say = (text: string) => {
    command.write(`${text.replaceAll(key.reveal(), '[key]')}\n`);
  };
  try {
    const databaseUrl = assertThisMachine(command.env);
    const word = wordOf(command.args);
    const startedAt = now().toISOString();
    const day = startedAt.slice(0, 10);
    if (word !== undefined) {
      if (command.env.VITEST !== undefined && command.fetch === globalThis.fetch) {
        throw new TrialRefusal('No test reaches the provider.');
      }
      release = await holdLocks(command);
      await assertMayStart(command, word, day);
      key = await readTrialKey(folder);
    }
    const commit = command.commit();
    if (word !== undefined && commit === undefined) {
      throw new TrialRefusal('The code has changes that are not committed. Commit or undo them.');
    }
    say(
      word === undefined
        ? 'Rehearsal: a scripted provider, no key, no money.'
        : `The ${word} paid run: ${String(LABELS_PER_RUN)} labels, at most ${dollars(RUN_LIMIT_MICRO_USD)} US dollars.`,
    );
    const note = (state: object) => `${JSON.stringify({ startedAt, ...state }, null, 2)}\n`;
    const run: { done?: TrialResult } = {};
    /** Before any clean-up, which could fail: a complete run must never stay "not finished". */
    const whenDone = async (result: TrialResult) => {
      const reader =
        word === undefined
          ? 'a scripted provider: no accuracy is measured'
          : `${result.model}, the ${word} run of the trial`;
      const report = trialReport(
        {
          reader,
          day,
          commit: commit ?? 'with changes not committed',
          rehearsal: word === undefined,
        },
        result,
      );
      say(`\n${report}`);
      if (word !== undefined) {
        // each is tried, also when the other one fails: either is enough to know the run
        const written = await Promise.allSettled([
          writeFile(
            noteOf(folder, word),
            note({ complete: result.stopped === undefined, ...result }),
          ),
          readFile(command.form, 'utf8').then((form) =>
            writeFile(command.form, intoForm(form, word, report)),
          ),
        ]);
        if (written.some(({ status }) => status === 'rejected')) {
          throw new Error(
            'The result could not be written into both places. Keep what is printed above.',
          );
        }
        say(
          `Written into ${command.form}. The answers themselves are in ${noteOf(folder, word)} only.`,
        );
      }
      run.done = result;
    };
    try {
      await provisionIsolatedDatabase(databaseUrl);
      await runLabelTrial({
        databaseUrl,
        apiKey: key,
        fetch: word === undefined ? rehearsalFetch() : command.fetch,
        ...(word === undefined
          ? {}
          : {
              beforeFirstCall: () =>
                claim(command, word, note({ complete: false, reads: [] }), day),
            }),
        afterEach: async (reads) => {
          const last = reads.at(-1);
          say(
            `${String(reads.length)} of ${String(LABELS_PER_RUN)}: ${last?.truth.id ?? ''} ${last?.call.kind ?? ''}`,
          );
          if (word !== undefined) {
            await writeFile(noteOf(folder, word), note({ complete: false, reads }));
          }
        },
        whenDone,
      });
    } catch (error) {
      if (run.done === undefined) throw error;
      say('The run is recorded. Closing it down afterwards failed.');
    } finally {
      await (command.dropDatabase ?? dropIsolatedDatabase)(databaseUrl).catch(() => {
        say(
          `The database ${new URL(databaseUrl).pathname.slice(1)} could not be removed. It holds the made-up home only; remove it by hand.`,
        );
      });
    }
    return run.done?.stopped === undefined ? 0 : 1;
  } catch (error) {
    say(error instanceof Error ? error.message : 'The trial failed.');
    return 1;
  } finally {
    await release?.();
  }
}
