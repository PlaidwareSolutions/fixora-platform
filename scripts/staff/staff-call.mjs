#!/usr/bin/env node
/**
 * The audited staff script of OD-W2-05, OD-W3-11 and OD-W4-01 (option A): a named staff member calls
 * one staff operation of the Fixora API from their own terminal, and every call is recorded.
 *
 *   node scripts/staff/staff-call.mjs list
 *   node scripts/staff/staff-call.mjs describe <operationId>
 *   node scripts/staff/staff-call.mjs call <operationId> --environment <development|staging>
 *        [--param name=value]... [--query name=value]... [--body <json> | --body-file <path>]
 *        [--idempotency-key <uuid>] [--audit-file <path>] [--yes] [--dry-run]
 *        [--repeat-on ENGAGEMENT_DELIVERY_DRILL_NOT_READY --repeat-for <seconds, at most 120>]
 *
 * Exit codes: 0 the API answered 2xx (or a dry run); 1 the API refused, or no answer came; 2 usage
 * error or a refusal of this script before anything was sent.
 *
 * WHAT IT MAY CALL. Operations of the committed contract index
 * (`contracts/generated/api/operations.json`) only, by operation id: every operation under
 * `/api/v1/manage/`, every non-streaming GET, and the few named mutations of `EXTRA_MUTATIONS`
 * (pinned by id, method and path). The contract and the host are read from this script's own
 * repository; no option names another root. It
 * adds no permission: the API authorizes every call server-side (two factors, session age, a recent
 * sign-in for power actions), and its own audit row is the authoritative record.
 *
 * WHERE. The API host of `deploy/cloudflare/<environment>.json`, over https, for `development` and
 * `staging` only. There is no production target and no host option. A redirect is an error, so the
 * session is never sent to another host.
 *
 * THE SESSION. Read from the environment variable `FIXORA_STAFF_SESSION`, or typed at a hidden
 * prompt. It is never accepted as an argument, never printed, never written to the audit file and
 * never part of an error message. The staff member signs in themselves (email code and second
 * factor); this script never signs in and never sees a code.
 *
 * THE RECORD. Before the call the script reads `GET /api/v1/me` and names the actor by the internal
 * user id. Two JSON lines go to the audit file (default
 * `~/.local/state/fixora-staff/audit-<environment>.jsonl`, created private): an `intent` line before
 * the request leaves, and an `outcome` line after. Each holds the time, environment, actor,
 * operation, path, the body's key names and SHA-256 (never its values), the idempotency key and the
 * correlation id; the outcome adds the status and the error code. If the intent line cannot be
 * written nothing is sent. An intent with no outcome (an interrupted run) is an unknown outcome. The
 * answer body is printed to the terminal for the operator and is not recorded.
 *
 * A mutation is sent only after the operator types `yes` (or passes `--yes`). When no answer comes
 * the outcome is unknown: repeat the call with the same `--idempotency-key` and the API replays or
 * applies it once.
 *
 * ASKING AGAIN. `--repeat-on ENGAGEMENT_DELIVERY_DRILL_NOT_READY --repeat-for <seconds>` is for
 * `failNotificationForDrill` only: while the notice is not there yet the same call, under the same
 * idempotency key, is sent once a second. The operator confirms once; every pass has its own two
 * lines on record. Any other answer, or none, ends it.
 */
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const ENVIRONMENTS = Object.freeze(['development', 'staging']);
export const TOKEN_VARIABLE = 'FIXORA_STAFF_SESSION';
/** Set beside the session by staff-sign-in.mjs: the environment signed in to. Not a secret. */
export const TOKEN_ENVIRONMENT_VARIABLE = 'FIXORA_STAFF_SESSION_ENVIRONMENT';

/** A session signed in for one environment is never sent to another (staff-sign-in.mjs sets the name). */
export function checkSessionEnvironment(env, environment) {
  const signedInTo = env[TOKEN_ENVIRONMENT_VARIABLE];
  if (signedInTo === undefined || signedInTo === '' || signedInTo === environment) return;
  refuse(
    'STAFF_SESSION_ENVIRONMENT',
    `this shell is signed in to another environment than ${environment}; sign in to ${environment} first`,
  );
}
export const STAFF_PREFIX = '/api/v1/manage/';
export const ACTOR_OPERATION = 'getCurrentUserContext';
/**
 * Mutations outside `/api/v1/manage/` that the exit proofs need. The first two are staff legs. The
 * last two are the technician's own steps, which have no screen yet: they are sent with the
 * synthetic technician's own session (the actor line shows whose). A staff-only session is refused
 * for them: staff roles hold no technician-self permission.
 */
export const EXTRA_MUTATIONS = Object.freeze([
  Object.freeze({
    operationId: 'inviteToOrganization',
    method: 'POST',
    path: '/api/v1/organizations/{organizationId}/invitations',
  }),
  Object.freeze({
    operationId: 'revokeOrganizationInvitation',
    method: 'POST',
    path: '/api/v1/organizations/{organizationId}/invitations/{invitationId}/revoke',
  }),
  Object.freeze({
    operationId: 'createTechnicianProfile',
    method: 'POST',
    path: '/api/v1/technicians/{technicianId}/profile',
  }),
  Object.freeze({
    operationId: 'submitTechnicianProfile',
    method: 'POST',
    path: '/api/v1/technicians/{technicianId}/profile/submit',
  }),
]);
export const TIMEOUT_MS = 30_000;

const OPERATIONS_FILE = 'contracts/generated/api/operations.json';
const OPENAPI_FILE = 'contracts/generated/api/openapi.json';
const PARAMETER_VALUE = /^[A-Za-z0-9._~-]{1,128}$/;
const PARAMETER_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const ERROR_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** A refusal of this script: a stable code and a message that never carries the session. */
export class StaffCallError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StaffCallError';
    this.code = code;
  }
}

const refuse = (code, message) => {
  throw new StaffCallError(code, message);
};

/** The operations of the committed contract index, by operation id. */
export function loadOperations(root) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(root, OPERATIONS_FILE), 'utf8'));
  } catch {
    return refuse('STAFF_CONTRACT_UNREADABLE', `cannot read ${OPERATIONS_FILE}`);
  }
  if (!Array.isArray(parsed?.operations)) {
    return refuse('STAFF_CONTRACT_UNREADABLE', `${OPERATIONS_FILE} lists no operations`);
  }
  const byId = new Map();
  for (const entry of parsed.operations) {
    if (
      typeof entry?.operationId !== 'string' ||
      typeof entry.method !== 'string' ||
      typeof entry.path !== 'string' ||
      !/^\/[A-Za-z0-9/{}._-]*$/.test(entry.path)
    ) {
      return refuse('STAFF_CONTRACT_UNREADABLE', `${OPERATIONS_FILE} holds a malformed operation`);
    }
    byId.set(
      entry.operationId,
      Object.freeze({
        operationId: entry.operationId,
        method: entry.method,
        path: entry.path,
        idempotent: entry.idempotent === true,
        stream: entry.stream === true,
        bearer: Array.isArray(entry.security) && entry.security.includes('bearerAuth'),
      }),
    );
  }
  return byId;
}

/** Whether this script may call the operation: a staff route, a plain read, or a named mutation. */
export function isAllowed(operation) {
  if (operation.stream || !operation.bearer) return false;
  if (operation.method === 'GET') return true;
  // a mutation always carries an idempotency key, so "no answer" can be repeated safely
  if (!operation.idempotent) return false;
  if (operation.path.startsWith(STAFF_PREFIX)) return true;
  return EXTRA_MUTATIONS.some(
    (extra) =>
      extra.operationId === operation.operationId &&
      extra.method === operation.method &&
      extra.path === operation.path,
  );
}

export function selectOperation(operations, operationId) {
  const operation = operations.get(operationId);
  if (operation === undefined) {
    return refuse('STAFF_OPERATION_UNKNOWN', `the contract has no operation "${operationId}"`);
  }
  if (!isAllowed(operation)) {
    return refuse(
      'STAFF_OPERATION_NOT_ALLOWED',
      `"${operationId}" is not a staff operation, a read or a named mutation of this script`,
    );
  }
  return operation;
}

/** The parameters and the request body schema of an operation, from the generated contract. */
export function describeOperation(root, operation) {
  let spec;
  try {
    spec = JSON.parse(readFileSync(join(root, OPENAPI_FILE), 'utf8'));
  } catch {
    return refuse('STAFF_CONTRACT_UNREADABLE', `cannot read ${OPENAPI_FILE}`);
  }
  const entry = spec?.paths?.[operation.path]?.[operation.method.toLowerCase()];
  if (entry === undefined || entry.operationId !== operation.operationId) {
    return refuse('STAFF_CONTRACT_UNREADABLE', `${OPENAPI_FILE} does not describe the operation`);
  }
  const resolved = (schema) =>
    typeof schema?.$ref === 'string'
      ? (spec.components?.schemas?.[schema.$ref.split('/').pop()] ?? schema)
      : schema;
  return {
    summary: typeof entry.summary === 'string' ? entry.summary : '',
    parameters: (entry.parameters ?? [])
      .filter((parameter) => parameter.in === 'path' || parameter.in === 'query')
      .map((parameter) => ({
        name: parameter.name,
        in: parameter.in,
        required: parameter.required === true,
      })),
    body: resolved(entry.requestBody?.content?.['application/json']?.schema) ?? null,
  };
}

/** The API origin of an environment, from the committed edge file; never from an option. */
export function apiOrigin(root, environment) {
  if (!ENVIRONMENTS.includes(environment)) {
    return refuse(
      'STAFF_ENVIRONMENT_REFUSED',
      `--environment must be one of ${ENVIRONMENTS.join(', ')}`,
    );
  }
  let host;
  try {
    host = JSON.parse(readFileSync(join(root, 'deploy/cloudflare', `${environment}.json`), 'utf8'))
      ?.hosts?.['fixora-api'];
  } catch {
    return refuse('STAFF_ORIGIN_UNREADABLE', `cannot read deploy/cloudflare/${environment}.json`);
  }
  if (typeof host !== 'string' || !HOST.test(host)) {
    return refuse(
      'STAFF_ORIGIN_UNREADABLE',
      `deploy/cloudflare/${environment}.json binds no fixora-api host`,
    );
  }
  return `https://${host}`;
}

/** `name=value` pairs as one object; a repeated or malformed pair is refused. */
export function parsePairs(pairs, option) {
  const out = {};
  for (const pair of pairs ?? []) {
    const at = pair.indexOf('=');
    const name = at < 1 ? '' : pair.slice(0, at);
    const value = at < 1 ? '' : pair.slice(at + 1);
    if (!PARAMETER_NAME.test(name) || !PARAMETER_VALUE.test(value) || /^\.+$/.test(value)) {
      return refuse('STAFF_USAGE', `${option} takes name=value with a plain identifier value`);
    }
    if (Object.hasOwn(out, name)) return refuse('STAFF_USAGE', `${option} ${name} is given twice`);
    out[name] = value;
  }
  return out;
}

/** The operation's path with every `{name}` filled; a missing or unused parameter is refused. */
export function fillPath(path, params) {
  const used = new Set();
  const filled = path.replace(/\{([^}]+)\}/g, (_, name) => {
    if (!Object.hasOwn(params, name)) {
      return refuse('STAFF_USAGE', `--param ${name}=... is required by ${path}`);
    }
    used.add(name);
    return encodeURIComponent(params[name]);
  });
  const unused = Object.keys(params).filter((name) => !used.has(name));
  if (unused.length > 0) {
    return refuse('STAFF_USAGE', `${path} has no parameter ${unused.join(', ')}`);
  }
  return filled;
}

/** The request body: a JSON object for a mutation (default `{}`), none for a read. */
export function parseBody(operation, text) {
  if (operation.method === 'GET') {
    if (text !== undefined) return refuse('STAFF_USAGE', 'a read takes no body');
    return undefined;
  }
  if (text === undefined) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return refuse('STAFF_USAGE', 'the body is not JSON');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return refuse('STAFF_USAGE', 'the body must be a JSON object');
  }
  return body;
}

/** The session as the operator supplied it; refused when empty or not a single plain token. */
export function checkToken(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (token === '' || token.length > 8192 || /[^\x21-\x7e]/.test(token)) {
    return refuse(
      'STAFF_SESSION_MISSING',
      `the staff session is read from ${TOKEN_VARIABLE} or the hidden prompt, and it was empty or malformed`,
    );
  }
  return token;
}

/** One request, ready for `fetch`. The session appears in the Authorization header and nowhere else. */
export function buildRequest({ operation, origin, params, query, body, token, keys }) {
  const filled = fillPath(operation.path, params);
  const url = new URL(origin + filled);
  for (const [name, value] of Object.entries(query ?? {})) url.searchParams.set(name, value);
  if (url.origin !== origin || url.protocol !== 'https:') {
    return refuse('STAFF_ORIGIN_UNREADABLE', 'the request would leave the API origin');
  }
  // the route called is the route of the operation named: nothing in a parameter may rewrite it
  if (url.pathname !== filled) {
    return refuse('STAFF_USAGE', 'a parameter value would change the path of the operation');
  }
  const headers = {
    accept: 'application/json',
    authorization: `Bearer ${token}`,
    'x-correlation-id': keys.correlationId,
    'x-fixora-client': 'staff-script',
  };
  if (operation.idempotent) headers['idempotency-key'] = keys.idempotencyKey;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return {
    url: url.toString(),
    path: url.pathname,
    init: {
      method: operation.method,
      headers,
      redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  };
}

/** What the answer says, reduced to the fields the record keeps. */
export function readAnswer(status, text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const code = parsed?.error?.code;
  const id = parsed?.data?.id;
  return {
    status,
    ok: status >= 200 && status < 300,
    json: parsed,
    errorCode: typeof code === 'string' && ERROR_CODE.test(code) ? code : null,
    responseId: typeof id === 'string' && PARAMETER_VALUE.test(id) ? id : null,
  };
}

/**
 * One line of the audit file: the `intent` before the request leaves or the `outcome` after. It
 * never holds the session, a body value or the answer body. The body hash is unsalted, so a small
 * body (a version number, a known id) can be recovered from it by trying values.
 */
export function auditRecord({
  phase,
  at,
  environment,
  origin,
  actorId,
  operation,
  path,
  query,
  body,
  keys,
  answer,
  durationMs,
}) {
  const bodyText = body === undefined ? null : JSON.stringify(body);
  return {
    phase,
    at,
    tool: 'staff-call/1',
    environment,
    origin,
    actor_id: actorId,
    operation_id: operation.operationId,
    method: operation.method,
    path,
    query_keys: Object.keys(query ?? {}).sort(),
    body_keys: body === undefined ? [] : Object.keys(body).sort(),
    body_sha256: bodyText === null ? null : createHash('sha256').update(bodyText).digest('hex'),
    idempotency_key: operation.idempotent ? keys.idempotencyKey : null,
    correlation_id: keys.correlationId,
    ...(phase === 'intent'
      ? {}
      : {
          status: answer?.status ?? null,
          error_code: answer === null ? 'STAFF_CALL_NO_ANSWER' : answer.errorCode,
          response_id: answer?.responseId ?? null,
          duration_ms: durationMs,
        }),
  };
}

export function defaultAuditFile(environment, home = homedir()) {
  return join(home, '.local/state/fixora-staff', `audit-${environment}.jsonl`);
}

export function appendAudit(file, record) {
  // private when this script creates the folder; an existing folder keeps its own permissions
  const created = mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  if (created !== undefined) chmodSync(dirname(file), 0o700);
  appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/**
 * Sends one allowed operation as the signed-in staff member and records it. `deps` carries the
 * effects (fetch, clock, identifiers, the audit sink, the confirmation), so the flow is testable.
 */
/** Between two passes of a repeated call, and the longest a repeated call may run. */
const REPEAT_EVERY_MS = 1000;
export const MAX_REPEAT_SECONDS = 120;
/**
 * The one operation that may be asked again, and the one answer it is asked again on: the delivery
 * drill, whose notice does not exist yet (FIX-VS-010 plan section 12). Any other staff change would
 * go through later, on a state the operator never saw.
 */
export const REPEATABLE = Object.freeze({
  operationId: 'failNotificationForDrill',
  code: 'ENGAGEMENT_DELIVERY_DRILL_NOT_READY',
});

/**
 * `--repeat-on <CODE> --repeat-for <seconds>`: both or neither, and for the pair `REPEATABLE` only.
 * Any other answer, no answer at all and an unwritten record end the call at once.
 */
export function repeatOf({ repeatOn, repeatFor }, operation) {
  if (repeatOn === undefined && repeatFor === undefined) return null;
  if (repeatOn === undefined || repeatFor === undefined) {
    return refuse('STAFF_USAGE', '--repeat-on and --repeat-for go together');
  }
  if (operation.operationId !== REPEATABLE.operationId || repeatOn !== REPEATABLE.code) {
    return refuse(
      'STAFF_USAGE',
      `--repeat-on is for ${REPEATABLE.operationId} with ${REPEATABLE.code} only`,
    );
  }
  const seconds = /^[0-9]{1,3}$/.test(repeatFor) ? Number(repeatFor) : 0;
  if (seconds < 1 || seconds > MAX_REPEAT_SECONDS) {
    return refuse('STAFF_USAGE', `--repeat-for must be 1 to ${String(MAX_REPEAT_SECONDS)} seconds`);
  }
  return Object.freeze({ code: repeatOn, seconds });
}

export async function runCall(options, deps) {
  const { root, environment, operationId } = options;
  const operations = loadOperations(root);
  const operation = selectOperation(operations, operationId);
  const actorOperation = operations.get(ACTOR_OPERATION);
  if (actorOperation === undefined) {
    return refuse('STAFF_CONTRACT_UNREADABLE', `the contract has no ${ACTOR_OPERATION}`);
  }
  const origin = apiOrigin(root, environment);
  const params = parsePairs(options.params, '--param');
  const query = parsePairs(options.queries, '--query');
  if (operation.method !== 'GET' && Object.keys(query).length > 0) {
    return refuse('STAFF_USAGE', '--query is for reads');
  }
  const body = parseBody(operation, options.bodyText);
  const idempotencyKey = options.idempotencyKey ?? deps.uuid();
  if (!UUID.test(idempotencyKey)) {
    return refuse('STAFF_USAGE', '--idempotency-key must be a lower-case UUID');
  }
  const repeat = repeatOf(options, operation);
  const keys = { idempotencyKey, correlationId: deps.uuid() };
  // built once without the session, so a malformed call is refused before the session is read
  const preview = buildRequest({ operation, origin, params, query, body, token: '-', keys });
  deps.print(`${operation.method} ${origin}${preview.path}  (${operation.operationId})`);
  if (body !== undefined) deps.print(`body: ${JSON.stringify(body)}`);
  if (operation.idempotent) deps.print(`idempotency key: ${keys.idempotencyKey}`);
  deps.print(`correlation id: ${keys.correlationId}`);
  if (options.dryRun) {
    deps.print('dry run: nothing was sent');
    return 0;
  }

  const token = checkToken(await deps.readToken());
  const send = async (request) => {
    const response = await deps.fetch(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return readAnswer(response.status, await response.text());
  };

  // the named actor: the API's own answer to "who is this session"
  let me;
  try {
    me = await send(
      buildRequest({
        operation: actorOperation,
        origin,
        params: {},
        query: {},
        body: undefined,
        token,
        keys: { idempotencyKey, correlationId: deps.uuid() },
      }),
    );
  } catch {
    deps.print('no answer from the API while reading the signed-in actor; nothing was sent');
    return 1;
  }
  const actorId = me.json?.data?.user_id;
  if (
    !me.ok ||
    me.json?.data?.registered !== true ||
    typeof actorId !== 'string' ||
    !UUID.test(actorId)
  ) {
    deps.print(
      `the session was not accepted as a registered user (status ${String(me.status)}${me.errorCode === null ? '' : `, ${me.errorCode}`}); nothing was sent`,
    );
    return 1;
  }
  deps.print(`actor: ${actorId}`);

  if (operation.method !== 'GET' && !options.yes && !(await deps.confirm())) {
    deps.print('not confirmed: nothing was sent');
    return 2;
  }

  const until = deps.now() + (repeat?.seconds ?? 0) * 1000;
  let answer;
  let recorded;
  // one pass, or one for each second while the API answers the one code the operator named
  for (;;) {
    const started = deps.now();
    const recordOf = (phase, answer) =>
      auditRecord({
        phase,
        at: new Date(started).toISOString(),
        environment,
        origin,
        actorId,
        operation,
        path: preview.path,
        query,
        body,
        keys,
        answer,
        durationMs: deps.now() - started,
      });
    // the intent is on record before anything leaves: with no record, nothing is sent
    try {
      deps.audit(recordOf('intent', null));
    } catch {
      return refuse('STAFF_AUDIT_UNWRITABLE', 'the audit file cannot be written; nothing was sent');
    }
    try {
      answer = await send(buildRequest({ operation, origin, params, query, body, token, keys }));
    } catch {
      answer = null;
    }
    const outcome = recordOf('outcome', answer);
    recorded = true;
    try {
      deps.audit(outcome);
    } catch {
      // the request was SENT: say so, hand the operator the line that could not be written, go on
      recorded = false;
      process.stderr.write(
        'staff-call WARNING the request was SENT but its outcome was not recorded\n',
      );
      deps.print(
        'SENT, but the outcome line could not be appended to the audit file. Keep this line:',
      );
      deps.print(JSON.stringify(outcome));
    }
    if (answer === null) {
      deps.print(
        operation.method === 'GET'
          ? 'no answer: the read can be repeated'
          : `no answer: the outcome is unknown. Repeat with --idempotency-key ${keys.idempotencyKey}`,
      );
      return 1;
    }
    if (repeat === null || !recorded || answer.errorCode !== repeat.code) break;
    if (deps.now() + REPEAT_EVERY_MS > until) {
      deps.print(`still ${repeat.code} after ${String(repeat.seconds)} seconds: stopped`);
      break;
    }
    deps.print(`${repeat.code}: asking again`);
    await deps.sleep(REPEAT_EVERY_MS);
  }
  deps.print(
    `status: ${String(answer.status)}${answer.errorCode === null ? '' : ` ${answer.errorCode}`}`,
  );
  if (answer.json !== null) deps.print(JSON.stringify(answer.json, null, 2));
  return answer.ok && recorded ? 0 : 1;
}

function promptHidden(question) {
  return new Promise((done, fail) => {
    const { stdin, stderr } = process;
    if (!stdin.isTTY) {
      fail(
        new StaffCallError(
          'STAFF_SESSION_MISSING',
          `set ${TOKEN_VARIABLE} or run in a terminal to type the session at the hidden prompt`,
        ),
      );
      return;
    }
    stderr.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = (error) => {
      stdin.setRawMode(false);
      stdin.removeListener('data', onData);
      stdin.pause();
      // anything pasted after the first line is dropped, so it can never answer the confirmation
      while (stdin.read() !== null);
      stderr.write('\n');
      if (error) fail(error);
      else done(value);
    };
    function onData(chunk) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return finish();
        if (char === '\u0003') return finish(new StaffCallError('STAFF_USAGE', 'interrupted'));
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
      return undefined;
    }
    stdin.on('data', onData);
  });
}

function confirmOnTerminal() {
  return new Promise((done) => {
    if (!process.stdin.isTTY) {
      done(false);
      return;
    }
    const reader = createInterface({ input: process.stdin, output: process.stderr });
    reader.question('Type yes to send this as the actor above: ', (answer) => {
      reader.close();
      done(answer.trim() === 'yes');
    });
  });
}

const USAGE = [
  'Usage: node scripts/staff/staff-call.mjs list',
  '       node scripts/staff/staff-call.mjs describe <operationId>',
  '       node scripts/staff/staff-call.mjs call <operationId> --environment <development|staging>',
  '            [--param name=value]... [--query name=value]... [--body <json> | --body-file <path>]',
  '            [--idempotency-key <uuid>] [--audit-file <path>] [--yes] [--dry-run]',
  '            [--repeat-on ENGAGEMENT_DELIVERY_DRILL_NOT_READY --repeat-for <seconds, at most 120>]',
  `The session is read from ${TOKEN_VARIABLE} or a hidden prompt, never from an argument.`,
].join('\n');

export async function main(argv, env = process.env) {
  const print = (line) => process.stdout.write(`${line}\n`);
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        environment: { type: 'string' },
        param: { type: 'string', multiple: true },
        query: { type: 'string', multiple: true },
        body: { type: 'string' },
        'body-file': { type: 'string' },
        'idempotency-key': { type: 'string' },
        'audit-file': { type: 'string' },
        'repeat-on': { type: 'string' },
        'repeat-for': { type: 'string' },
        yes: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
    // always this script's own repository: another root could name another host and contract
    const root = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
    const [command, operationId, ...rest] = positionals;
    if (values.help || command === undefined) {
      print(USAGE);
      return values.help ? 0 : 2;
    }
    if (command === 'list' && operationId === undefined) {
      for (const operation of [...loadOperations(root).values()].filter(isAllowed)) {
        print(`${operation.method.padEnd(5)} ${operation.operationId}  ${operation.path}`);
      }
      return 0;
    }
    if (command === 'describe' && operationId !== undefined && rest.length === 0) {
      const operation = selectOperation(loadOperations(root), operationId);
      const described = describeOperation(root, operation);
      print(`${operation.method} ${operation.path}  (${operation.operationId})`);
      if (described.summary !== '') print(described.summary);
      for (const parameter of described.parameters) {
        print(
          `--${parameter.in === 'path' ? 'param' : 'query'} ${parameter.name}=...${parameter.required ? '' : '  (optional)'}`,
        );
      }
      print(
        described.body === null ? 'no body' : `body: ${JSON.stringify(described.body, null, 2)}`,
      );
      return 0;
    }
    if (command !== 'call' || operationId === undefined || rest.length > 0) {
      return refuse('STAFF_USAGE', USAGE);
    }
    if (values.environment === undefined) return refuse('STAFF_USAGE', '--environment is required');
    checkSessionEnvironment(env, values.environment);
    if (values.body !== undefined && values['body-file'] !== undefined) {
      return refuse('STAFF_USAGE', 'give --body or --body-file, not both');
    }
    let bodyText = values.body;
    if (values['body-file'] !== undefined) {
      try {
        bodyText = readFileSync(values['body-file'], 'utf8');
      } catch {
        return refuse('STAFF_USAGE', 'cannot read --body-file');
      }
    }
    const auditFile = values['audit-file'] ?? defaultAuditFile(values.environment);
    return await runCall(
      {
        root,
        environment: values.environment,
        operationId,
        params: values.param,
        queries: values.query,
        bodyText,
        idempotencyKey: values['idempotency-key'],
        repeatOn: values['repeat-on'],
        repeatFor: values['repeat-for'],
        yes: values.yes === true,
        dryRun: values['dry-run'] === true,
      },
      {
        fetch: globalThis.fetch,
        uuid: randomUUID,
        now: Date.now,
        sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
        print,
        audit: (record) => appendAudit(auditFile, record),
        confirm: confirmOnTerminal,
        readToken: () =>
          env[TOKEN_VARIABLE] === undefined || env[TOKEN_VARIABLE] === ''
            ? promptHidden('Staff session (hidden): ')
            : Promise.resolve(env[TOKEN_VARIABLE]),
      },
    );
  } catch (error) {
    if (error instanceof StaffCallError) {
      process.stderr.write(`staff-call REFUSED ${error.code}: ${error.message}\n`);
      return 2;
    }
    // parseArgs errors name the option only; anything else is reported without its message
    const usage = error?.code?.startsWith?.('ERR_PARSE_ARGS') === true;
    process.stderr.write(
      usage
        ? `staff-call REFUSED STAFF_USAGE: ${error.message}\n`
        : 'staff-call ERROR unexpected failure\n',
    );
    return 2;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
