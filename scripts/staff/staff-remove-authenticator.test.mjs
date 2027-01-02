import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { main, openTerminal, parseArguments } from './staff-remove-authenticator.mjs';

const SCRIPT = fileURLToPath(new URL('./staff-remove-authenticator.mjs', import.meta.url));
const PROJECT = 'project-test-11111111-2222-4333-8444-555555555555';
const SECRET = 'canary-project-secret-0123456789';
const EMAIL = 'staff@example.test';
const USER = 'user-test-1';
const OTHER = 'user-test-2';
const ANSWERS = { project: PROJECT, secret: SECRET, email: EMAIL, confirm: 'yes' };

/** A provider that keeps state, for two people; `fault(method, path, count)` may answer instead. */
function provider({ totps = ['totp-test-1'], sessions = ['session-test-1'], ...more } = {}) {
  const { results, fault, onDelete, email = EMAIL } = more;
  const calls = [];
  const state = {
    [USER]: { email, totps: [...totps], sessions: [...sessions] },
    [OTHER]: {
      email: 'other@example.test',
      totps: ['totp-test-other'],
      sessions: ['session-test-other'],
    },
  };
  const fetchImpl = async (url, init) => {
    const { origin, pathname, searchParams } = new URL(url);
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ origin, method: init.method, path: pathname, body, init });
    const reply = (status, json) => ({ status, text: async () => JSON.stringify(json) });
    const step = `${init.method} ${pathname}`;
    const same = calls.filter((one) => `${one.method} ${one.path}` === step).length;
    const faulty = fault?.(step, same, state);
    if (faulty === 'lost') throw new Error(`socket closed ${SECRET}`);
    if (faulty !== undefined) return reply(faulty, { error_type: 'some_error', note: SECRET });
    if (step === 'POST /v1/users/search') {
      const wanted = body.query.operands[0].filter_value[0];
      const hits = Object.keys(state).filter((id) => state[id].email === wanted);
      return reply(200, { results: (results ?? hits).map((id) => ({ user_id: id })) });
    }
    if (step === 'GET /v1/sessions') {
      const id = searchParams.get('user_id');
      return reply(200, {
        sessions: state[id].sessions.map((session_id) => ({ session_id, user_id: id })),
      });
    }
    if (step === 'POST /v1/sessions/revoke') {
      const owner = Object.values(state).find((one) => one.sessions.includes(body.session_id));
      if (owner === undefined) return reply(404, { error_type: 'session_not_found' });
      owner.sessions = owner.sessions.filter((id) => id !== body.session_id);
      return reply(200, {});
    }
    const totp = /^DELETE \/v1\/users\/totps\/(.+)$/.exec(step)?.[1];
    if (totp !== undefined) {
      const owner = Object.values(state).find((one) => one.totps.includes(totp));
      if (owner === undefined) return reply(404, { error_type: 'totp_not_found' });
      owner.totps = owner.totps.filter((id) => id !== totp);
      onDelete?.(state);
      return reply(200, { user_id: USER });
    }
    const user = /^GET \/v1\/users\/([^/]+)$/.exec(step)?.[1];
    if (user !== undefined && state[user] !== undefined) {
      return reply(200, {
        user_id: user,
        emails: [{ email: state[user].email }],
        totps: state[user].totps.map((totp_id) => ({ totp_id, verified: true })),
      });
    }
    return reply(500, { error_type: 'not_in_this_fake' });
  };
  const changes = () =>
    calls.filter((one) => one.method === 'DELETE' || one.path === '/v1/sessions/revoke');
  return { calls, changes, state, fetchImpl };
}

async function run(fake, { answers = {}, audit, interruptAt, environment = 'staging' } = {}) {
  const given = { ...ANSWERS, ...answers };
  const printed = [];
  const records = [];
  const asked = [];
  let stopped = false;
  const fetchImpl = async (url, init) => {
    const answer = await fake.fetchImpl(url, init);
    if (interruptAt?.(init.method, url)) stopped = true;
    return answer;
  };
  const terminal = {
    ask: async (question, options = {}) => {
      asked.push({ question, ...options });
      if (question.includes('project id')) return given.project;
      if (question.includes('secret')) return given.secret;
      if (question.includes('Work email')) return given.email;
      return given.confirm;
    },
    stop: () => undefined,
    stopped: () => stopped,
    close: () => undefined,
  };
  const code = await main(['--environment', environment], {
    terminal,
    fetchImpl,
    print: (line) => printed.push(line),
    audit: audit ?? ((record) => records.push(record)),
    now: () => Date.parse('2027-01-01T12:00:00Z'),
    uuid: () => 'run-1',
    operator: 'owner-account',
  });
  return { code, asked, records, text: printed.join('\n') };
}

describe('the arguments', () => {
  test('Development and Staging, never Production, and nothing else on the command line', () => {
    assert.equal(parseArguments(['--environment', 'development']), 'development');
    assert.equal(parseArguments(['--environment', 'staging']), 'staging');
    for (const argv of [
      [],
      ['--environment'],
      ['--environment', 'production'],
      ['--environment', 'staging', '--yes'],
      ['--secret', SECRET],
    ]) {
      assert.throws(() => parseArguments(argv), { code: 'REMOVE_USAGE' });
    }
  });

  test('without a terminal it stops as a usage error and repeats no argument', () => {
    for (const argv of [
      ['--environment', 'staging'],
      ['--environment', 'staging', SECRET],
    ]) {
      const ended = spawnSync(process.execPath, [SCRIPT, ...argv], { input: 'x\n' });
      assert.equal(ended.status, 2);
      assert.match(String(ended.stderr), /REMOVE_USAGE/);
      assert.doesNotMatch(String(ended.stderr) + String(ended.stdout), new RegExp(SECRET));
    }
  });
});

describe('the run', () => {
  test('ends the sessions, deletes the entries, checks, and leaves everybody else alone', async () => {
    const fake = provider({
      totps: ['totp-test-1', 'totp-test-2'],
      sessions: ['session-test-1', 'session-test-2'],
    });
    const { code, text, records } = await run(fake);
    assert.equal(code, 0);
    assert.match(text, /DONE\. No authenticator entry and no open session is left/);
    assert.deepEqual(
      fake.changes().map((one) => `${one.method} ${one.body?.session_id ?? one.path}`),
      [
        'POST session-test-1',
        'POST session-test-2',
        'DELETE /v1/users/totps/totp-test-1',
        'DELETE /v1/users/totps/totp-test-2',
      ],
    );
    assert.deepEqual(fake.state[OTHER].totps, ['totp-test-other']);
    assert.deepEqual(fake.state[OTHER].sessions, ['session-test-other']);
    for (const one of fake.calls) {
      assert.equal(one.origin, 'https://test.stytch.com');
      assert.equal(one.init.redirect, 'error');
    }
    // the last two calls are the fresh read DONE rests on
    assert.deepEqual(
      fake.calls.slice(-2).map((one) => `${one.method} ${one.path}`),
      [`GET /v1/users/${USER}`, 'GET /v1/sessions'],
    );
    assert.deepEqual(
      records.map((one) => [one.phase, one.result]),
      [
        ['intent', undefined],
        ['outcome', 'removed'],
      ],
    );
    assert.deepEqual(records[0], {
      phase: 'intent',
      at: '2027-01-01T12:00:00.000Z',
      tool: 'staff-remove-authenticator/1',
      run_id: 'run-1',
      environment: 'staging',
      origin: 'https://test.stytch.com',
      operator: 'owner-account',
      provider_user_id: USER,
      totp_entries: 2,
      sessions: 2,
    });
  });

  test('the secret is asked hidden; no output or audit line holds it, and no audit line the email or an entry id', async () => {
    for (const fault of [
      undefined,
      () => 'lost',
      () => 401,
      (step) => (/DELETE/.test(step) ? 500 : undefined),
    ]) {
      const { asked, text, records } = await run(provider({ fault }));
      assert.deepEqual(
        asked.slice(0, 3).map((one) => one.hidden),
        [true, true, true],
      );
      assert.doesNotMatch(text + JSON.stringify(records), new RegExp(SECRET));
      assert.doesNotMatch(
        JSON.stringify(records),
        /example\.test|totp-test|session-test|project-test/,
      );
    }
  });

  test('anything but yes changes nothing, and the question takes no earlier input', async () => {
    for (const confirm of ['', 'y', 'YES', 'no', 'yes please']) {
      const fake = provider();
      const { code, text, records, asked } = await run(fake, { answers: { confirm } });
      assert.equal(code, 1);
      assert.match(text, /REMOVE_NOT_CONFIRMED[\s\S]*Nothing was changed/);
      assert.equal(fake.changes().length, 0);
      assert.equal(records.length, 0);
      assert.equal(asked.at(-1).fresh, true);
    }
  });

  test('what it found is shown before the question', async () => {
    const { text } = await run(provider({ sessions: [] }), { answers: { confirm: 'no' } });
    assert.match(
      text,
      /Environment: staging \(project-test-[0-9a-f-]+\)\nPerson: staff@example\.test \(user-test-1, .*\)/,
    );
    assert.match(text, /Authenticator entries: 1\nOpen sessions: 0/);
  });

  test('nobody, or more than one user, or a user with another address: nothing is changed', async () => {
    for (const options of [{ results: [] }, { results: [USER, OTHER] }, { results: [OTHER] }]) {
      const fake = provider(options);
      const { code, text } = await run(fake);
      assert.equal(code, 1);
      assert.match(text, /REMOVE_PERSON/);
      assert.equal(fake.changes().length, 0);
    }
  });

  test('a live project, an empty secret or an unreadable email stops before any call', async () => {
    for (const answers of [
      { project: PROJECT.replace('test', 'live') },
      { secret: ' ' },
      { email: 'nobody' },
    ]) {
      const fake = provider();
      assert.equal((await run(fake, { answers })).code, 1);
      assert.equal(fake.calls.length, 0);
    }
  });

  test('an id of an unknown form is never used', async () => {
    for (const options of [
      { totps: ['../user-test-1'] },
      { sessions: ['x'] },
      { results: ['a/b'] },
    ]) {
      const fake = provider(options);
      const { code, text } = await run(fake);
      assert.equal(code, 1);
      assert.match(text, /REMOVE_UNAVAILABLE/);
      assert.equal(fake.changes().length, 0);
    }
  });

  test('nothing to remove asks nothing; sessions without an entry can still be ended', async () => {
    const none = await run(provider({ totps: [], sessions: [] }));
    assert.equal(none.code, 0);
    assert.match(none.text, /nothing to remove/);
    assert.equal(none.asked.length, 3);
    const fake = provider({ totps: [] });
    assert.equal((await run(fake)).code, 0);
    assert.deepEqual(fake.state[USER].sessions, []);
  });

  test('a session that began during the run is ended too', async () => {
    const fake = provider({ onDelete: (state) => state[USER].sessions.push('session-test-late') });
    assert.equal((await run(fake)).code, 0);
    assert.deepEqual(fake.state[USER].sessions, []);
  });

  test('an entry that appeared during the run is not deleted, and the run is not DONE', async () => {
    const fake = provider({ onDelete: (state) => state[USER].totps.push('totp-test-new') });
    const { code, text, records } = await run(fake);
    assert.equal(code, 1);
    assert.match(text, /NOT DONE: authenticator entries left: 1/);
    assert.match(text, /Do NOT run this command again yet: ask the person/);
    assert.deepEqual(fake.state[USER].totps, ['totp-test-new']);
    assert.equal(records[1].result, 'incomplete');
  });

  test('a refused deletion is NOT DONE; the check is still made', async () => {
    const fake = provider({ fault: (step) => (/^DELETE/.test(step) ? 500 : undefined) });
    const { code, text, records } = await run(fake);
    assert.equal(code, 1);
    assert.match(text, /REMOVE_REFUSED.*status 500, some_error/);
    assert.match(text, /NOT DONE: authenticator entries left: 1, open sessions left: 0/);
    assert.match(text, /Before you run this command again, ask the person/);
    assert.doesNotMatch(text, /Do NOT run/);
    assert.equal(records[1].error_code, 'REMOVE_REFUSED');
  });

  test('a deletion whose answer was lost is DONE when the check proves it', async () => {
    const fault = (step, count, state) => {
      if (!/^DELETE/.test(step)) return undefined;
      state[USER].totps = [];
      return 'lost';
    };
    const { code, records } = await run(provider({ fault }));
    assert.equal(code, 0);
    assert.equal(records[1].result, 'removed');
  });

  test('what is gone already counts as gone', async () => {
    const fault = (step, count, state) => {
      if (step === 'POST /v1/sessions/revoke') state[USER].sessions = [];
      if (/^DELETE/.test(step)) state[USER].totps = [];
      return undefined;
    };
    assert.equal((await run(provider({ fault }))).code, 0);
  });

  test('when the check cannot be made it says NOT PROVEN, never that nothing changed', async () => {
    const fault = (step, count) =>
      step === `GET /v1/users/${USER}` && count > 1 ? 'lost' : undefined;
    const { code, text, records } = await run(provider({ fault }));
    assert.equal(code, 1);
    assert.match(
      text,
      /NOT PROVEN[\s\S]*ask the person whether they have set up a new authenticator/,
    );
    assert.doesNotMatch(text, /Nothing was changed/);
    assert.equal(records[1].result, 'unknown');
  });

  test('an interruption before the change changes nothing; one during it stops and is checked', async () => {
    const before = provider();
    const early = await run(before, {
      interruptAt: (method, url) => url.includes('/v1/sessions?'),
    });
    assert.equal(early.code, 1);
    assert.match(early.text, /REMOVE_INTERRUPTED[\s\S]*Nothing was changed/);
    assert.equal(before.changes().length, 0);
    const during = provider();
    const late = await run(during, { interruptAt: (method, url) => url.endsWith('/revoke') });
    assert.equal(late.code, 1);
    assert.match(late.text, /REMOVE_INTERRUPTED[\s\S]*NOT DONE: authenticator entries left: 1/);
    assert.equal(late.records.length, 2);
  });

  test('no intent line, no change; a lost outcome line is printed and the run is not a success', async () => {
    const fake = provider();
    const refused = await run(fake, {
      audit: () => {
        throw new Error('disk');
      },
    });
    assert.match(refused.text, /REMOVE_AUDIT_UNWRITABLE[\s\S]*Nothing was changed/);
    assert.equal(fake.changes().length, 0);
    const lost = await run(provider(), {
      audit: (record) => {
        if (record.phase === 'outcome') throw new Error('disk');
      },
    });
    assert.equal(lost.code, 1);
    assert.match(lost.text, /Keep this line:\n\{"phase":"outcome"/);
  });
});

describe('the terminal', () => {
  function fakeTerminal() {
    const events = [];
    const stdin = Object.assign(new EventEmitter(), {
      isTTY: true,
      setRawMode: (on) => events.push(on ? 'RAW' : 'COOKED'),
      setEncoding: () => undefined,
      resume: () => undefined,
      pause: () => undefined,
    });
    const shown = () => events.filter((one) => one !== 'RAW' && one !== 'COOKED').join('');
    return { stdin, stderr: { write: (text) => events.push(text) }, events, shown };
  }

  test('the echo is off before anything is written and until the end', async () => {
    const fake = fakeTerminal();
    const terminal = openTerminal(fake.stdin, fake.stderr);
    assert.deepEqual(fake.events, ['RAW']);
    // a paste that is faster than the question
    fake.stdin.emit('data', `\u001b[200~${SECRET}\u001b[201~\r`);
    assert.equal(await terminal.ask('Secret', { hidden: true }), SECRET);
    const next = terminal.ask('Email');
    fake.stdin.emit('data', 'ab\u007fc\r');
    assert.equal(await next, 'ac');
    terminal.close();
    assert.deepEqual(
      fake.events.filter((one) => one === 'RAW' || one === 'COOKED'),
      ['RAW', 'COOKED'],
    );
    assert.equal(fake.shown(), 'Secret (hidden): \nEmail: ab\b \bc\n');
  });

  test('a fresh question drops what was typed before it', async () => {
    const fake = fakeTerminal();
    const terminal = openTerminal(fake.stdin, fake.stderr);
    fake.stdin.emit('data', `${SECRET}\r${SECRET}\ryes\r`);
    assert.equal(await terminal.ask('Secret', { hidden: true }), SECRET);
    const confirm = terminal.ask('Type yes', { fresh: true });
    fake.stdin.emit('data', 'no\r');
    assert.equal(await confirm, 'no');
    assert.doesNotMatch(fake.shown(), new RegExp(SECRET));
  });

  test('Control C and a closed input end the question and every later one', async () => {
    for (const end of [(stdin) => stdin.emit('data', '\u0003'), (stdin) => stdin.emit('end')]) {
      const fake = fakeTerminal();
      const terminal = openTerminal(fake.stdin, fake.stderr);
      const asked = terminal.ask('Secret', { hidden: true });
      end(fake.stdin);
      await assert.rejects(asked, { code: 'REMOVE_INTERRUPTED' });
      assert.equal(terminal.stopped(), true);
      assert.throws(() => terminal.ask('Email'), { code: 'REMOVE_INTERRUPTED' });
    }
  });
});

test('the runbook names the command, and the command names no other host', () => {
  const runbook = readFileSync(
    new URL('../../docs/runbooks/staff-second-factor.md', import.meta.url),
    'utf8',
  );
  assert.match(runbook, /scripts\/staff\/staff-remove-authenticator\.mjs --environment staging/);
  assert.doesNotMatch(readFileSync(SCRIPT, 'utf8'), /https?:\/\//);
});
