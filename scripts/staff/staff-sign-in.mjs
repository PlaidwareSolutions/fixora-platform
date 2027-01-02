#!/usr/bin/env node
/**
 * Staff sign-in for the staff script (Development and Staging; FIX-SEC-005 follow-up, runbook staff-script.md).
 *
 * Why it exists. Since FIX-SEC-005 Part 1 the Operations console keeps the provider session on its
 * server and gives the browser only an HttpOnly cookie that is a key to it, so there is no session
 * value to copy from the browser for `staff-call.mjs`. This helper signs a staff member in at the
 * identity provider from their own terminal, with both factors, and hands the session to the script
 * through the environment of a child process and nowhere else.
 *
 *   node scripts/staff/staff-sign-in.mjs --environment development
 *       signs in, then starts your shell with the session set; `exit` ends the shell and revokes it
 *   node scripts/staff/staff-sign-in.mjs --environment development -- call listPolicies --environment development
 *       signs in, runs that one staff-call.mjs command, revokes the session
 *   Staging is the same with `--environment staging` in both places.
 *
 * Boundaries (all enforced below and in the tests):
 * - Development and Staging only: both hold synthetic data and use the vendor's test tier. The
 *   project id must be a Stytch TEST project (`project-test-...`) and the host is the vendor's test
 *   host, so a live project is refused whatever the environment. Production is refused.
 * - The command after `--` must name the environment signed in to, and the child is told which one it
 *   is (FIXORA_STAFF_SESSION_ENVIRONMENT, not a secret): staff-call.mjs refuses another. The helper
 *   cannot tell whether the project id typed is that environment's own; the prompt says so.
 * - It asks for the project id, the project secret (hidden), your work email, the email code
 *   (hidden) and the authenticator code (hidden). Nothing is read from arguments or files, and
 *   nothing is written: no file, no log line, no audit line of its own (staff-call.mjs keeps the
 *   audit). The secret and the session never appear in an argument, an error or a printed line.
 * - The sign-in is the console's own: the login-only email code, then the authenticator code on that
 *   same session (`/v1/otps/email/send`, `/v1/otps/authenticate`, `/v1/totps/authenticate`), so the
 *   API sees two distinct factors exactly as for a console sign-in. It creates no provider user and
 *   enrols nothing (enrolment stays in the console, docs/runbooks/staff-second-factor.md).
 * - The session lasts as long as the provider's staff session (8 hours, the API enforces it). The
 *   helper revokes it when the child ends, when a later step fails and on SIGINT, SIGQUIT,
 *   SIGTERM and SIGHUP; a killed process (SIGKILL) cannot. When it cannot revoke, or the answer that
 *   would have named a session is lost, it says so. The project secret is dropped from the child's
 *   environment, which holds only those two FIXORA_STAFF_SESSION names in addition to your own.
 */
import { spawn } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOKEN_VARIABLE = 'FIXORA_STAFF_SESSION';
export const TOKEN_ENVIRONMENT_VARIABLE = 'FIXORA_STAFF_SESSION_ENVIRONMENT';
export const STYTCH_TEST_HOST = 'https://test.stytch.com';
const PROJECT_ID = /^project-test-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const CODE = /^[0-9]{6}$/;
const TOKEN = /^[\x21-\x7e]{1,8192}$/;
const SESSION_MINUTES = 480;
const TIMEOUT_MS = 30_000;

export class SignInError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SignInError';
    this.code = code;
  }
}

const refuse = (code, message) => {
  throw new SignInError(code, message);
};

/** The environments this helper serves; both use the vendor's test tier. Never Production. */
export const ENVIRONMENTS = Object.freeze(['development', 'staging']);

export function checkEnvironment(value) {
  if (!ENVIRONMENTS.includes(value)) {
    refuse(
      'SIGNIN_ENVIRONMENT',
      'this helper signs in to Development or Staging only (--environment development|staging); Production is not served',
    );
  }
  return value;
}

/** The staff script's own `--environment`, wherever it appears, must be the one signed in to. */
export function checkChildEnvironment(rest, environment) {
  const names = (argument) => argument === '--environment' || argument.startsWith('--environment=');
  if (rest[0] === 'call' && !rest.some(names)) {
    refuse('SIGNIN_USAGE', `add --environment ${environment} to the command after --`);
  }
  rest.forEach((argument, index) => {
    if (!names(argument)) return;
    const named =
      argument === '--environment' ? rest[index + 1] : argument.slice('--environment='.length);
    if (named !== environment) {
      refuse(
        'SIGNIN_ENVIRONMENT',
        `the command after -- must name the environment signed in to (${environment})`,
      );
    }
  });
  return rest;
}

export function checkProjectId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!PROJECT_ID.test(id)) {
    refuse('SIGNIN_PROJECT', 'the project id must be a Stytch TEST project id (project-test-...)');
  }
  return id;
}

export function checkEmail(value) {
  const email = typeof value === 'string' ? value.trim() : '';
  if (!EMAIL.test(email)) refuse('SIGNIN_EMAIL', 'the email address is not readable');
  return email;
}

export function checkCode(value) {
  const code = typeof value === 'string' ? value.trim() : '';
  if (!CODE.test(code)) refuse('SIGNIN_CODE', 'a code is six digits');
  return code;
}

/** One vendor call. The answer is reduced to its status and error type; nothing else is kept in an error. */
async function call(context, path, body) {
  context.onCall?.(1);
  try {
    return await send(context, path, body);
  } finally {
    context.onCall?.(-1);
  }
}

async function send({ fetchImpl, projectId, secret }, path, body) {
  const pair = Buffer.from(`${projectId}:${secret}`, 'utf8').toString('base64');
  let response;
  try {
    response = await fetchImpl(`${STYTCH_TEST_HOST}${path}`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Basic ${pair}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    refuse('SIGNIN_UNAVAILABLE', 'the identity provider could not be reached');
  }
  let parsed;
  try {
    parsed = JSON.parse(await response.text());
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const type =
      typeof parsed?.error_type === 'string' ? parsed.error_type.slice(0, 64) : 'unknown';
    refuse(
      response.status === 429
        ? 'SIGNIN_RATE_LIMITED'
        : response.status >= 500
          ? 'SIGNIN_UNAVAILABLE' // the step may have been taken
          : 'SIGNIN_REFUSED',
      `the identity provider refused the step (status ${String(response.status)}, ${type})`,
    );
  }
  if (parsed === null || typeof parsed !== 'object') {
    refuse('SIGNIN_UNAVAILABLE', 'the identity provider answered something unreadable');
  }
  return parsed;
}

function tokenOf(answer, field) {
  const value = answer[field];
  if (typeof value !== 'string' || !TOKEN.test(value)) {
    refuse('SIGNIN_UNAVAILABLE', `the identity provider's answer had no usable ${field}`);
  }
  return value;
}

/**
 * Both factors, in the console's order. `ask(name, hidden)` returns what the person typed. Returns
 * `{ sessionToken, revoke }`; `revoke()` ends the session at the provider and never throws. From the
 * first token on, any failure revokes; `onSession(revoke)` hands the same way out to a signal.
 */
export async function signIn({
  ask,
  fetchImpl = fetch,
  onSession = () => undefined,
  onCall,
  stopped = () => false,
  onNotRevoked = () => undefined,
  onFirstNotRevoked = () => undefined,
  onMaybeOpen = () => undefined,
}) {
  const goOn = () => {
    if (stopped()) refuse('SIGNIN_INTERRUPTED', 'the sign-in was interrupted');
  };
  const projectId = checkProjectId(await ask('Stytch TEST project id', false));
  const secret = (await ask('Stytch project secret', true)).trim();
  if (!TOKEN.test(secret)) refuse('SIGNIN_SECRET', 'the project secret is empty or unreadable');
  const context = { fetchImpl, projectId, secret, onCall };
  const email = checkEmail(await ask('Your staff work email', false));

  // login only: an address the provider does not know creates nothing and sends nothing
  const sent = await call(context, '/v1/otps/email/send', { email, expiration_minutes: 10 });
  goOn();
  const methodId = tokenOf(sent, sent.email_id === undefined ? 'method_id' : 'email_id');
  const typed = await ask('Email code', true);
  goOn();
  const code = checkCode(typed);
  let first;
  let firstToken;
  try {
    first = await call(context, '/v1/otps/authenticate', {
      method_id: methodId,
      code,
      session_duration_minutes: SESSION_MINUTES,
    });
    firstToken = tokenOf(first, 'session_token');
  } catch (error) {
    // the code may have been accepted, and then a session nobody here can name is open
    if (error.code === 'SIGNIN_UNAVAILABLE') onMaybeOpen();
    throw error;
  }
  let current = firstToken;
  const revoke = () => revokeQuietly(context, current);
  onSession(revoke);
  try {
    goOn();
    const userId = first.user_id ?? first.session?.user_id;
    if (typeof userId !== 'string' || userId === '') {
      refuse('SIGNIN_UNAVAILABLE', "the identity provider's answer had no user");
    }
    const typedTotp = await ask('Authenticator app code', true);
    goOn();
    const totpCode = checkCode(typedTotp);
    // no duration: the factor joins this session and must not extend it
    const second = await call(context, '/v1/totps/authenticate', {
      user_id: userId,
      totp_code: totpCode,
      session_token: firstToken,
    });
    const sessionToken = tokenOf(second, 'session_token');
    current = sessionToken;
    // one sign-in holds one session: another one with the second factor ends the first
    const firstId = first.session?.session_id;
    const secondId = second.session?.session_id;
    if (typeof firstId === 'string' && typeof secondId === 'string' && firstId !== secondId) {
      if (!(await revokeQuietly(context, firstToken))) onFirstNotRevoked();
    }
    goOn();
    return { sessionToken, revoke };
  } catch (error) {
    if (!(await revoke())) onNotRevoked();
    throw error;
  }
}

async function revokeQuietly(context, sessionToken) {
  try {
    await call(context, '/v1/sessions/revoke', { session_token: sessionToken });
    return true;
  } catch {
    return false;
  }
}

/** The child's environment: the person's own, without any Stytch key, plus the session. */
export function childEnvironment(env, sessionToken, environment) {
  const next = {};
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith('STYTCH_') || name.startsWith(TOKEN_VARIABLE)) continue;
    next[name] = value;
  }
  next[TOKEN_VARIABLE] = sessionToken;
  next[TOKEN_ENVIRONMENT_VARIABLE] = environment;
  return next;
}

/** What to run: the staff script for `-- <args>`, otherwise the person's own shell. */
export function childCommand(rest, env, root) {
  if (rest.length === 0) {
    return { command: env.SHELL && env.SHELL !== '' ? env.SHELL : '/bin/sh', args: [] };
  }
  return {
    command: process.execPath,
    args: [join(root, 'scripts', 'staff', 'staff-call.mjs'), ...rest],
  };
}

export function parseArguments(argv) {
  const split = argv.indexOf('--');
  const own = split === -1 ? argv : argv.slice(0, split);
  const rest = split === -1 ? [] : argv.slice(split + 1);
  if (own.length !== 2 || own[0] !== '--environment') {
    refuse('SIGNIN_USAGE', USAGE);
  }
  const environment = checkEnvironment(own[1]);
  return { environment, rest: checkChildEnvironment(rest, environment) };
}

function promptOnTerminal(question, hidden) {
  return new Promise((done, fail) => {
    const { stdin, stderr } = process;
    if (!stdin.isTTY) {
      fail(new SignInError('SIGNIN_USAGE', 'run this in a terminal: it asks for the codes'));
      return;
    }
    stderr.write(`${question}${hidden ? ' (hidden)' : ''}: `);
    if (hidden) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = (error) => {
      if (hidden) stdin.setRawMode(false);
      stdin.removeListener('data', onData);
      stdin.pause();
      while (stdin.read() !== null);
      if (hidden) stderr.write('\n');
      if (error) fail(error);
      else done(value);
    };
    function onData(chunk) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u0003') return finish(new SignInError('SIGNIN_USAGE', 'interrupted'));
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
      return undefined;
    }
    stdin.on('data', onData);
  });
}

const USAGE = [
  'Usage: node scripts/staff/staff-sign-in.mjs --environment <development|staging>',
  '       node scripts/staff/staff-sign-in.mjs --environment <development|staging> -- <staff-call.mjs arguments>',
  'Never Production. It asks for the Stytch TEST project id, the project secret, your work email and',
  'both codes at the terminal; nothing is read from arguments or files, and nothing is written.',
].join('\n');

export async function main(argv, env = process.env, deps = {}) {
  const ask = deps.ask ?? promptOnTerminal;
  // a closed terminal (SIGHUP) must not stop the revoke
  process.stderr.on('error', () => undefined);
  const print = deps.print ?? ((line) => process.stderr.write(`${line}\n`));
  const root = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
  let session;
  let endSession;
  let ending = false;
  let calls = 0;
  // A running child is told to hang up (an interactive shell ignores SIGTERM) and `finally` revokes
  // once it has ended. A provider call in flight is left to answer, so a session it opens is known
  // and revoked. At a prompt the helper revokes what is open and stops.
  const onSignal = (signal) => {
    if (child !== undefined) {
      if (signal !== 'SIGINT') child.kill('SIGHUP');
      return;
    }
    if (ending) return;
    ending = true;
    print('Interrupted: ending any open session at the provider.');
    if (calls > 0) return;
    void Promise.resolve(endSession?.()).then((revoked) => {
      if (revoked === false) print(NOT_REVOKED);
      process.exit(130);
    });
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);
  try {
    const { environment, rest } = parseArguments(argv);
    print(`Signing in to ${environment}: use that environment's own Stytch TEST project.`);
    session = await signIn({
      ask,
      fetchImpl: deps.fetchImpl ?? fetch,
      onSession: (revoke) => {
        endSession = revoke;
      },
      onCall: (change) => {
        calls += change;
      },
      stopped: () => ending,
      onNotRevoked: () => print(NOT_REVOKED),
      onFirstNotRevoked: () => print(MAYBE_OPEN),
      onMaybeOpen: () => print(MAYBE_OPEN),
    });
    print(
      rest.length === 0
        ? `Signed in with both factors. ${TOKEN_VARIABLE} is set in this shell only; type exit to end the session at the provider.`
        : 'Signed in with both factors.',
    );
    const { command, args } = childCommand(rest, env, root);
    const code = await (deps.run ?? runChild)(
      command,
      args,
      childEnvironment(env, session.sessionToken, environment),
    );
    return code;
  } catch (error) {
    print(
      error instanceof SignInError
        ? `${error.code}: ${error.message}`
        : 'SIGNIN_UNAVAILABLE: the sign-in stopped before it finished',
    );
    return error instanceof SignInError && error.code === 'SIGNIN_USAGE' ? 2 : 1;
  } finally {
    if (session !== undefined) {
      const revoked = await session.revoke();
      print(revoked ? 'The session was revoked at the provider.' : NOT_REVOKED);
    }
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
}

const NOT_REVOKED =
  'The session could not be revoked here: it ends by itself within 8 hours; sign out in the console or ask the owner to revoke it in the Stytch dashboard.';
const MAYBE_OPEN =
  'A session with the email code only may be open at the provider: it ends by itself within 8 hours; ask the owner to revoke it in the Stytch dashboard.';
const SIGNALS = Object.freeze(['SIGINT', 'SIGQUIT', 'SIGTERM', 'SIGHUP']);
let child;

function runChild(command, args, env) {
  return new Promise((done) => {
    child = spawn(command, args, { env, stdio: 'inherit' });
    const end = (code) => {
      child = undefined;
      done(code ?? 1);
    };
    child.on('error', () => end(1));
    child.on('exit', end);
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
