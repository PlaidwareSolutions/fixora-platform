import { AssertionError } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { isProviderFailure } from '@fixora/platform-adapters';
import {
  type PortMethod,
  type PortOutcome,
  paymentPortSuite,
} from '@fixora/platform-payments/testing';

import {
  type MadeBy,
  NotReached,
  createTestModeHost,
  labelOf,
  safeWord,
} from './test-mode-host.js';
import { STRIPE_API_VERSION, type StripeFetch } from '../transport.js';

/**
 * TEST SUPPORT, never in the built package: runs the shared port suite against the real adapter in
 * Stripe's test mode (FIX-COM-006 box 4, plan P2-10). Manual and gated, like the smoke run and with the
 * same variables; no workflow reads them. See the package README for the command.
 *
 * The record it prints holds case names, Stripe's own words for a kind, a status or an error code, and
 * times. No id, key, message or address: it may be put in a public repository.
 */
const SECRET_VAR = 'STRIPE_SMOKE_SECRET_KEY';
const ACCOUNT_VAR = 'STRIPE_SMOKE_CONNECTED_ACCOUNT';

interface CaseRecord {
  readonly case: string;
  readonly madeBy: MadeBy | '-';
  readonly outcome: string;
  /** What Stripe answered to the adapter, before anything was changed on our side. */
  readonly stripe: readonly string[];
  readonly ms: number;
}

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const kindOf = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'list' : typeof value;

/** Where a fixture's fields are absent from, or of another kind in, what Stripe really answered. */
export function differences(fixture: unknown, real: unknown, path = ''): string[] {
  // a fixture's `null` claims nothing about the kind; metadata is Fixora's own
  if (fixture === null) return [];
  if (kindOf(fixture) !== kindOf(real)) {
    const found = real === undefined ? 'absent' : kindOf(real);
    return [`${path}: fixture ${kindOf(fixture)}, Stripe ${found}`];
  }
  if (Array.isArray(fixture) && Array.isArray(real)) {
    return fixture.length === 0 || real.length === 0
      ? []
      : differences(fixture[0], real[0], `${path}[]`);
  }
  if (!isObj(fixture) || !isObj(real)) return [];
  return Object.entries(fixture)
    .filter(([key]) => key !== 'metadata')
    .flatMap(([key, value]) => differences(value, real[key], path === '' ? key : `${path}.${key}`));
}

/** The fixture that stands for an object Stripe answered. */
function fixtureOf(body: Obj): string | undefined {
  switch (body.object) {
    case 'customer':
    case 'setup_intent':
    case 'account_link':
      return body.object;
    case 'payment_intent':
      if (body.status === 'requires_capture') return 'payment_intent_requires_capture';
      if (body.status !== 'succeeded' || !isObj(body.latest_charge)) return undefined;
      // read before a refund: only a charge that is taken, or read as one, asks for Stripe's fees as well
      if (typeof body.latest_charge.balance_transaction === 'string') {
        return 'payment_intent_read_before_refund';
      }
      if (body.latest_charge.application_fee_amount === null) {
        return 'payment_intent_captured_without_fee';
      }
      return 'payment_intent_captured';
    case 'refund':
      return ['succeeded', 'pending'].includes(String(body.status))
        ? `refund_${String(body.status)}`
        : undefined;
    case 'account':
      return body.details_submitted === true ? 'account' : 'account_new_v2_read_by_v1';
    case 'v2.core.account':
      return 'account_v2';
    case 'balance_settings':
      return 'balance_settings_manual';
    case 'payout':
      return body.status === 'pending' ? 'payout_pending' : undefined;
    default:
      return undefined;
  }
}

/** Compares every answer of the run with the fixtures the tests of CI use. */
function fixtureCheck() {
  // read from the package folder: the run starts there, from source or compiled
  const read = (name: string) =>
    JSON.parse(readFileSync(`src/fixtures/${name}.json`, 'utf8')) as Record<string, unknown>;
  const objects = read('objects');
  const errorsInFixtures = new Set(
    Object.values(read('errors')).flatMap((one) =>
      isObj(one) && typeof one.status === 'number' ? [labelOf(one.status, one.body)] : [],
    ),
  );
  const seen = new Map<string, { count: number; differs: Set<string> }>();
  const errors = new Map<string, number>();
  return {
    see: (status: number, body: unknown): void => {
      if (!isObj(body)) return;
      if (isObj(body.error)) {
        const label = labelOf(status, body);
        errors.set(label, (errors.get(label) ?? 0) + 1);
        return;
      }
      const name = fixtureOf(body);
      if (name === undefined || objects[name] === undefined) return;
      const entry = seen.get(name) ?? { count: 0, differs: new Set<string>() };
      entry.count += 1;
      for (const one of differences(objects[name], body)) entry.differs.add(one);
      seen.set(name, entry);
    },
    result: () => ({
      objects: [...seen].map(([fixture, { count, differs }]) => ({
        fixture,
        seen: count,
        differs: [...differs],
      })),
      notSeen: Object.keys(objects).filter((name) => name !== '_note' && !seen.has(name)),
      errors: [...errors].map(([error, count]) => ({
        error,
        seen: count,
        fixture: errorsInFixtures.has(error),
      })),
    }),
  };
}

/** Why a case failed, in words that cannot hold an id. */
function reasonOf(error: unknown): string {
  if (isProviderFailure(error)) return error.code;
  if (error instanceof AssertionError) {
    const plain = [error.actual, error.expected].every(
      (one) => typeof one === 'string' && /^[A-Z_]{2,40}$/.test(one),
    );
    if (plain) return `answered ${String(error.actual)}, expected ${String(error.expected)}`;
    // a message written in the suite; one that Node makes up would show the values
    return error.generatedMessage ? 'another answer than expected' : error.message;
  }
  return `unexpected ${error instanceof Error ? safeWord(error.name.toLowerCase()) : 'error'}`;
}

export interface RunOptions {
  readonly fetch: StripeFetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly write: (text: string) => void;
  /** The commit the run is made on, for the record. */
  readonly commit: () => string;
}

/** The checked-out commit, marked when tracked files differ from it. `unknown` outside a clone. */
function checkedOut(): string {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  try {
    const head = git('rev-parse', 'HEAD');
    if (!/^[0-9a-f]{40}$/.test(head)) return 'unknown';
    return git('status', '--porcelain', '--untracked-files=no') === ''
      ? head
      : `${head} with local changes`;
  } catch {
    return 'unknown';
  }
}

const REAL: RunOptions = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  write: (text) => void process.stdout.write(text),
  commit: checkedOut,
};

export async function main(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  { fetch: send, sleep, write, commit }: RunOptions = REAL,
): Promise<number> {
  const key = env[SECRET_VAR] ?? '';
  const account = env[ACCOUNT_VAR] ?? '';
  if (key === '' || account === '') {
    // never a pass: this run is only ever asked for on purpose
    write(`FAILED: nothing was run (set ${SECRET_VAR} and ${ACCOUNT_VAR})\n`);
    return 1;
  }
  if (!/^(sk|rk)_test_[A-Za-z0-9]+$/.test(key) || !/^acct_[A-Za-z0-9]+$/.test(account)) {
    write(
      `FAILED: ${SECRET_VAR} must be a test-mode key and ${ACCOUNT_VAR} a connected account; live keys are refused (OD-W6-09)\n`,
    );
    return 1;
  }
  const only = argv
    .find((one) => one.startsWith('--only='))
    ?.slice('--only='.length)
    .split(',');
  const ranOn = commit(); // before the run: a checkout during it changes nothing
  const fixtures = fixtureCheck();
  const host = createTestModeHost({
    secretKey: key,
    account,
    fetch: send,
    sleep,
    onAnswer: fixtures.see,
  });
  const cases: CaseRecord[] = [];
  const notReached: { case: string; reason: string; anotherRunMayReachIt: boolean }[] = [];
  let failed = 0;
  for (const { name, run } of paymentPortSuite(host)) {
    const [method, outcome] = name.split(': ') as [string, string | undefined];
    if (only !== undefined && !only.includes(method)) continue;
    const started = Date.now();
    let said = 'passed';
    try {
      try {
        await run();
      } finally {
        await host.settle();
      }
    } catch (error) {
      if (error instanceof NotReached) {
        said = 'not reached';
        notReached.push({
          case: name,
          reason: error.message,
          anotherRunMayReachIt: !error.lasting,
        });
      } else {
        said = `failed: ${reasonOf(error)}`;
        failed += 1;
      }
    }
    cases.push({
      case: name,
      madeBy:
        said === 'not reached' || outcome === undefined
          ? '-'
          : host.madeBy(method as PortMethod, outcome as PortOutcome),
      outcome: said,
      stripe: host.answers(),
      ms: Date.now() - started,
    });
  }
  const beyond: { case: string; outcome: string; reason?: string; stripe: readonly string[] }[] =
    [];
  for (const one of host.beyond) {
    if (only !== undefined && !only.includes(one.method)) continue;
    let said: string;
    let reason: string | undefined;
    try {
      const got = await one.run();
      if (got === one.notReached?.answer) {
        // told, and no failure of the run
        said = 'not reached';
        ({ reason } = one.notReached);
      } else {
        said = got === one.expected ? 'as expected' : `failed: ${got}, expected ${one.expected}`;
      }
    } catch (error) {
      // also one that could not be prepared: only a case that says so may be left out
      said = `failed: ${error instanceof NotReached ? error.message : reasonOf(error)}`;
    }
    if (said.startsWith('failed')) failed += 1;
    beyond.push({
      case: `${one.method}: ${one.name}`,
      outcome: said,
      ...(reason !== undefined && { reason }),
      stripe: host.answers(),
    });
  }
  const passed = cases.filter(({ outcome }) => outcome === 'passed');
  const by = (who: MadeBy | '-') => passed.filter((one) => one.madeBy === who).length;
  const status =
    failed > 0 || passed.length === 0
      ? 'FAILED'
      : only !== undefined || notReached.length > 0
        ? 'INCOMPLETE'
        : 'PASSED';
  write(
    `${JSON.stringify(
      {
        run: 'stripe-test-mode-port-suite',
        commit: ranOn,
        apiVersion: STRIPE_API_VERSION,
        ...(only === undefined ? {} : { only }),
        status,
        cases: cases.length,
        passed: {
          stripe: by('STRIPE'),
          line: by('LINE'),
          altered: by('ALTERED'),
          spoiled: by('SPOILED'),
          table: by('-'),
        },
        failed,
        notReached,
        results: cases,
        // not cases of the suite, and never counted as such
        beyond,
        fixtures: fixtures.result(),
      },
      null,
      2,
    )}\n`,
  );
  return status === 'FAILED' ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  void main(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code;
  });
}
