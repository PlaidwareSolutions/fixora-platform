#!/usr/bin/env node
/**
 * Removes the authenticator app of ONE staff member who lost it, and ends that person's open sessions
 * (Development and Staging; FIX-SEC-004, runbook docs/runbooks/staff-second-factor.md section 3).
 *
 *   node scripts/staff/staff-remove-authenticator.mjs --environment <development|staging>
 *
 * For the owner only: it needs the project secret of the identity provider.
 *
 * Boundaries (all enforced below and in the tests):
 * - The vendor's test host only, with a Stytch TEST project id (`project-test-...`). Production is
 *   refused. The helper cannot tell whether the project typed is that environment's own; it says so.
 * - One person per run, by work email. It stops unless exactly one user has that address.
 * - It asks for the project id, the project secret (hidden) and the email at the terminal; nothing is
 *   read from arguments, the environment or files. The terminal's echo is off from before the first
 *   question to the end and all three answers are hidden, so a secret pasted early, twice or at the
 *   wrong question is not shown. The project id and the email are shown with what was found.
 * - It shows what it found and changes nothing before a typed `yes`. What was typed before that
 *   question was asked never answers it.
 * - It calls five operations and no other: search a user, read that user, list that user's sessions,
 *   revoke a session, delete a TOTP entry. The user, the email and every other factor stay.
 * - DONE is said only after a fresh read shows no TOTP entry and no open session.
 *
 * The record: an `intent` line before the first change and an `outcome` line at the end, in the local
 * audit file of the staff script. They hold the provider's user id, counts and the local account
 * name; never the secret, the email, or a session or TOTP id. If the intent line cannot be written,
 * nothing is changed.
 *
 * Exit codes: 0 done, or nothing to remove; 1 not done or not proven (it says what is left); 2 usage.
 */
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { appendAudit, defaultAuditFile } from './staff-call.mjs';
import {
  ENVIRONMENTS,
  STYTCH_TEST_HOST,
  SignInError,
  checkEmail,
  checkProjectId,
} from './staff-sign-in.mjs';

const TOOL = 'staff-remove-authenticator/1';
const SECRET = /^[\x21-\x7e]{1,8192}$/;
const USER_ID = /^user-test-[A-Za-z0-9-]{1,64}$/;
const TOTP_ID = /^totp-test-[A-Za-z0-9-]{1,64}$/;
const SESSION_ID = /^session-test-[A-Za-z0-9-]{1,64}$/;
const ERROR_TYPE = /^[a-z0-9_]{1,64}$/;
const TIMEOUT_MS = 30_000;
/** A session may begin while the run is under way: how often the sessions are read and ended. */
const SESSION_ROUNDS = 3;

const USAGE = [
  'Usage: node scripts/staff/staff-remove-authenticator.mjs --environment <development|staging>',
  'Never Production. It asks for the Stytch TEST project id, the project secret and the work email of',
  'one person at the terminal; nothing is read from arguments or files.',
].join('\n');

const AGAIN =
  'Before you run this command again, ask the person whether they have set up a new authenticator since: another run would remove it too.';
const NEW_ENTRY =
  'An authenticator was set up during this run. Do NOT run this command again yet: ask the person, by the channel used to confirm who they are, whether they set it up. If yes, stop here. If no, tell the engineering lead first.';

export class RemovalError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RemovalError';
    this.code = code;
  }
}

const refuse = (code, message) => {
  throw new RemovalError(code, message);
};

export function parseArguments(argv) {
  if (argv.length !== 2 || argv[0] !== '--environment') refuse('REMOVE_USAGE', USAGE);
  if (!ENVIRONMENTS.includes(argv[1])) {
    refuse('REMOVE_USAGE', 'Development or Staging only; Production is not served');
  }
  return argv[1];
}

/** One vendor call. An error keeps the status and the error type only. */
async function call({ fetchImpl, projectId, secret }, method, path, body) {
  let status;
  let parsed = null;
  try {
    const response = await fetchImpl(`${STYTCH_TEST_HOST}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Basic ${Buffer.from(`${projectId}:${secret}`, 'utf8').toString('base64')}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    status = response.status;
    parsed = JSON.parse(await response.text());
  } catch {
    if (status === undefined) {
      refuse('REMOVE_UNAVAILABLE', 'the identity provider could not be reached');
    }
  }
  if (status !== 200) {
    const type = ERROR_TYPE.test(parsed?.error_type) ? parsed.error_type : 'unknown';
    refuse(
      status === 401 ? 'REMOVE_CREDENTIALS' : 'REMOVE_REFUSED',
      status === 401
        ? 'the identity provider refused the project id or the secret'
        : `the identity provider refused the step (status ${String(status)}, ${type})`,
    );
  }
  if (parsed === null || typeof parsed !== 'object') unreadable();
  return parsed;
}

const unreadable = () =>
  refuse('REMOVE_UNAVAILABLE', 'the identity provider answered something unreadable');

/** The ids of a list, each of the expected form: an unknown form is never put into a path. */
function idsOf(list, field, form) {
  if (!Array.isArray(list)) return unreadable();
  return list.map((entry) => {
    const id = entry?.[field];
    return typeof id === 'string' && form.test(id) ? id : unreadable();
  });
}

const sameEmail = (left, right) =>
  typeof left === 'string' && left.toLowerCase() === right.toLowerCase();

async function findUser(context, email) {
  const answer = await call(context, 'POST', '/v1/users/search', {
    limit: 10,
    query: {
      operator: 'AND',
      operands: [{ filter_name: 'email_address', filter_value: [email] }],
    },
  });
  if (!Array.isArray(answer.results)) unreadable();
  if (answer.results.length !== 1) {
    refuse(
      'REMOVE_PERSON',
      `${String(answer.results.length)} users have this email address here; exactly one is needed`,
    );
  }
  return idsOf(answer.results, 'user_id', USER_ID)[0];
}

/** What the person has now, read fresh from the provider. */
async function readPerson(context, userId, email) {
  const user = await call(context, 'GET', `/v1/users/${userId}`);
  if (user.user_id !== userId || !Array.isArray(user.emails)) unreadable();
  if (!user.emails.some((entry) => sameEmail(entry?.email, email))) {
    refuse('REMOVE_PERSON', 'the user found does not have this email address');
  }
  return {
    emails: user.emails.length,
    totps: idsOf(user.totps, 'totp_id', TOTP_ID),
    sessions: await readSessions(context, userId),
  };
}

async function readSessions(context, userId) {
  const answer = await call(context, 'GET', `/v1/sessions?user_id=${userId}`);
  const ids = idsOf(answer.sessions, 'session_id', SESSION_ID);
  if (answer.sessions.some((session) => session.user_id !== userId)) unreadable();
  return ids;
}

/**
 * The whole run. `deps`: `ask(question, { hidden, fresh })`, `print`, `audit(record)`, `stopped()`,
 * `fetchImpl`, `now`, `uuid`, `operator`. Returns the exit code.
 */
export async function removeAuthenticator(environment, deps) {
  const { ask, print, stopped = () => false } = deps;
  const goOn = () => {
    if (stopped()) refuse('REMOVE_INTERRUPTED', 'the run was interrupted');
  };
  print(`Remove a lost authenticator app in ${environment}.`);
  print(`Use the Stytch TEST project of ${environment}; this command cannot check that it is.`);
  const projectId = checkProjectId(await ask('Stytch TEST project id', { hidden: true }));
  const secret = (await ask('Stytch project secret', { hidden: true })).trim();
  if (!SECRET.test(secret)) refuse('REMOVE_SECRET', 'the project secret is empty or unreadable');
  const email = checkEmail(
    await ask('Work email of the person who lost the authenticator', { hidden: true, fresh: true }),
  );
  const context = { fetchImpl: deps.fetchImpl ?? fetch, projectId, secret };

  const userId = await findUser(context, email);
  const found = await readPerson(context, userId, email);
  print('');
  print(`Environment: ${environment} (${projectId})`);
  print(`Person: ${email} (${userId}, email addresses: ${String(found.emails)})`);
  print(`Authenticator entries: ${String(found.totps.length)}`);
  print(`Open sessions: ${String(found.sessions.length)}`);
  if (found.totps.length === 0 && found.sessions.length === 0) {
    print('There is nothing to remove. Nothing was changed.');
    return 0;
  }
  goOn();
  const typed = await ask(
    'Remove these authenticator entries and end all sessions of this person? Type yes',
    { fresh: true },
  );
  goOn();
  if (typed.trim() !== 'yes') refuse('REMOVE_NOT_CONFIRMED', 'you did not type yes');

  const runId = deps.uuid();
  const record = (phase, more) => ({
    phase,
    at: new Date(deps.now()).toISOString(),
    tool: TOOL,
    run_id: runId,
    environment,
    origin: STYTCH_TEST_HOST,
    operator: deps.operator,
    provider_user_id: userId,
    ...more,
  });
  try {
    deps.audit(
      record('intent', { totp_entries: found.totps.length, sessions: found.sessions.length }),
    );
  } catch {
    refuse('REMOVE_AUDIT_UNWRITABLE', 'the audit file cannot be written');
  }

  const { left, error } = await change(context, userId, email, found, goOn);
  const done = left !== undefined && left.totps.length === 0 && left.sessions.length === 0;
  const outcome = record('outcome', {
    result: done ? 'removed' : left === undefined ? 'unknown' : 'incomplete',
    totp_entries_left: left?.totps.length ?? null,
    sessions_left: left?.sessions.length ?? null,
    error_code: done ? null : (error?.code ?? null),
  });
  let recorded = true;
  try {
    deps.audit(outcome);
  } catch {
    recorded = false;
    print('The outcome line could not be appended to the audit file. Keep this line:');
    print(JSON.stringify(outcome));
  }
  if (done) {
    print('DONE. No authenticator entry and no open session is left. The user stays.');
    return recorded ? 0 : 1;
  }
  if (error !== undefined) print(`${error.code}: ${error.message}`);
  print(
    left === undefined
      ? 'NOT PROVEN: changes may have been made, and the check afterwards failed.'
      : `NOT DONE: authenticator entries left: ${String(left.totps.length)}, open sessions left: ${String(left.sessions.length)}.`,
  );
  print(left?.totps.some((id) => !found.totps.includes(id)) ? NEW_ENTRY : AGAIN);
  return 1;
}

/**
 * Sessions first, then the entries, then the sessions that began meanwhile. Only the entries the
 * operator saw are deleted. A failed step ends the changes, and the check is still made: an answer
 * that was lost may hide a change that was done.
 */
async function change(context, userId, email, found, goOn) {
  let error;
  const endSessions = async (sessions) => {
    for (const sessionId of sessions) {
      goOn();
      await gone(call(context, 'POST', '/v1/sessions/revoke', { session_id: sessionId }));
    }
  };
  try {
    await endSessions(found.sessions);
    for (const totpId of found.totps) {
      goOn();
      await gone(call(context, 'DELETE', `/v1/users/totps/${totpId}`));
    }
    for (let round = 1; round < SESSION_ROUNDS; round += 1) {
      const sessions = await readSessions(context, userId);
      if (sessions.length === 0) break;
      await endSessions(sessions);
    }
  } catch (caught) {
    error = known(caught);
  }
  try {
    return { left: await readPerson(context, userId, email), error };
  } catch (caught) {
    return { left: undefined, error: error ?? known(caught) };
  }
}

/** What the provider no longer knows is gone already; the check afterwards is what counts. */
async function gone(step) {
  try {
    await step;
  } catch (error) {
    if (!(error instanceof RemovalError) || !/\(status 404, /.test(error.message)) throw error;
  }
}

const known = (error) =>
  error instanceof RemovalError
    ? error
    : new RemovalError('REMOVE_UNEXPECTED', 'the run stopped on an unexpected failure');

/**
 * The terminal for the whole run. Raw mode, so the terminal itself echoes nothing, is on before
 * anything is written and until `close`; this reader shows what may be shown. Input that arrived
 * before a question is kept for it, except for a `fresh` one.
 */
export function openTerminal(stdin, stderr) {
  if (!stdin.isTTY) refuse('REMOVE_USAGE', 'run this in a terminal: it asks for the secret');
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  let waiting = [];
  let current;
  let value = '';
  let interrupted = false;
  const settle = (action) => {
    const asked = current;
    current = undefined;
    value = '';
    stderr.write('\n');
    action(asked);
  };
  const stop = () => {
    interrupted = true;
    waiting = [];
    if (current !== undefined) {
      settle(({ fail }) => fail(new RemovalError('REMOVE_INTERRUPTED', 'the run was interrupted')));
    }
  };
  const pump = () => {
    while (current !== undefined && waiting.length > 0) {
      const key = waiting.shift();
      if (key === '\r' || key === '\n') {
        const answer = value;
        settle(({ done }) => done(answer));
      } else if (key === '\u007f' || key === '\b') {
        if (value !== '' && !current.hidden) stderr.write('\b \b');
        value = value.slice(0, -1);
      } else if (key >= ' ') {
        value += key;
        if (!current.hidden) stderr.write(key);
      }
    }
  };
  const onData = (chunk) => {
    // a paste may arrive wrapped in the terminal's own marks
    const text = chunk.replaceAll('\u001b[200~', '').replaceAll('\u001b[201~', '');
    if (text.includes('\u0003')) {
      stop();
      return;
    }
    waiting.push(...text);
    pump();
  };
  stdin.on('data', onData);
  stdin.on('end', stop);
  stdin.resume();
  return {
    ask(question, { hidden = false, fresh = false } = {}) {
      if (interrupted) refuse('REMOVE_INTERRUPTED', 'the run was interrupted');
      if (fresh) waiting = [];
      stderr.write(`${question}${hidden ? ' (hidden)' : ''}: `);
      return new Promise((done, fail) => {
        current = { done, fail, hidden };
        pump();
      });
    },
    stop,
    stopped: () => interrupted,
    close() {
      stdin.off('data', onData);
      stdin.off('end', stop);
      stdin.setRawMode(false);
      stdin.pause();
    },
  };
}

const SIGNALS = Object.freeze(['SIGINT', 'SIGQUIT', 'SIGTERM', 'SIGHUP']);

export async function main(argv, deps = {}) {
  const { stdin, stderr } = process;
  // a closed terminal must not stop the check or the outcome line
  stderr.on('error', () => undefined);
  const print = deps.print ?? ((line) => stderr.write(`${line}\n`));
  let terminal;
  const onSignal = () => terminal?.stop();
  for (const signal of SIGNALS) process.on(signal, onSignal);
  try {
    const environment = parseArguments(argv);
    terminal = deps.terminal ?? openTerminal(stdin, stderr);
    return await removeAuthenticator(environment, {
      ask: terminal.ask,
      stopped: terminal.stopped,
      print,
      fetchImpl: deps.fetchImpl,
      now: deps.now ?? Date.now,
      uuid: deps.uuid ?? randomUUID,
      operator: deps.operator ?? userInfo().username,
      audit: deps.audit ?? ((line) => appendAudit(defaultAuditFile(environment), line)),
    });
  } catch (error) {
    // everything thrown out of the run was thrown before the first change
    const plain = error instanceof RemovalError || error instanceof SignInError;
    print(
      plain
        ? `${error.code}: ${error.message}`
        : 'REMOVE_UNEXPECTED: the run stopped on an unexpected failure',
    );
    if (error?.code === 'REMOVE_USAGE') return 2;
    print('Nothing was changed.');
    return 1;
  } finally {
    try {
      terminal?.close();
    } catch {
      // the terminal is gone: there is no echo to turn on again
    }
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
