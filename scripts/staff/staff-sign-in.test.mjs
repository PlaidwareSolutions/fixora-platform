import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';

import {
  SignInError,
  TOKEN_ENVIRONMENT_VARIABLE,
  TOKEN_VARIABLE,
  checkEnvironment,
  checkProjectId,
  childCommand,
  childEnvironment,
  main,
  parseArguments,
  signIn,
} from './staff-sign-in.mjs';

const PROJECT = 'project-test-11111111-2222-4333-8444-555555555555';
const SECRET = 'canary-project-secret-0123456789';
const FIRST = 'canary-first-session-token';
const SECOND = 'canary-second-session-token';
const EMAIL = 'staff@example.test';

const answers = (map) => async (name) => map[name];
const asks = {
  'Stytch TEST project id': PROJECT,
  'Stytch project secret': SECRET,
  'Your staff work email': EMAIL,
  'Email code': '123456',
  'Authenticator app code': '654321',
};

function provider({
  failTotp = false,
  noSecondToken = false,
  secondId = 'session-1',
  failRevoke = false,
} = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, authorization: init.headers.authorization });
    const path = new URL(url).pathname;
    const reply = (status, json) => ({
      ok: status < 300,
      status,
      text: async () => JSON.stringify(json),
    });
    if (path === '/v1/otps/email/send') return reply(200, { email_id: 'email-id-1' });
    if (path === '/v1/otps/authenticate') {
      return reply(200, {
        user_id: 'user-test-1',
        session_token: FIRST,
        session: { user_id: 'user-test-1', session_id: 'session-1' },
      });
    }
    if (path === '/v1/totps/authenticate') {
      return failTotp
        ? reply(401, { error_type: 'totp_code_not_found' })
        : reply(200, {
            user_id: 'user-test-1',
            session: { user_id: 'user-test-1', session_id: secondId },
            ...(noSecondToken ? {} : { session_token: SECOND }),
          });
    }
    if (path === '/v1/sessions/revoke') return failRevoke ? reply(500, {}) : reply(200, {});
    return reply(404, {});
  };
  return { calls, fetchImpl };
}

describe('the arguments', () => {
  test('Development and Staging, never Production', () => {
    assert.equal(checkEnvironment('development'), 'development');
    assert.equal(checkEnvironment('staging'), 'staging');
    for (const bad of ['production', 'live', 'Staging', '', undefined]) {
      assert.throws(() => checkEnvironment(bad), { code: 'SIGNIN_ENVIRONMENT' });
    }
    assert.deepEqual(parseArguments(['--environment', 'development']), {
      environment: 'development',
      rest: [],
    });
    assert.deepEqual(
      parseArguments(['--environment', 'development', '--', 'describe', 'listPolicies']).rest,
      ['describe', 'listPolicies'],
    );
    for (const bad of [
      [],
      ['--environment'],
      ['development'],
      ['--environment', 'development', 'x'],
    ]) {
      assert.throws(() => parseArguments(bad), SignInError);
    }
  });

  test('the command after -- must name the environment signed in to', () => {
    const call = (own, ...child) => parseArguments(['--environment', own, '--', ...child]);
    assert.deepEqual(call('staging', 'call', 'listPolicies', '--environment', 'staging').rest, [
      'call',
      'listPolicies',
      '--environment',
      'staging',
    ]);
    assert.deepEqual(call('staging', 'list').rest, ['list']);
    assert.throws(() => call('staging', 'call', 'listPolicies'), { code: 'SIGNIN_USAGE' });
    for (const child of [
      ['call', 'listPolicies', '--environment', 'development'],
      ['call', 'listPolicies', '--environment=development'],
      ['call', 'listPolicies', '--environment'],
      ['call', 'listPolicies', '--environment', 'staging', '--environment', 'development'],
    ]) {
      assert.throws(() => call('staging', ...child), { code: 'SIGNIN_ENVIRONMENT' });
    }
    assert.throws(() => call('development', 'call', 'listPolicies', '--environment', 'staging'), {
      code: 'SIGNIN_ENVIRONMENT',
    });
  });

  test('only a Stytch TEST project id is accepted', () => {
    assert.equal(checkProjectId(PROJECT), PROJECT);
    for (const bad of ['project-live-11111111-2222-4333-8444-555555555555', 'x', '', undefined]) {
      assert.throws(() => checkProjectId(bad), { code: 'SIGNIN_PROJECT' });
    }
  });
});

describe('the sign-in', () => {
  test('email code, then the authenticator on the same session, no duration on the second', async () => {
    const { calls, fetchImpl } = provider();
    const session = await signIn({ ask: answers(asks), fetchImpl });
    assert.equal(session.sessionToken, SECOND);
    assert.deepEqual(
      calls.map((c) => new URL(c.url).pathname),
      ['/v1/otps/email/send', '/v1/otps/authenticate', '/v1/totps/authenticate'],
    );
    assert.ok(calls.every((c) => c.url.startsWith('https://test.stytch.com/')));
    assert.equal(calls[1].body.session_duration_minutes, 480);
    assert.equal('session_duration_minutes' in calls[2].body, false);
    assert.equal(calls[2].body.session_token, FIRST);
    assert.equal(
      calls[0].authorization,
      `Basic ${Buffer.from(`${PROJECT}:${SECRET}`).toString('base64')}`,
    );
    assert.equal(await session.revoke(), true);
    assert.equal(calls.at(-1).url.endsWith('/v1/sessions/revoke'), true);
    assert.equal(calls.at(-1).body.session_token, SECOND);
  });

  test('a second step that answers with another session ends the first one, and goes on', async () => {
    for (const failRevoke of [false, true]) {
      const { calls, fetchImpl } = provider({ secondId: 'session-2', failRevoke });
      let told = 0;
      const session = await signIn({
        ask: answers(asks),
        fetchImpl,
        onFirstNotRevoked: () => (told += 1),
      });
      assert.equal(session.sessionToken, SECOND);
      const revoked = calls.filter((c) => c.url.endsWith('/v1/sessions/revoke'));
      assert.deepEqual(
        revoked.map((c) => c.body.session_token),
        [FIRST],
      );
      assert.equal(told, failRevoke ? 1 : 0);
    }
  });

  test('a refused authenticator code revokes the first session and leaks nothing', async () => {
    const { calls, fetchImpl } = provider({ failTotp: true });
    await assert.rejects(signIn({ ask: answers(asks), fetchImpl }), (error) => {
      assert.equal(error.code, 'SIGNIN_REFUSED');
      for (const secret of [SECRET, FIRST, SECOND, '654321'])
        assert.ok(!error.message.includes(secret));
      return true;
    });
    assert.equal(calls.at(-1).url.endsWith('/v1/sessions/revoke'), true);
    assert.equal(calls.at(-1).body.session_token, FIRST);
  });

  test('a mistyped, interrupted or unanswered second step revokes the first session', async () => {
    const interrupted = async (name) => {
      if (name === 'Authenticator app code') throw new SignInError('SIGNIN_USAGE', 'interrupted');
      return asks[name];
    };
    for (const [ask, options] of [
      [answers({ ...asks, 'Authenticator app code': '12345' }), {}],
      [interrupted, {}],
      [answers(asks), { noSecondToken: true }],
    ]) {
      const { calls, fetchImpl } = provider(options);
      await assert.rejects(signIn({ ask, fetchImpl }), SignInError);
      assert.equal(calls.at(-1).url.endsWith('/v1/sessions/revoke'), true);
      assert.equal(calls.at(-1).body.session_token, FIRST);
    }
  });

  test('a malformed code is refused before any call', async () => {
    const { calls, fetchImpl } = provider();
    await assert.rejects(signIn({ ask: answers({ ...asks, 'Email code': 'abc' }), fetchImpl }), {
      code: 'SIGNIN_CODE',
    });
    assert.equal(calls.length, 1);
  });
});

describe('the child', () => {
  test('gets the session and no Stytch key; the parent environment is untouched', () => {
    const env = {
      PATH: '/bin',
      STYTCH_SECRET: 'x',
      STYTCH_PROJECT_ID: 'y',
      [TOKEN_VARIABLE]: 'old',
    };
    const next = childEnvironment(env, SECOND, 'staging');
    assert.deepEqual(next, {
      PATH: '/bin',
      [TOKEN_VARIABLE]: SECOND,
      [TOKEN_ENVIRONMENT_VARIABLE]: 'staging',
    });
    assert.equal(env[TOKEN_VARIABLE], 'old');
  });

  test('a shell, or the staff script with the arguments after --', () => {
    assert.equal(childCommand([], { SHELL: '/bin/zsh' }, '/r').command, '/bin/zsh');
    assert.equal(childCommand([], {}, '/r').command, '/bin/sh');
    const one = childCommand(['call', 'listPolicies'], {}, '/r');
    assert.deepEqual(one.args, ['/r/scripts/staff/staff-call.mjs', 'call', 'listPolicies']);
  });

  test('main passes the session only in the environment, prints no secret and revokes', async () => {
    const { calls, fetchImpl } = provider();
    const printed = [];
    const seen = [];
    const code = await main(
      ['--environment', 'development', '--', 'list'],
      { PATH: '/bin' },
      {
        ask: answers(asks),
        fetchImpl,
        print: (line) => printed.push(line),
        run: async (command, args, env) => {
          seen.push({ command, args, env });
          return 0;
        },
      },
    );
    assert.equal(code, 0);
    assert.equal(seen[0].env[TOKEN_VARIABLE], SECOND);
    assert.ok(!seen[0].args.some((a) => a.includes(SECOND) || a.includes(SECRET)));
    const text = printed.join('\n');
    for (const secret of [SECRET, FIRST, SECOND]) assert.ok(!text.includes(secret));
    assert.equal(calls.at(-1).url.endsWith('/v1/sessions/revoke'), true);
  });

  test('main signs in to Staging on the test host only, and refuses a live project', async () => {
    const run = async (project) => {
      const { calls, fetchImpl } = provider();
      const seen = [];
      const code = await main(
        ['--environment', 'staging', '--', 'call', 'listPolicies', '--environment', 'staging'],
        { PATH: '/bin' },
        {
          ask: answers({ ...asks, 'Stytch TEST project id': project }),
          fetchImpl,
          print: () => undefined,
          run: async (command, args, env) => {
            seen.push(env);
            return 0;
          },
        },
      );
      return { calls, code, seen };
    };
    const good = await run(PROJECT);
    assert.equal(good.code, 0);
    assert.equal(good.seen[0][TOKEN_VARIABLE], SECOND);
    assert.ok(good.calls.every((c) => c.url.startsWith('https://test.stytch.com/')));
    assert.equal(good.calls.at(-1).url.endsWith('/v1/sessions/revoke'), true);

    const live = await run(PROJECT.replace('project-test-', 'project-live-'));
    assert.equal(live.code, 1);
    assert.equal(live.calls.length, 0);
    assert.equal(live.seen.length, 0);
  });

  test('main says so when a failed sign-in could not be revoked', async () => {
    const printed = [];
    const fetchImpl = async (url) => {
      const path = new URL(url).pathname;
      const ok = path.endsWith('/send') || path === '/v1/otps/authenticate';
      const json = ok ? { email_id: 'e', user_id: 'u', session_token: FIRST } : {};
      return { ok, status: ok ? 200 : 500, text: async () => JSON.stringify(json) };
    };
    const code = await main(
      ['--environment', 'staging'],
      {},
      {
        ask: async (name) => asks[name],
        fetchImpl,
        print: (line) => printed.push(line),
      },
    );
    assert.equal(code, 1);
    assert.ok(printed.some((line) => line.startsWith('The session could not be revoked here')));
  });

  for (const [name, answer] of [
    ['is lost', () => Promise.reject(new Error('down'))],
    ['is a server error', () => ({ ok: false, status: 502, text: async () => '' })],
    ['has no session', () => ({ ok: true, status: 200, text: async () => '{}' })],
    ['is a refusal', () => ({ ok: false, status: 401, text: async () => '{}' })],
  ]) {
    test(`the email code's answer ${name}: main says whether a session may be open`, async () => {
      const printed = [];
      const code = await main(
        ['--environment', 'staging'],
        {},
        {
          ask: async (question) => asks[question],
          fetchImpl: async (url) =>
            url.endsWith('/send')
              ? { ok: true, status: 200, text: async () => '{"email_id":"e"}' }
              : answer(),
          print: (line) => printed.push(line),
        },
      );
      assert.equal(code, 1);
      const said = printed.some((line) => line.includes('may be open at the provider'));
      assert.equal(said, name !== 'is a refusal');
    });
  }

  test('a code typed after an interruption starts no provider call', async () => {
    for (const [question, path] of [
      ['Email code', '/v1/otps/authenticate'],
      ['Authenticator app code', '/v1/totps/authenticate'],
    ]) {
      const { calls, fetchImpl } = provider();
      let stopped = false;
      const ask = async (name) => {
        if (name === question) stopped = true;
        return asks[name];
      };
      await assert.rejects(signIn({ ask, fetchImpl, stopped: () => stopped }), {
        code: 'SIGNIN_INTERRUPTED',
      });
      assert.ok(!calls.some((each) => each.url.endsWith(path)));
    }
  });

  test('main refuses Production before asking anything', async () => {
    let asked = false;
    const code = await main(
      ['--environment', 'production'],
      {},
      {
        ask: async () => {
          asked = true;
          return '';
        },
        print: () => undefined,
      },
    );
    assert.equal(code, 1);
    assert.equal(asked, false);
  });
});

describe('signals (a real helper process, a fake provider)', () => {
  const module = new URL('./staff-sign-in.mjs', import.meta.url).href;
  // the child is `cat` standing in for the shell: it ends when its input closes or on a signal
  const start = ({ slowAt = '', shell = '/bin/cat' } = {}) => {
    const source = `
      import { main } from ${JSON.stringify(module)};
      const asks = ${JSON.stringify(asks)};
      const fetchImpl = async (url, init) => {
        const path = new URL(url).pathname;
        const body = JSON.parse(init.body);
        console.log(path + ' ' + (body.session_token ?? ''));
        if (path === ${JSON.stringify(slowAt)}) await new Promise((done) => setTimeout(done, 400));
        const json = path.endsWith('/send') ? { email_id: 'e' }
          : path.startsWith('/v1/otps') ? { user_id: 'u', session_token: ${JSON.stringify(FIRST)} }
          : { user_id: 'u', session_token: ${JSON.stringify(SECOND)} };
        return { ok: true, status: 200, text: async () => JSON.stringify(json) };
      };
      process.exitCode = await main(['--environment', 'staging'], { SHELL: ${JSON.stringify(shell)}, PATH: process.env.PATH },
        { ask: async (name) => asks[name], fetchImpl });`;
    const helper = spawn(process.execPath, ['--input-type=module', '-e', source]);
    helpers.push(helper);
    let output = '';
    const waiting = [];
    const heard = (chunk) => {
      output += chunk;
      for (const each of waiting) if (output.includes(each.text)) each.done();
    };
    helper.stdout.on('data', heard);
    helper.stderr.on('data', heard);
    const ended = new Promise((done) => {
      helper.on('close', () => done(output));
    });
    const says = (text) =>
      new Promise((done) => {
        if (output.includes(text)) done();
        else waiting.push({ text, done });
      });
    return { helper, ended, says };
  };
  const helpers = [];
  afterEach(() => {
    for (const helper of helpers.splice(0)) helper.kill('SIGKILL');
  });
  const settle = () => new Promise((done) => setTimeout(done, 200));

  for (const signal of ['SIGQUIT', 'SIGTERM', 'SIGHUP']) {
    test(`${signal} while the shell runs ends it and revokes`, { timeout: 20_000 }, async () => {
      const { helper, ended, says } = start();
      await says('Signed in with both factors.');
      await settle();
      helper.kill(signal);
      assert.match(await ended, new RegExp(`/v1/sessions/revoke ${SECOND}`));
    });
  }

  test(
    'SIGINT leaves the shell running; the session is revoked when it ends',
    { timeout: 20_000 },
    async () => {
      const { helper, ended, says } = start();
      await says('Signed in with both factors.');
      await settle();
      helper.kill('SIGINT');
      await settle();
      assert.equal(helper.exitCode, null);
      helper.stdin.end();
      assert.match(await ended, new RegExp(`/v1/sessions/revoke ${SECOND}`));
    },
  );

  test(
    'a shell that ignores SIGTERM is still ended, and the session revoked',
    { timeout: 20_000 },
    async () => {
      const folder = mkdtempSync(join(tmpdir(), 'staff-sign-in-'));
      try {
        const shell = join(folder, 'shell');
        writeFileSync(shell, "#!/bin/sh\ntrap '' TERM\nread -r line\n", { mode: 0o700 });
        const { helper, ended, says } = start({ shell });
        await says('Signed in with both factors.');
        await settle();
        helper.kill('SIGTERM');
        assert.match(await ended, new RegExp(`/v1/sessions/revoke ${SECOND}`));
      } finally {
        rmSync(folder, { recursive: true });
      }
    },
  );

  for (const [slowAt, token] of [
    ['/v1/otps/authenticate', FIRST],
    ['/v1/totps/authenticate', SECOND],
  ]) {
    test(
      `SIGINT during ${slowAt}: the session it opens is revoked and no shell starts`,
      { timeout: 20_000 },
      async () => {
        const { helper, ended, says } = start({ slowAt });
        await says(slowAt);
        helper.kill('SIGINT');
        const output = await ended;
        assert.match(output, new RegExp(`/v1/sessions/revoke ${token}`));
        assert.ok(!output.includes('Signed in with both factors.'));
      },
    );
  }
});
