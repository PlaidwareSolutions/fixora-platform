import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { type TestDevice, testDevice } from './device.test-support';
import { FINDING_INTENTS_STORAGE_KEY, createFindingIntentStore } from './finding-intents';
import type { FindingBody, FindingIntent } from './finding-intents';
import { clearKeptSends, maySend } from './kept-sends';
import {
  earlierTry,
  recordAsNew,
  routeSave,
  sameWords,
  shownAfterSave,
  toldEarlierTries,
} from './offline-findings';
import { OFFLINE_QUEUE_STORAGE_KEY, createOfflineQueue } from './offline-queue';
import { createAppReplayGate } from './pwa/replay-gate';
import { createPageSends } from './shown-send';

/**
 * FIX-TECH-017 section 10, every step together: two pages of the app and a tab of the earlier build over
 * one device, with the real stores, replayer and update gate. The steps of a run are saving offline and
 * online, the app's own round, "Send now", "Check with Fixora", "Record it as a new finding", "Forget it",
 * signing out, opening a page again, a new build, and the earlier tab reading and writing its list. At one
 * call of the storage in the run the device fails (that call alone, or everything for a while), or the
 * other page does something in that moment.
 *
 * The first rule: Fixora holds one record of each finding, whichever page, connection or send id it came
 * by, unless the person decided otherwise ("Forget it", "Record it as a new finding"). A request without an
 * answer counts as recorded, because it may be. The other rules compare what the person was told, what
 * went out and what the device really holds after every step. The model does not repeat the code.
 */
const A = '44444444-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const T0 = Date.parse('2030-01-05T15:00:00.000Z');
const ENTRY = `fixora-technician-send.v1/${OFFLINE_QUEUE_STORAGE_KEY}/${A}/`;
const SENT = `fixora-technician-send.v1/${FINDING_INTENTS_STORAGE_KEY}/${A}/`;
const READY = `fixora-technician-ready.v1/${OFFLINE_QUEUE_STORAGE_KEY}/${A}/`;
const MARK = `fixora-technician-gone.v1/${OFFLINE_QUEUE_STORAGE_KEY}/${A}/`;
const ENDED = 'fixora-technician-ended.v1/';

const STEPS = [
  'save 1',
  'save 2',
  'online 1',
  'online 2',
  'check 1',
  // and "Forget it" on that page, refused by the device, while the person is read or between two tries
  'tap, forget at the read 1',
  'tap, forget at the try 1',
  'check, forget at the try 1',
  'check 2',
  'anew 1',
  'anew 2',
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
  /** "Forget it" was confirmed by the page: the words are the person's to decide on again. */
  const askedToForget = new Set<string>();
  /** The same, also when the page could not confirm it: it may be gone. */
  const pressedForget = new Set<string>();
  /** The pages where "Forget it" was confirmed, by key. */
  const forgottenOn = new Map<string, Set<number>>();
  const answered = new Set<string>();
  /** What the person had saved when they signed out: it ends there. */
  const signedOut = new Set<string>();
  /** The person said of these words that they are another finding; every id they had until then. */
  const decided = new Set<string>();
  /** Kept by this page's memory alone when it was told. */
  const onPageOnly = new Map<string, Page>();
  const tapped = new Set<string>();
  /** What Fixora may hold: the send ids that reached it, by finding. The same id is one record. */
  const recorded = new Map<string, Set<string>>();
  const answers = [...plan.answers];

  let calls = 0;
  let outage: Fault | undefined;
  /** The device refuses the "Forget it" that comes during a send. */
  let refusing = false;
  let acting = false; // what happens inside a fault has none of its own
  const earlier = { list: null as string | null };
  let faultSeen = false;

  const watched = (device: TestDevice, mine: 0 | 1): TestDevice => {
    const before = (grows: boolean, writes: boolean): void => {
      if (refusing && writes) throw new Error('QuotaExceededError');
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
                record(op.operation_id, op.payload.description);
                answered.add(op.operation_id);
                other.queue.remove(op.operation_id, A);
                if (other.draft === op.payload.description) other.draft = undefined;
              }
              // and the person checked what had been sent online
              const other = pages[mine === 0 ? 1 : 0];
              for (const intent of other.sent.list(A)) {
                const text = (intent.body as FindingBody).description;
                wanted(other, intent.idempotencyKey);
                other.sent.takeBack(A, intent.idempotencyKey);
                request(intent.idempotencyKey, text, other, true, true);
                record(intent.idempotencyKey, text);
                answered.add(intent.idempotencyKey);
                other.sent.resolve(REQUEST, intent.idempotencyKey, A);
                if (other.draft === text) other.draft = undefined;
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
    /** What was sent online and has no answer. */
    readonly sent: ReturnType<typeof createFindingIntentStore>;
    /** When this page's own "Forget it" comes while its send is under way. */
    during: 'read' | 'try' | undefined;
    /** The words the page offers "Record it as a new finding" for. */
    tried: string | undefined;
    /** Whether its last Save was online: the next "Record it as a new finding" is too. */
    online: boolean;
    readonly replayer: ReturnType<typeof createAppReplayGate>['replayer'];
    readonly build: { stale: boolean };
    readonly tap: { on: boolean };
    /** The words in the form, kept there as long as the page says that they were not taken. */
    draft: string | undefined;
    /** "Forget it" was pressed here and not confirmed. */
    readonly held: Set<string>;
    open: boolean;
  }

  const record = (key: string, text: string): void => {
    const its = recorded.get(text) ?? new Set<string>();
    recorded.set(text, its.add(key));
    const undecided = [...its].filter((each) => !askedToForget.has(each) && !decided.has(each));
    // the person forgot it in both tabs and has the words back in both forms: one finding for each
    const forms = Math.max(
      1,
      ...[...forgottenOn].map(([each, tabs]) => (words.get(each) === text ? tabs.size : 0)),
    );
    if (undecided.length > forms)
      say('two records of one finding, and the person did not decide that');
  };
  const request = (key: string, text: string, from: Page, byTap: boolean, online = false): void => {
    // one that the other page sends while it is still being kept has no words here yet
    if ((words.get(key) ?? text) !== text) say('a request with other words than were saved');
    if (forgotten.has(key)) say('a request after a confirmed Forget');
    if (toldNotKept.has(key) && !byTap && !tapped.has(key))
      say('sent by the app although the person was told that it was not kept');
    // what the person sends with a tap while online does not go through the update gate
    if (from.build.stale && !online) say('a request from a replaced build');
    if (from.held.has(key)) say('sent by the page that was asked to forget it');
    if (byTap) tapped.add(key);
  };

  const open = (n: 0 | 1): Page => {
    const storage = watched(truth.tab(), n);
    const kept = createPageSends();
    const queue = createOfflineQueue(storage, { now: () => T0, generateId, kept });
    const sent = createFindingIntentStore(storage, { now: () => T0, generateId, kept });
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
            if (name === 'getOrganizationMemberships') forgetNow(page, 'read');
            if (name === 'getOrganizationMemberships')
              return Promise.resolve({ ok: true, status: 200, data: { user_id: A } });
            request(input.idempotencyKey, input.body.description, page, tap.on);
            forgetNow(page, 'try');
            const answer = answers.shift() ?? 'none';
            if (answer !== 'expired') record(input.idempotencyKey, input.body.description);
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
      sent,
      during: undefined,
      tried: undefined,
      online: false,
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
    truth.has(SENT + key) ||
    (inEarlierList(key) && !truth.has(MARK + key) && !truth.has(ENDED + key));

  /** Asked anew each time: a sign-out may come at any call of the storage. */
  const closed = (page: Page): boolean => !page.open;
  /** One send online, as `run` of the screen does it: its standing is asked before every try. */
  const sendOnline = (page: Page, intent: FindingIntent): void => {
    const key = intent.idempotencyKey;
    const text = (intent.body as FindingBody).description;
    wanted(page, key);
    page.sent.takeBack(A, key);
    for (let tries = 0; tries < 2; tries += 1) {
      if (closed(page) || !maySend(page.sent.standing(A, key)) || closed(page)) return;
      request(key, text, page, true, true);
      forgetNow(page, 'try');
      const answer = answers.shift() ?? 'none';
      if (answer !== 'expired') record(key, text);
      if (answer === 'new build') page.build.stale = true;
      if (answer !== 'saved') continue;
      answered.add(key);
      page.sent.resolve(REQUEST, key, A);
      if (page.draft === text) page.draft = undefined;
      return;
    }
  };
  const named = (firstId: number, text: string): void => {
    for (let n = firstId + 1; n <= nextId; n += 1)
      words.set(`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`, text);
  };

  const save = (page: Page, online = false): void => {
    // the same words again as long as the page said that they were not taken
    const text = page.draft ?? `Finding ${String(nextId + 1)} of page ${String(page.n)}`;
    page.online = online;
    const firstId = nextId;
    const stores = { sent: page.sent, queue: page.queue };
    const routed = routeSave({ online, earlier: earlierTry(stores, REQUEST, A, text) });
    if (closed(page)) return;
    if (routed.kind !== 'queue') {
      page.draft = text;
      if (routed.kind === 'ask') {
        page.tried = routed.sameWords ? text : undefined;
        toldEarlierTries(stores, REQUEST, A);
      }
      if (routed.kind !== 'send') return;
      const begun = page.sent.begin(REQUEST, A, WORK_ORDER, 'record', operation('', text).payload);
      named(firstId, text);
      if (begun.kind === 'intent') sendOnline(page, begun.intent);
      return;
    }
    const made = page.queue.enqueue({
      type: 'service.record_finding',
      subjectId: REQUEST,
      ownerId: A,
      entityId: WORK_ORDER,
      payload: { ...operation('', text).payload },
    });
    named(firstId, text);
    if (made.kind === 'refused') throw new Error('a well-formed finding was refused');
    // what the screen does with it is the screen's own function; whether that is right is judged here
    const shown = shownAfterSave(made, (op) => page.queue.standing(A, op.operation_id));
    if (shown.kind === 'waiting' && shown.empties) {
      const key = shown.operation.operation_id;
      const somewhere = holds(key) || page.queue.standing(A, key) === 'memory' || answered.has(key);
      // signed out, or ended by the other page, in this very moment
      const ended = closed(page) || pressedForget.has(key);
      if (words.get(key) !== text) say('the form was emptied for other words');
      if (!somewhere && !ended) say('the words left the form, and nothing holds them');
      page.draft = undefined;
    } else page.draft = text;
    if (made.kind === 'queued' && shown.kind === 'waiting') {
      const key = made.operation.operation_id;
      if (closed(page)) return;
      toldKept.add(key);
      if (page.queue.standing(A, key) === 'memory') onPageOnly.set(key, page);
      if (made.sure && truth.has(ENTRY + key) && !truth.has(READY + key))
        say('said to be kept, and the app would not send it');
      return;
    }
    if (shown.kind === 'words_stay' && shown.say === 'missing') {
      page.tried = text;
      toldEarlierTries(stores, REQUEST, A);
    }
    // the ids of these words that were never told as kept
    for (const [key, its] of words) if (its === text && !toldKept.has(key)) toldNotKept.add(key);
  };

  /** "Record it as a new finding", where the page offers it. */
  const saveAsNew = (page: Page): void => {
    const text = page.draft;
    if (text === undefined || page.tried === undefined || !sameWords(page.tried, text)) return;
    for (const [key, its] of words) if (its === text) decided.add(key);
    recordAsNew({ sent: page.sent, queue: page.queue }, REQUEST, A, text);
    page.tried = undefined;
    save(page, page.online);
  };

  function forget(n: 0 | 1): void {
    const page = pages[n];
    const [shown] = page.queue.list(A);
    const online = shown === undefined ? page.sent.peek(REQUEST, A) : undefined;
    const key = shown?.operation_id ?? online?.idempotencyKey;
    if (key === undefined) return;
    pressedForget.add(key);
    const done =
      shown === undefined ? page.sent.forget(REQUEST, key, A) : page.queue.forget(key, A);
    if (!done) {
      page.held.add(key);
      return;
    }
    if (holds(key)) say('said to be forgotten, and the device holds it');
    if (earlierKeys.has(key) && !truth.has(MARK + key) && !truth.has(ENDED + key))
      say('said to be forgotten, and the earlier build can bring it back');
    forgotten.add(key);
    askedToForget.add(key);
    forgottenOn.set(key, (forgottenOn.get(key) ?? new Set<number>()).add(n));
    // the words go back into an empty form
    page.draft ??= words.get(key);
  }

  /** A tap to send it: an earlier wish to forget it is over. */
  function wanted(page: Page, key: string): void {
    page.held.delete(key);
  }

  /** The person presses "Forget it" while the page's own send is under way, and the device refuses it. */
  function forgetNow(page: Page, when: 'read' | 'try'): void {
    if (page.during !== when || !page.open) return;
    page.during = undefined;
    const before = acting;
    refusing = true;
    acting = true;
    forget(page.n);
    refusing = false;
    acting = before;
  }

  function signOut(): void {
    const faultBefore = faultSeen;
    for (const key of toldKept) signedOut.add(key);
    for (const page of pages) {
      page.open = false;
      clearKeptSends(FINDING_INTENTS_STORAGE_KEY, page.storage, page.kept, T0);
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
    if (step.includes('forget at')) page.during = step.includes('read') ? 'read' : 'try';
    if (step.startsWith('save')) save(page);
    else if (step.startsWith('online')) save(page, true);
    else if (step.startsWith('anew')) saveAsNew(page);
    else if (step.startsWith('check')) {
      const waits = page.sent.peek(REQUEST, A);
      if (waits !== undefined) sendOnline(page, waits);
    } else if (step.startsWith('forget')) forget(n);
    else if (step.startsWith('round')) await page.replayer.replay();
    else {
      const [shown] = page.queue.list(A);
      if (shown === undefined) continue;
      wanted(page, shown.operation_id);
      page.queue.takeBack(A, shown.operation_id);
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
    if (kept.includes(key) || pressedForget.has(key) || answered.has(key) || signedOut.has(key))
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
  }, 240_000);

  it('saved offline and then online, or the other way round, with the other tab in between: one record', async () => {
    const found = new Map<string, string>();
    let runs = 0;
    const between: readonly (readonly Step[])[] = [
      [],
      ['send 2'],
      ['check 2'],
      ['round 2'],
      ['forget 2'],
      ['open 2', 'send 2'],
      ['open 2', 'check 2'],
    ];
    for (const first of ['save 1', 'online 1'] as const)
      for (const other of between)
        for (const again of ['save 1', 'online 1'] as const)
          for (const last of ['online 1', 'save 1', 'anew 1'] as const)
            for (const answers of [[], ['saved'], ['none', 'none', 'saved']] as const)
              runs += await everywhere(
                { steps: [first, ...other, again, last, 'round 1'], earlier: false, answers },
                EVERY,
                found,
              );
    expect(runs).toBeGreaterThan(1000);
    expect(Object.fromEntries(found)).toEqual({});
  }, 240_000);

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
  }, 240_000);
});
