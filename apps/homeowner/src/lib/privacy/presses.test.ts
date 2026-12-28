import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ALL_DOWN,
  SIGNED_IN,
  createFakeApi,
  createKeyedServer,
  createPresses,
  read,
} from '../onboarding-property/keyed-server.test-support';
import { type PrivacyPage, createPrivacyPresses } from './presses';

type Presses = ReturnType<typeof createPrivacyPresses>;

interface Case {
  readonly step: string;
  readonly press: (presses: Presses, page: PrivacyPage) => Promise<void>;
  readonly sent: string;
  readonly read: string;
  /** The state the press asks for, the one before it, and how the read tells either. */
  readonly asked: string;
  readonly before: string;
  readonly shows: (state: string) => unknown;
}

const deletion = (state: string) => ({ request: state === 'NONE' ? null : { state } });
const marketing = (status: string) => ({ consents: [{ consent_type: 'marketing', status }] });

const CASES: readonly Case[] = [
  {
    step: 'request-deletion',
    press: (presses, page) => presses.requestDeletion(page),
    sent: 'requestAccountDeletion',
    read: 'getAccountDeletionStatus',
    asked: 'REQUESTED',
    before: 'NONE',
    shows: deletion,
  },
  {
    step: 'cancel-deletion',
    press: (presses, page) => presses.cancelDeletion(page),
    sent: 'cancelAccountDeletion',
    read: 'getAccountDeletionStatus',
    asked: 'CANCELLED',
    before: 'REQUESTED',
    shows: deletion,
  },
  {
    step: 'request-export',
    press: (presses, page) => presses.requestExport(page, undefined),
    sent: 'requestDataExport',
    read: 'getPrivacyExportStatus',
    asked: 'PREPARING',
    before: 'NONE',
    shows: (state) => ({ request: state === 'NONE' ? null : { state, export_id: 'e1' } }),
  },
  {
    step: 'grant:marketing',
    press: (presses, page) => presses.consent(page, 'grant', 'marketing'),
    sent: 'grantConsent',
    read: 'getEffectiveConsent',
    asked: 'GRANTED',
    before: 'WITHDRAWN',
    shows: marketing,
  },
  {
    step: 'withdraw:marketing',
    press: (presses, page) => presses.consent(page, 'withdraw', 'marketing'),
    sent: 'withdrawConsent',
    read: 'getEffectiveConsent',
    asked: 'WITHDRAWN',
    before: 'GRANTED',
    shows: marketing,
  },
  {
    step: 'close',
    press: (presses, page) => presses.close(page, 3),
    sent: 'closeOwnAccount',
    read: 'getCurrentUserContext',
    asked: 'CLOSED',
    before: 'ACTIVE',
    shows: (account_status) => ({ account_status }),
  },
];

function screen(of: Case) {
  const server = createKeyedServer(of.before);
  const shown = { readable: true };
  const { api, calls } = createFakeApi({
    [of.sent]: (intent) => server.send(intent, of.asked),
    [of.read]: () => read(shown.readable ? of.shows(server.state) : undefined),
  });
  const presses = createPrivacyPresses({ api, session: SIGNED_IN, commands: createPresses() });
  return {
    server,
    calls,
    shown,
    /** What the page was told by one press, in order. */
    press: async (): Promise<readonly string[]> => {
      const told: string[] = [];
      const tell = (what: string) => () => {
        told.push(what);
      };
      await of.press(presses, {
        began: (step) => told.push(`began ${step}`),
        ended: tell('ended'),
        done: tell('done'),
        unconfirmed: (wasRead) => told.push(wasRead ? 'unconfirmed' : 'unconfirmed, not read'),
        signInAgain: tell('signInAgain'),
        failed: tell('failed'),
        reread: tell('reread'),
      });
      expect(told.slice(0, 2)).toEqual([`began ${of.step}`, 'ended']);
      return told.slice(2);
    },
  };
}

describe.each(CASES)('$step', (of) => {
  it('sends its command, says "done" and reads the page again', async () => {
    const { press, calls, server } = screen(of);
    expect(await press()).toEqual(['done', 'reread']);
    expect(calls).toEqual(of.step === 'close' ? [of.sent] : [of.sent, of.read]);
    expect(server.state).toBe(of.asked);
  });

  it('done, but every answer lost: the state says so, and no failure is shown', async () => {
    const { press, calls, server } = screen(of);
    server.next.push('lost', 'down', 'down');
    expect(await press()).toEqual(['done', 'reread']);
    expect(calls).toEqual([of.sent, of.sent, of.sent, of.read]);
  });

  it('never arrived: the state does not say so, and the failure is shown', async () => {
    const { press, server } = screen(of);
    server.next.push(...ALL_DOWN);
    expect(await press()).toEqual(['failed', 'reread']);
  });

  it('refused at once: nothing changed, so nothing is read', async () => {
    const { press, calls, server } = screen(of);
    server.next.push('refused');
    expect(await press()).toEqual(['failed']);
    expect(calls).toEqual([of.sent]);
  });
});

describe.each(CASES.filter(({ step }) => step !== 'close'))('$step, undone elsewhere', (of) => {
  it('between two tries of one press: not said to be done, and not done again', async () => {
    const { press, server } = screen(of);
    server.next.push({ lostThen: of.before });
    expect(await press()).toEqual(['unconfirmed', 'reread']);
    expect([server.state, server.done]).toEqual([of.before, [of.asked]]);
  });

  it('between two presses: the next press has a new key and is really done', async () => {
    const { press, server } = screen(of);
    server.next.push('lost', 'down', 'down');
    expect(await press()).toEqual(['done', 'reread']);
    server.state = of.before;
    expect(await press()).toEqual(['done', 'reread']);
    expect(server.state).toBe(of.asked);
    expect(new Set(server.keys).size).toBe(2);
  });

  it('claims no state when it could not be read', async () => {
    const { press, shown } = screen(of);
    shown.readable = false;
    expect(await press()).toEqual(['unconfirmed, not read', 'reread']);
  });
});

it('closing is final: its key is kept, so a second press brings back the first answer', async () => {
  const close = CASES.find(({ step }) => step === 'close');
  if (close === undefined) throw new Error('no close');
  const { press, server, shown } = screen(close);
  shown.readable = false;
  server.next.push('lost', 'down', 'down');
  expect(await press()).toEqual(['failed', 'reread']);
  expect(await press()).toEqual(['done', 'reread']);
  expect(server.done).toEqual(['CLOSED']);
});

it('a copy of the data: the answer names it, so another one that is prepared does not count', async () => {
  const told: string[] = [];
  const ask = async (held: string) => {
    const { api } = createFakeApi({
      requestDataExport: () => read({ export_id: 'mine' }),
      getPrivacyExportStatus: () => read({ request: { export_id: held, state: 'READY' } }),
    });
    const quiet = () => undefined;
    await createPrivacyPresses({
      api,
      session: SIGNED_IN,
      commands: createPresses(),
    }).requestExport(
      {
        began: quiet,
        ended: quiet,
        done: () => told.push('done'),
        unconfirmed: () => told.push('unconfirmed'),
        signInAgain: quiet,
        failed: quiet,
        reread: quiet,
      },
      'mine',
    );
  };
  await ask('mine');
  await ask('other');
  expect(told).toEqual(['done', 'unconfirmed']);
});

describe('the privacy page (source scan; the screen has no DOM test here)', () => {
  const source = readFileSync(
    resolve(import.meta.dirname, '../../components/privacy/privacy-flow.tsx'),
    'utf8',
  );
  it('sends no command of its own and says "done" only when a press says so', () => {
    expect(source).not.toMatch(/commands\.(run|forget)\(/);
    expect(source.match(/setNotice\((?!undefined)[^)]+\)*/g)).toEqual([
      'setNotice(done)',
      'setNotice(changeNotConfirmed(read))',
    ]);
  });
  it('forgets the failure of an unclear close once the account reads closed', () => {
    expect(source).toMatch(
      /if \(readClosed && !closedNow\) \{\s*setClosedNow\(true\);\s*setFailure\(undefined\);/,
    );
  });
});
