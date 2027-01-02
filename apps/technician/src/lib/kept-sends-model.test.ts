import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type TestDevice, testDevice } from './device.test-support';
import { clearKeptSends } from './kept-sends';
import { shownAfterSave } from './offline-findings';
import { OFFLINE_QUEUE_STORAGE_KEY, createOfflineQueue } from './offline-queue';
import { createAppReplayGate } from './pwa/replay-gate';
import { createPageSends } from './shown-send';

/**
 * FIX-TECH-017 section 10, every step together: two pages of the app and a tab of the earlier build over
 * one device, with the real queue, replayer and update gate. The steps of a run are saving, the app's own
 * round, "Send now", "Forget it", signing out, opening a page again, a new build, and the earlier tab
 * reading and writing its list. At one call of the storage in the run the device fails (that call alone,
 * or everything for a while), or the other page does something in that moment.
 *
 * The model does not repeat the code: after every step it asks what the person was told, what went out
 * and what the device really holds, and five rules compare them.
 */
const A = '44444444-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const T0 = Date.parse('2030-01-05T15:00:00.000Z');
const ENTRY = `fixora-technician-send.v1/${OFFLINE_QUEUE_STORAGE_KEY}/${A}/`;
const READY = `fixora-technician-ready.v1/${OFFLINE_QUEUE_STORAGE_KEY}/${A}/`;
const MARK = `fixora-technician-gone.v1/${OFFLINE_QUEUE_STORAGE_KEY}/${A}/`;
const ENDED = 'fixora-technician-ended.v1/';

const STEPS = [
  'save 1',
  'save 2',
  'round 1',
  'round 2',
  'send 1',
  'send 2',
  'forget 1',
  'forget 2',
  'sign out',
  'open 1',
  'open 2',
  'new build',
  'old reads',
  'old writes',
] as const;
type Step = (typeof STEPS)[number];
/** What happens at one call of the storage. */
type Fault =
  | 'call'
  | 'outage'
  /** Nothing can be read; what is written or removed works. */
  | 'reads'
  | 'writes'
  | 'full'
  | 'other forgets'
  | 'other sends'
  | 'sign out'
  | 'new build';
const FAULTS: readonly Fault[] = [
  'call',
  'outage',
  'reads',
  'writes',
  'full',
  'other forgets',
  'other sends',
  'sign out',
  'new build',
];
const LASTING: readonly Fault[] = ['outage', 'reads', 'writes', 'full'];
interface Plan {
  readonly steps: readonly Step[];
  /** The first step of the run finds a finding in the list of the earlier build. */
  readonly earlier: boolean;
  readonly answers: readonly ('none' | 'expired' | 'saved' | 'new build')[];
  readonly fault?:
    { readonly at: number; readonly kind: Fault; readonly lasts: 'step' | 'run' } | undefined;
}

const operation = (key: string, words: string) => ({
  operation_id: key,
  operation_type: 'service.record_finding',
  operation_version: 1,
  entity_type: 'WorkOrder',
  entity_id: WORK_ORDER,
  expected_entity_version: 3,
  created_at: '2030-01-05T14:00:00.000Z',
  payload: {
    expected_version: 3,
    description: words,
    observed_at: '2030-01-05T14:00:00.000Z',
    supersedes_finding_id: null,
  },
  subject_id: REQUEST,
  owner_id: A,
  correlation_id: 'cccccccc-aaaa-4aaa-8aaa-000000000001',
  status: 'QUEUED',
});

async function play(plan: Plan): Promise<{ broken: string[]; calls: number }> {
  const truth = testDevice();
  const broken: string[] = [];
  const say = (what: string): void => void broken.push(what);
  let nextId = 0;
  const generateId = (): string =>
    `aaaaaaaa-aaaa-4aaa-8aaa-${String((nextId += 1)).padStart(12, '0')}`;

  // what the person was told, by key
  const words = new Map<string, string>();
  const toldKept = new Set<string>();
  const toldNotKept = new Set<string>();
  const forgotten = new Set<string>();
  /** The person asked, whatever the page could say of it. */
  const askedToForget = new Set<string>();
  const answered = new Set<string>();
  /** What the person had saved when they signed out: it ends there. */
  const signedOut = new Set<string>();
  /** The page told that it is not there and that it does not know why: the next Save is a new decision. */
  const toldMissing = new Set<string>();
  /** Kept by this page's memory alone when it was told. */
  const onPageOnly = new Map<string, Page>();
  const tapped = new Set<string>();
  const wentOut = new Map<string, Set<string>>();
  const answers = [...plan.answers];

  let calls = 0;
  let outage: Fault | undefined;
  let acting = false; // what happens inside a fault has none of its own
  const earlier = { list: null as string | null };
  let faultSeen = false;

  const watched = (device: TestDevice, mine: 0 | 1): TestDevice => {
    const before = (grows: boolean, writes: boolean): void => {
      if (acting) return;
      calls += 1;
      const { fault } = plan;
      if (calls === fault?.at) {
        faultSeen = true;
        if (fault.kind === 'call') throw new Error('SecurityError');
        if (LASTING.includes(fault.kind)) outage = fault.kind;
        else if (fault.kind === 'new build') for (const each of pages) each.build.stale = true;
        else {
          acting = true;
          try {
            if (fault.kind === 'other forgets') forget(mine === 0 ? 1 : 0);
            else if (fault.kind === 'other sends') {
              // the other page's own round got as far as the answer
              if (pages[mine === 0 ? 1 : 0].build.stale || !pages[mine === 0 ? 1 : 0].open) return;
              for (const op of pages[mine === 0 ? 1 : 0].queue.list(A)) {
                const other = pages[mine === 0 ? 1 : 0];
                const stands = other.queue.standing(A, op.operation_id);
                // one that is not confirmed goes with the person's tap there
                if (stands !== 'stored' && stands !== 'provisional') continue;
                request(op.operation_id, op.payload.description, other, stands === 'provisional');
                answered.add(op.operation_id);
                other.queue.remove(op.operation_id, A);
              }
            } else signOut();
          } finally {
            acting = false;
          }
        }
      }
      if (outage === 'outage') throw new Error('SecurityError');
      if (outage === 'reads' && !writes) throw new Error('SecurityError');
      if (outage === 'writes' && writes) throw new Error('QuotaExceededError');
      if (outage === 'full' && grows) throw new Error('QuotaExceededError');
    };
    return {
      ...device,
      get length() {
        before(false, false);
        return device.length;
      },
      key: (index) => device.key(index),
      getItem: (name) => {
        before(false, false);
        return device.getItem(name);
      },
      setItem: (name, value) => {
        before(true, true);
        device.setItem(name, value);
      },
      removeItem: (name) => {
        before(false, true);
        device.removeItem(name);
      },
    };
  };

  interface Page {
    readonly n: 0 | 1;
    readonly storage: TestDevice;
    readonly kept: ReturnType<typeof createPageSends>;
    readonly queue: ReturnType<typeof createOfflineQueue>;
    readonly replayer: ReturnType<typeof createAppReplayGate>['replayer'];
    readonly build: { stale: boolean };
    readonly tap: { on: boolean };
    /** The words in the form, kept there as long as the page says that they were not taken. */
    draft: string | undefined;
    /** "Forget it" was pressed here and not confirmed. */
    readonly held: Set<string>;
    open: boolean;
  }

  const request = (key: string, text: string, from: Page, byTap: boolean): void => {
    if (forgotten.has(key)) say('a request after a confirmed Forget');
    if (toldNotKept.has(key) && !byTap && !tapped.has(key))
      say('sent by the app although the person was told that it was not kept');
    if (from.build.stale) say('a request from a replaced build');
    if (from.held.has(key) && !byTap) say('sent by the page that was asked to forget it');
    if (byTap) {
      tapped.add(key);
      from.held.delete(key);
    }
    const keys = wentOut.get(text) ?? new Set<string>();
    wentOut.set(text, keys.add(key));
    // after "Forget it", or after "it is not there, check first", the same words are a new decision
    const own = [...keys].filter((each) => !askedToForget.has(each) && !toldMissing.has(each));
    if (own.length > 1)
      say('two keys for one finding');
  };

  const open = (n: 0 | 1): Page => {
    const storage = watched(truth.tab(), n);
    const kept = createPageSends();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId, kept });
    const build = { stale: false };
    const tap = { on: false };
    const withRenewal = async <T>(run: () => Promise<T>, expired: (a: T) => boolean) => {
      const first = await run();
      return expired(first) ? run() : first;
    };
    const { replayer } = createAppReplayGate({
      replayer: {
        api: {
          call: (
            name: string,
            input: { idempotencyKey: string; body: { description: string } },
          ) => {
            if (build.stale) say('a request from a replaced build');
            if (name === 'getOrganizationMemberships')
              return Promise.resolve({ ok: true, status: 200, data: { user_id: A } });
            request(input.idempotencyKey, input.body.description, page, tap.on);
            const answer = answers.shift() ?? 'none';
            if (answer === 'saved') {
              answered.add(input.idempotencyKey);
              // as the screen does (`shownAfterReplay`)
              if (page.draft === input.body.description) page.draft = undefined;
              return Promise.resolve({ ok: true, status: 201, data: {} });
            }
            // no answer, and a new build took over while it was waited for
            if (answer === 'new build') build.stale = true;
            const failure =
              answer !== 'expired'
                ? { kind: 'network', correlationId: 'n' }
                : {
                    kind: 'api',
                    status: 401,
                    code: 'AUTH_CREDENTIAL_EXPIRED',
                    message: '',
                    retryable: false,
                    details: {},
                    correlationId: 'n',
                  };
            return Promise.resolve({ ok: false, failure } as ApiResult<never>);
          },
        } as never,
        session: {
          withRenewal,
          getState: () => ({ status: page.open ? 'signed_in' : 'signed_out' }),
          bind: () => ({ withRenewal, current: () => page.open }),
        } as never,
        queue,
        command: { sleep: () => Promise.resolve(), attempts: 2 },
      },
      updates: { getSnapshot: () => build },
      report: () => undefined,
    });
    const page: Page = {
      n,
      storage,
      kept,
      queue,
      replayer,
      build,
      tap,
      draft: undefined,
      held: new Set(),
      open: true,
    };
    return page;
  };

  const inEarlierList = (key: string): boolean =>
    truth.getItem(OFFLINE_QUEUE_STORAGE_KEY)?.includes(key) === true;
  const holds = (key: string): boolean =>
    truth.has(ENTRY + key) ||
    (inEarlierList(key) && !truth.has(MARK + key) && !truth.has(ENDED + key));

  const save = (page: Page): void => {
    // the same words again as long as the page said that they were not taken
    const text = page.draft ?? `Finding ${String(nextId + 1)} of page ${String(page.n)}`;
    const firstId = nextId;
    const made = page.queue.enqueue({
      type: 'service.record_finding',
      subjectId: REQUEST,
      ownerId: A,
      entityId: WORK_ORDER,
      payload: { ...operation('', text).payload },
    });
    for (let n = firstId + 1; n <= nextId; n += 1)
      words.set(`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, text);
    if (made.kind === 'refused') throw new Error('a well-formed finding was refused');
    // what the screen does with it is the screen's own function; whether that is right is judged here
    const shown = shownAfterSave(made, (op) => page.queue.standing(A, op.operation_id));
    if (shown.kind === 'waiting' && shown.empties) {
      const key = shown.operation.operation_id;
      const somewhere =
        holds(key) || page.queue.standing(A, key) === 'memory' || answered.has(key);
      // signed out, or ended by the other page, in this very moment
      const ended = !page.open || askedToForget.has(key);
      if (words.get(key) !== text) say('the form was emptied for other words');
      if (!somewhere && !ended) say('the words left the form, and nothing holds them');
      page.draft = undefined;
    } else page.draft = text;
    if (made.kind === 'queued' && shown.kind === 'waiting') {
      const key = made.operation.operation_id;
      if (!page.open) return;
      toldKept.add(key);
      if (page.queue.standing(A, key) === 'memory') onPageOnly.set(key, page);
      if (made.sure && truth.has(ENTRY + key) && !truth.has(READY + key))
        say('said to be kept, and the app would not send it');
      return;
    }
    if (shown.kind === 'words_stay' && shown.say === 'missing')
      for (const [key, its] of words) if (its === text) toldMissing.add(key);
    // the ids of these words that were never told as kept
    for (const [key, its] of words) if (its === text && !toldKept.has(key)) toldNotKept.add(key);
  };

  function forget(n: 0 | 1): void {
    const page = pages[n];
    const [shown] = page.queue.list(A);
    if (shown === undefined) return;
    const key = shown.operation_id;
    askedToForget.add(key);
    if (!page.queue.forget(key, A)) {
      page.held.add(key);
      return;
    }
    if (holds(key)) say('said to be forgotten, and the device holds it');
    if (earlierKeys.has(key) && !truth.has(MARK + key) && !truth.has(ENDED + key))
      say('said to be forgotten, and the earlier build can bring it back');
    forgotten.add(key);
  }

  function signOut(): void {
    const faultBefore = faultSeen;
    for (const key of toldKept) signedOut.add(key);
    for (const page of pages) {
      page.open = false;
      clearKeptSends(OFFLINE_QUEUE_STORAGE_KEY, page.storage, page.kept, T0);
      page.replayer.clear();
    }
    // what leaves only a random id behind needs one write of its own; a device that refuses it in that
    // moment keeps nothing at all (the plan, 10.6)
    const refused = outage !== undefined || (faultSeen && !faultBefore);
    for (const key of earlierKeys)
      if (!truth.has(ENDED + key)) {
        // one that was answered may go out again: the same key gets the same answer
        if (!refused && !unmarked.has(key) && !answered.has(key))
          say('a sign-out left the earlier build able to bring one back');
        unmarked.add(key);
        forgotten.delete(key);
      }
    if (!faultSeen || (outage === undefined && plan.fault?.kind !== 'call')) {
      if (truth.text().includes(A)) say('the person is still named after a sign-out');
      // everything of the person ended here
      for (const key of [...toldKept, ...earlierKeys])
        if (!earlierKeys.has(key) || truth.has(ENDED + key)) forgotten.add(key);
    }
  }

  const earlierKeys = new Set<string>();
  /** Ended by a sign-out that the device let leave nothing behind. */
  const unmarked = new Set<string>();
  if (plan.earlier) {
    const key = 'bbbbbbbb-aaaa-4aaa-8aaa-000000000001';
    earlierKeys.add(key);
    words.set(key, 'From the earlier build');
    truth.setItem(
      OFFLINE_QUEUE_STORAGE_KEY,
      JSON.stringify({ version: 1, operations: [operation(key, 'From the earlier build')] }),
    );
    earlier.list = truth.getItem(OFFLINE_QUEUE_STORAGE_KEY);
  }

  const pages: [Page, Page] = [open(0), open(1)];
  for (const step of plan.steps) {
    // a device that failed for a moment works again at the next step
    if (plan.fault?.lasts === 'step') outage = undefined;
    const n = step.endsWith('2') ? 1 : 0;
    const page = pages[n];
    if (step.startsWith('open')) {
      pages[n] = open(n);
      continue;
    }
    if (step === 'new build') {
      for (const each of pages) each.build.stale = true;
      continue;
    }
    if (step === 'old reads') {
      earlier.list = truth.getItem(OFFLINE_QUEUE_STORAGE_KEY);
      continue;
    }
    if (step === 'old writes') {
      if (earlier.list !== null) truth.setItem(OFFLINE_QUEUE_STORAGE_KEY, earlier.list);
      continue;
    }
    if (step === 'sign out') {
      signOut();
      continue;
    }
    if (!page.open) continue;
    if (step.startsWith('save')) save(page);
    else if (step.startsWith('forget')) forget(n);
    else if (step.startsWith('round')) await page.replayer.replay();
    else {
      const [shown] = page.queue.list(A);
      if (shown === undefined) continue;
      page.tap.on = true;
      await page.replayer.replay([shown.operation_id]);
      page.tap.on = false;
    }
  }

  // the device works again: nothing that was told as kept is lost, and no name is left over
  outage = undefined;
  acting = true;
  const last = open(0);
  const kept = last.queue.list(A).map((op) => op.operation_id);
  for (const key of toldKept) {
    if (kept.includes(key) || askedToForget.has(key) || answered.has(key) || signedOut.has(key))
      continue;
    // one that only a page held is lost with that page, and that page had said so
    const only = onPageOnly.get(key);
    if (only !== undefined && !pages.includes(only)) continue;
    if (!pages.some((page) => page.queue.list(A).some((op) => op.operation_id === key)))
      say('told as kept, and lost');
  }
  for (const key of kept) if (forgotten.has(key)) say('a forgotten finding is shown again');
  last.queue.list(A);
  for (const name of truth.keys())
    if (name.startsWith(READY) && !truth.has(name.replace(READY, ENTRY)))
      say('a name is left over');
  return { broken, calls };
}

const described = ({ steps, earlier, answers, fault }: Plan): string =>
  `${earlier ? '[earlier list] ' : ''}${steps.join(', ')} | ${answers.join(',')} | ${
    fault === undefined
      ? 'no fault'
      : `${fault.kind} at ${String(fault.at)}, for the ${fault.lasts}`
  }`;

/** Numbers that look random and are the same in every run. */
const numbers = (seed: number): ((below: number) => number) => {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
};

const ANSWERS: readonly Plan['answers'][] = [
  [],
  ['expired'],
  ['saved'],
  ['none', 'saved'],
  ['new build'],
];

/** MODEL_ALL=1: at every single call; otherwise at every fifth, which takes a fifth of the time. */
const EVERY = process.env.MODEL_ALL === '1' ? 1 : 5;
let started = 0;
/** Plays a run without a fault, then with every fault at the calls of the storage in it. */
async function everywhere(plan: Plan, every: number, found: Map<string, string>): Promise<number> {
  const quiet = await play(plan);
  const note = (broken: readonly string[], at: Plan): void => {
    for (const rule of broken) {
      const before = found.get(rule);
      const now = described(at);
      if (before === undefined || now.length < before.length) found.set(rule, now);
    }
  };
  note(quiet.broken, plan);
  let runs = 1;
  for (const kind of FAULTS)
    for (const lasts of LASTING.includes(kind) ? (['step', 'run'] as const) : (['run'] as const))
      // another first call for each kind and plan, so together they come to every one
      for (let at = 1 + ((started += 1) % every); at <= quiet.calls; at += every) {
        const faulty = { ...plan, fault: { at, kind, lasts } };
        note((await play(faulty)).broken, faulty);
        runs += 1;
      }
  return runs;
}

describe('every step, with the storage failing at every call', () => {
  it('two steps and what follows from them: no rule is broken', async () => {
    const found = new Map<string, string>();
    let runs = 0;
    for (const earlier of [false, true])
      for (const first of earlier ? STEPS : (['save 1'] as const))
        for (const second of STEPS)
          for (const answers of [[], ['expired'], ['saved'], ['new build']] as const)
            runs += await everywhere(
              {
                steps: [first, second, 'save 1', 'round 1', 'old writes', 'open 2', 'round 2'],
                earlier,
                answers,
              },
              EVERY,
              found,
            );
    expect(runs).toBeGreaterThan(1000);
    expect(Object.fromEntries(found)).toEqual({});
  }, 120_000);

  it('longer runs, picked by the same numbers every time: no rule is broken', async () => {
    const found = new Map<string, string>();
    const pick = numbers(Number(process.env.MODEL_SEED ?? '959'));
    let runs = 0;
    for (let n = 0; n < Number(process.env.MODEL_RUNS ?? '150'); n += 1)
      runs += await everywhere(
        {
          steps: Array.from({ length: 3 + pick(6) }, () => STEPS[pick(STEPS.length)] ?? 'save 1'),
          earlier: pick(3) === 0,
          answers: ANSWERS[pick(ANSWERS.length)] ?? [],
        },
        1 + pick(7),
        found,
      );
    expect(runs).toBeGreaterThan(1000);
    expect(Object.fromEntries(found)).toEqual({});
  }, 120_000);
});
