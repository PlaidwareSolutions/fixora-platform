import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createKeyedServer, createPresses } from '../onboarding-property/keyed-server.test-support';
import { confirmPress } from '../onboarding-property/press';
import { consentIs, deletionAsked, deletionCancelled, exportAsked } from './holds';

const deletion = (state: string | null) => ({ request: state === null ? null : { state } });
const copy = (export_id: string, state: string) => ({ request: { export_id, state } });

describe('the state the privacy page reads before it says "done"', () => {
  it('a consent holds only for its own type and status', () => {
    const read = { consents: [{ consent_type: 'marketing', status: 'GRANTED' }] };
    expect(consentIs('marketing', 'GRANTED')(read)).toBe(true);
    expect(consentIs('marketing', 'WITHDRAWN')(read)).toBe(false);
    expect(consentIs('waitlist', 'GRANTED')(read)).toBe(false);
  });

  it('a deletion request is asked for while it is open, and cancelled only when it says so', () => {
    expect(
      [null, 'REQUESTED', 'DUE', 'CANCELLED', 'COMPLETED'].map((s) => deletionAsked(deletion(s))),
    ).toEqual([false, true, true, false, false]);
    expect(
      [null, 'REQUESTED', 'DUE', 'CANCELLED', 'COMPLETED'].map((s) =>
        deletionCancelled(deletion(s)),
      ),
    ).toEqual([false, false, false, true, false]);
  });

  it('a copy of the data that was ready before the press proves nothing', () => {
    const asked = exportAsked('old');
    expect(asked({ request: null })).toBe(false);
    expect(asked(copy('old', 'READY'))).toBe(false);
    expect(asked(copy('new', 'READY'))).toBe(true);
    expect(asked(copy('new', 'PREPARING'))).toBe(true);
    expect(asked(copy('new', 'REQUESTED'))).toBe(true);
    expect(asked(copy('new', 'FAILED'))).toBe(false);
    expect(asked(copy('new', 'EXPIRED'))).toBe(false);
  });
});

describe('a deletion request that is cancelled on another device', () => {
  const page = () => {
    const server = createKeyedServer<string>('NONE');
    const presses = createPresses();
    return {
      server,
      ask: async () => {
        presses.forget('request-deletion');
        const outcome = await presses.run('request-deletion', 'request-deletion', (intent) =>
          server.send(intent, 'REQUESTED'),
        );
        return confirmPress(outcome, () => Promise.resolve(deletionAsked(deletion(server.state))));
      },
    };
  };

  it('between two tries of one press: never said to be recorded, and not asked for again', async () => {
    const { server, ask } = page();
    server.next.push({ lostThen: 'CANCELLED' });
    expect(await ask()).toBe('unconfirmed');
    expect([server.state, server.done]).toEqual(['CANCELLED', ['REQUESTED']]);
  });

  it('between two presses: the next press really asks', async () => {
    const { server, ask } = page();
    server.next.push('lost', 'down', 'down');
    expect(await ask()).toBe('done'); // no answer, but the read says that it is recorded
    server.state = 'CANCELLED';
    expect(await ask()).toBe('done');
    expect(server.state).toBe('REQUESTED');
  });
});

describe('the privacy page (source scan; the screen has no DOM test here)', () => {
  const screen = readFileSync(
    resolve(import.meta.dirname, '../../components/privacy/privacy-flow.tsx'),
    'utf8',
  );
  it('says "done" in one place only, behind the read; closing, which is final, is the one exception', () => {
    expect(screen.match(/setNotice\((?!undefined|CHANGE_NOT_CONFIRMED)[^)]*\)/g)).toEqual([
      'setNotice(done)',
      "setNotice('Your account is closed.')",
    ]);
    expect(screen).toMatch(
      /confirmPress\(outcome, \(\) => readBack\(session, read, holds\)\);[\s\S]{0,60}if \(settled === 'done'\) setNotice\(done\);/,
    );
    expect(screen.match(/commands\.run\(/g)).toHaveLength(2);
    expect(screen).toMatch(
      /commands\.forget\(step\);[\s\S]{0,80}commands\.run\(step, step, send\)/,
    );
  });
});
