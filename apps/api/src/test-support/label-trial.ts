import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { SecretValue } from '@fixora/platform-config';
import {
  dropIsolatedDatabase,
  isLocalDatabaseHost,
  provisionIsolatedDatabase,
} from '@fixora/platform-database/testing-isolation';

import { composeLabelReader } from '../label-reading/index.js';
import { LABEL_READ_BUCKET } from '../routes/diagnosis.js';
import { createPropertyCall, grantHousehold, homeowner } from './home-api.js';
import { startIdentityApi } from './identity-api.js';
import { ROOM_FOR_THE_DAY } from './label-reader.js';
import { activateLabelRollout } from './label-rollout.js';
import { type LabelAnswer, type LabelTruth, labelPhoto, labelSet, reportOf } from './label-set.js';

/**
 * The label trial (FIX-DIAG-013, box 7; plan D-40): the synthetic label set, read once by the code a
 * real read runs. It stays out of the repository's main line until the owner approved the trial.
 *
 * - Without a word it is a rehearsal: a scripted provider, no key, no money, nothing written.
 * - A paid run needs `--pay first` or `--pay second`. Each word works once; there is no third.
 * - Only on this machine, against a database made for the run and dropped after it.
 * - The key comes from one private file. It is never an argument, a setting or a line of output.
 */
export const LABELS_PER_RUN = 14;
/** One US dollar. The reader keeps the most the next call can cost free under it, before it sends. */
export const RUN_LIMIT_MICRO_USD = 1_000_000;
const WORDS = ['first', 'second'] as const;
type RunWord = (typeof WORDS)[number];
const KEY_FILE = 'label-trial-key';
/** Two calls in a row the provider did not take: a wrong key or setting, not a result. */
const REFUSED_IN_A_ROW = 2;

/** Something a person has to put right. Its text is shown, so it never holds a value it was given. */
export class TrialRefusal extends Error {}

type CallOutcome =
  | { readonly kind: 'ANSWERED' }
  | { readonly kind: 'TIMED_OUT' }
  /** `status` is absent when there was no answer at all (no connection). */
  | { readonly kind: 'REFUSED'; readonly status?: number };

export interface TrialRead {
  readonly truth: LabelTruth;
  readonly answer: LabelAnswer;
  readonly call: CallOutcome;
  readonly milliseconds: number;
}
export interface TrialResult {
  readonly model: string;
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
        const call: NonNullable<typeof current> = { outcome: { kind: 'TIMED_OUT' }, signal };
        current = call;
        try {
          const response = await input.fetch(url, init);
          call.outcome = response.ok
            ? { kind: 'ANSWERED' }
            : { kind: 'REFUSED', status: response.status };
          return response;
        } catch (error) {
          if (signal?.aborted !== true) call.outcome = { kind: 'REFUSED' };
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
      // the answer began and did not end in time
      const cutShort =
        answer === 'FAILED' && call.outcome.kind === 'ANSWERED' && call.signal?.aborted === true;
      const outcome: CallOutcome = cutShort ? { kind: 'TIMED_OUT' } : call.outcome;
      reads.push({ truth, answer, call: outcome, milliseconds });
      await input.afterEach?.(reads);
      refused = outcome.kind === 'REFUSED' ? refused + 1 : 0;
      if (refused === REFUSED_IN_A_ROW) {
        const last =
          outcome.kind === 'REFUSED' && outcome.status !== undefined
            ? `it answered with status ${String(outcome.status)}`
            : 'there was no connection';
        stopped = `The provider did not take ${String(REFUSED_IN_A_ROW)} calls in a row (${last}). That is a wrong key or setting, not a result.`;
        break;
      }
    }
    return {
      model: composition.runsAs.modelKey,
      reads,
      ...(stopped === undefined ? {} : { stopped }),
      ...(await used()),
    };
  } finally {
    await api.close();
  }
}

const dollars = (microUsd: number) => (microUsd / 1_000_000).toFixed(4);

/** Markdown with our own words and numbers only: what the provider answered is untrusted text. */
export function trialReport(reader: string, day: string, result: TrialResult): string {
  const { reads, stopped } = result;
  const timedOut = reads.filter(({ call }) => call.kind === 'TIMED_OUT').length;
  const refused = reads.filter(({ call }) => call.kind === 'REFUSED').length;
  const times = reads.map(({ milliseconds }) => milliseconds).sort((a, b) => a - b);
  const seconds = (ms: number | undefined) => ((ms ?? 0) / 1000).toFixed(1);
  return [
    '| What | Value |',
    '| --- | --- |',
    `| Day (UTC) | ${day} |`,
    `| Model | ${result.model} |`,
    `| Labels sent | ${String(reads.length)} of ${String(LABELS_PER_RUN)} |`,
    `| Complete | ${stopped === undefined ? 'yes' : `NO, so box 7 stays open. ${stopped}`} |`,
    `| No answer in time | ${String(timedOut)} |`,
    `| Not taken by the provider | ${String(refused)} |`,
    `| Tokens in, out | ${String(result.inputTokens)}, ${String(result.outputTokens)} |`,
    `| Cost as the limit counts it | ${dollars(result.costMicroUsd)} US dollars |`,
    `| Seconds for one label: middle, longest | ${seconds(times[Math.floor(times.length / 2)])}, ${seconds(times.at(-1))} |`,
    '',
    reportOf(
      reader,
      reads.map(({ truth, answer }) => [truth, answer] as const),
    ),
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
  url.pathname += '__label_trial';
  return url.toString();
}

/** The word of a paid run, or `undefined` for a rehearsal. What was typed is never repeated: it could be a key. */
function wordOf(args: readonly string[]): RunWord | undefined {
  if (args.length === 0) return undefined;
  const word = WORDS.find((one) => one === args[1]);
  if (args.length !== 2 || args[0] !== '--pay' || word === undefined) {
    throw new TrialRefusal(
      'Nothing was started. Type nothing after the command for a rehearsal, or --pay first, or --pay second. A key is never typed here; if you typed one, delete it at the provider.',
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
const exists = (path: string) =>
  readFile(path).then(
    () => true,
    () => false,
  );

/** A word that was used stays used, whatever became of its run. */
async function assertWordIsFree(folder: string, word: RunWord): Promise<void> {
  if (await exists(noteOf(folder, word))) {
    throw new TrialRefusal(
      word === 'first'
        ? 'The first run was already started. The one that is left needs the word: --pay second'
        : 'Both runs were used. Another one needs a new yes from the owner.',
    );
  }
  if (word === 'second' && !(await exists(noteOf(folder, 'first')))) {
    throw new TrialRefusal('There was no first run yet. Use --pay first');
  }
}

const markers = (word: RunWord) =>
  [`<!-- ${word}-run:start -->`, `<!-- ${word}-run:end -->`] as const;
const NOT_RUN = 'Not run.';

/** Puts a report into the record form; refuses a place that is gone or already filled. */
export function intoForm(form: string, word: RunWord, report: string): string {
  const [start, end] = markers(word);
  const empty = `${start}\n\n${NOT_RUN}\n\n${end}`;
  if (form.split(empty).length !== 2) {
    throw new TrialRefusal(`The record form has no empty place for the ${word} run.`);
  }
  return form.replace(empty, () => `${start}\n\n${report.trimEnd()}\n\n${end}`);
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
  /** The provider of a paid run. */
  readonly fetch: typeof fetch;
  readonly write: (text: string) => void;
  readonly now?: () => Date;
}

/** The whole command. Resolves to the exit code. */
export async function labelTrialCommand(command: TrialCommand): Promise<number> {
  const { folder } = command;
  const now = command.now ?? (() => new Date());
  let key = new SecretValue('rehearsal-no-key-needed');
  const say = (text: string) => {
    command.write(`${text.replaceAll(key.reveal(), '[key]')}\n`);
  };
  try {
    const databaseUrl = assertThisMachine(command.env);
    const word = wordOf(command.args);
    if (word !== undefined) {
      if (command.env.VITEST !== undefined && command.fetch === globalThis.fetch) {
        throw new TrialRefusal('No test reaches the provider.');
      }
      await assertWordIsFree(folder, word);
      intoForm(await readFile(command.form, 'utf8'), word, '');
      key = await readTrialKey(folder);
    }
    say(
      word === undefined
        ? 'Rehearsal: a scripted provider, no key, no money.'
        : `The ${word} paid run: ${String(LABELS_PER_RUN)} labels, at most ${dollars(RUN_LIMIT_MICRO_USD)} US dollars.`,
    );
    const startedAt = now().toISOString();
    const note = (state: object) => `${JSON.stringify({ startedAt, ...state }, null, 2)}\n`;
    await provisionIsolatedDatabase(databaseUrl);
    let result: TrialResult;
    try {
      result = await runLabelTrial({
        databaseUrl,
        apiKey: key,
        fetch: word === undefined ? rehearsalFetch() : command.fetch,
        ...(word === undefined
          ? {}
          : {
              beforeFirstCall: async () => {
                // `wx`: of two runs started at once, one is refused here, before it has sent anything
                await writeFile(noteOf(folder, word), note({ finished: false, reads: [] }), {
                  flag: 'wx',
                  mode: 0o600,
                }).catch(() =>
                  assertWordIsFree(folder, word).then(() => {
                    throw new TrialRefusal(`${folder} cannot be written to. Nothing was sent.`);
                  }),
                );
              },
            }),
        afterEach: async (reads) => {
          const last = reads.at(-1);
          say(
            `${String(reads.length)} of ${String(LABELS_PER_RUN)}: ${last?.truth.id ?? ''} ${last?.call.kind ?? ''}`,
          );
          if (word !== undefined) {
            await writeFile(noteOf(folder, word), note({ finished: false, reads }));
          }
        },
      });
    } finally {
      await dropIsolatedDatabase(databaseUrl);
    }
    const reader =
      word === undefined
        ? 'a scripted provider: no accuracy is measured'
        : `${result.model}, the ${word} run of the trial`;
    const report = trialReport(reader, startedAt.slice(0, 10), result);
    say(`\n${report}`);
    if (word !== undefined) {
      await writeFile(noteOf(folder, word), note({ finished: true, ...result }));
      await writeFile(command.form, intoForm(await readFile(command.form, 'utf8'), word, report));
      say(
        `Written into ${command.form}. The answers themselves are in ${noteOf(folder, word)} only.`,
      );
    }
    return result.stopped === undefined ? 0 : 1;
  } catch (error) {
    say(error instanceof Error ? error.message : 'The trial failed.');
    return 1;
  }
}
