import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import { composeFulfillmentApplication } from '../../contracts/application.js';

/**
 * Mechanical guards of FIX-FUL-002 Part A (plan section 15): rules later changes must keep, held by
 * a scan of the source rather than by convention. Lexical, like the FIX-FUL-001 boundary scan:
 * comments are stripped first.
 */
const srcRoot = fileURLToPath(new URL('../../', import.meta.url));
const files = (dir: string): { name: string; text: string }[] =>
  readdirSync(`${srcRoot}${dir}`, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
    .map((name) => ({
      name: `${dir}/${name}`,
      text: readFileSync(`${srcRoot}${dir}/${name}`, 'utf8'),
    }));
const code = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const commandFiles = [
  'request-commands.ts',
  'matching-commands.ts',
  'offer-commands.ts',
  'dispatch-commands.ts',
  'withdraw-admission.ts',
  'appointment-commands.ts',
].map((f) => ({
  name: f,
  text: code(readFileSync(`${srcRoot}application/commands/${f}`, 'utf8')),
}));

function bodyOf(text: string, fn: string): string {
  const start = text.indexOf(`export async function ${fn}(`);
  if (start < 0) throw new Error(`no function ${fn}`);
  const next = text.indexOf('\nexport ', start + 10);
  return text.slice(start, next < 0 ? undefined : next);
}
const textOf = (f: string) => commandFiles.find((c) => c.name === f)?.text ?? '';

describe('G-6: no number of a founder decision is written in the application or the policies', () => {
  // structural numbers only: 0, 1, a minute and a day in minutes, millisecond conversions, a page bound,
  // a code-length slice. 120 (expiry, window), 14 (horizon), 3 (candidates), 2 (reschedules) and 300
  // (freshness) must come from a policy version.
  const ALLOWED = new Set([
    '0',
    '1',
    '60',
    '60000',
    '1000',
    '1440',
    // FIX-FUL-006: the last wall-clock minute of a day (the booking-blocks context bound)
    '1439',
    '50',
    '64',
    '100',
    '31536000',
    '1000000',
    '20',
    // the technician list: how long one page may check its technicians (milliseconds, below the request limit)
    '2000',
  ]);
  test('every numeric literal is a structural one', () => {
    for (const { name, text } of [...files('application'), ...files('policies')]) {
      if (name.endsWith('/errors.ts')) continue; // HTTP statuses of the error definitions
      const literals = [...code(text).matchAll(/(?<![\w.'"-])(\d[\d_]*)(?![\w'"])/g)].map((m) =>
        (m[1] ?? '').replaceAll('_', ''),
      );
      for (const literal of literals)
        expect(ALLOWED.has(literal), `${name}: ${literal}`).toBe(true);
    }
  });
});

describe('G-1: every state-changing command hands its transitions to the sink', () => {
  test.each([
    ['request-commands.ts', 'createServiceRequest'],
    ['request-commands.ts', 'startMatching'],
    ['request-commands.ts', 'escalateManualDispatch'],
    ['request-commands.ts', 'cancelServiceRequest'],
    ['matching-commands.ts', 'generateMatchCandidates'],
    ['matching-commands.ts', 'offerJob'],
    ['offer-commands.ts', 'acceptJobOffer'],
    ['offer-commands.ts', 'declineJobOffer'],
    ['offer-commands.ts', 'expireJobOffer'],
    ['offer-commands.ts', 'withdrawJobOffer'],
    ['dispatch-commands.ts', 'assignTechnician'],
    ['withdraw-admission.ts', 'withdrawAdmission'],
    ['appointment-commands.ts', 'scheduleAppointment'],
    ['appointment-commands.ts', 'rescheduleAppointment'],
    ['appointment-commands.ts', 'cancelAppointment'],
  ])('%s %s', (file, fn) => {
    expect(bodyOf(textOf(file), fn)).toMatch(/handOver\(/);
  });

  test('every exported command of the commands files is in this list', () => {
    const exported = commandFiles.flatMap(({ text }) =>
      [...text.matchAll(/export async function (\w+)\(/g)]
        .map((m) => m[1])
        // read-side helpers shared by the commands, not commands (FIX-FUL-007: `availabilityOf`, read by
        // the visit allowance exactly as the reschedule reads it)
        .filter(
          (name) => !/View$|^assessNow$|^assessForTechnician$|^availabilityOf$/.test(name ?? ''),
        ),
    );
    expect(exported.sort()).toEqual(
      [
        'acceptJobOffer',
        'assignTechnician',
        'cancelAppointment',
        'cancelServiceRequest',
        'createServiceRequest',
        'declineJobOffer',
        'escalateManualDispatch',
        'expireJobOffer',
        'generateMatchCandidates',
        'offerJob',
        'rescheduleAppointment',
        'scheduleAppointment',
        'startMatching',
        'updateOperationalLocation',
        'withdrawAdmission',
        'withdrawJobOffer',
      ].sort(),
    );
  });
});

describe('G-2: the composition writes events through the outbox sink (FIX-FUL-004 D-17)', () => {
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 't', environment: 'development' },
    sink: createMemorySink(),
    level: 'debug',
  });

  test('a composition with an outbox uses the outbox sink, never the pending one', () => {
    const outbox = { append: () => Promise.reject(new Error('not used')) };
    expect(composeFulfillmentApplication({ logger, outbox }).transitionSink.kind).toBe('OUTBOX');
  });

  test('a composition with neither an outbox nor a test sink is refused: no silent event gap', () => {
    expect(() => composeFulfillmentApplication({ logger })).toThrow(TypeError);
  });

  test('no deployable composes the pending sink', () => {
    const roots = ['api', 'worker'].map((app) =>
      fileURLToPath(new URL(`../../../../../apps/${app}/src/`, import.meta.url)),
    );
    const users = roots
      .flatMap((root) =>
        readdirSync(root, { recursive: true, encoding: 'utf8' }).map((name) => `${root}${name}`),
      )
      .filter((path) => path.endsWith('.ts') && !/\.test\.ts$|test-support/.test(path))
      .filter((path) => readFileSync(path, 'utf8').includes('createPendingTransitionSink'));
    expect(users).toEqual([]);
  });
});

describe('G-1b: every handOver names the actor of the command (FIX-FUL-004 D-2)', () => {
  test('each call passes a fifth argument', () => {
    for (const { name, text } of commandFiles) {
      for (const call of text.matchAll(/handOver\(([^;]*?)\);/gs)) {
        const args = call[1] ?? '';
        // runtime, tx, operation, records, actor: four top-level commas at least
        let depth = 0;
        let commas = 0;
        for (const ch of args) {
          if ('([{'.includes(ch)) depth += 1;
          else if (')]}'.includes(ch)) depth -= 1;
          else if (ch === ',' && depth === 0) commas += 1;
        }
        expect(commas, `${name}: handOver(${args.slice(0, 40)}...)`).toBeGreaterThanOrEqual(4);
      }
    }
  });
});

describe('G-3, G-4: request first, claim before any write (plan sections 5.1, 5.2)', () => {
  test('OfferJob reads the request before the offers and the admissions', () => {
    const body = bodyOf(textOf('matching-commands.ts'), 'offerJob');
    // the statement that LOADS the request for the command (not a helper that happens to name it)
    const request = body.indexOf('const request = await loadRequest(runtime, tx, requestId)');
    expect(request).toBeGreaterThan(0);
    const before = body.slice(0, request);
    expect(before).not.toMatch(/listOffersForRequest|listCandidates/);
    expect(request).toBeLessThan(body.indexOf('listOffersForRequest'));
    expect(request).toBeLessThan(body.indexOf('listCandidates'));
  });

  test('OfferJob saves its request claim before it creates or saves an offer row', () => {
    const body = bodyOf(textOf('matching-commands.ts'), 'offerJob');
    const create = body.indexOf('createJobOffer(tx');
    expect(body.slice(0, create)).toMatch(/saveServiceRequest\(tx, made\.requestClaim\)/);
    const send = body.indexOf('saveJobOffer(tx');
    expect(body.slice(0, send)).toMatch(/saveServiceRequest\(tx, sent\.requestClaim\)/);
  });

  test('CancelServiceRequest saves the request first, then offers, assignment, appointments', () => {
    const body = bodyOf(textOf('request-commands.ts'), 'cancelServiceRequest');
    const order = [
      'saveServiceRequest(tx, move.change)',
      'saveJobOffer',
      'endAssignment(tx',
      'saveAppointment',
    ].map((needle) => body.indexOf(needle));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test('G-5: withdrawCandidate is called only by withdrawAdmission, which saves the request claim first', () => {
    for (const { name, text } of files('application')) {
      if (name.endsWith('/withdraw-admission.ts')) continue;
      expect(code(text), name).not.toMatch(/withdrawCandidate/);
    }
    const body = bodyOf(textOf('withdraw-admission.ts'), 'withdrawAdmission');
    expect(body.indexOf('saveServiceRequest(tx, claimOf(request))')).toBeGreaterThan(0);
    expect(body.indexOf('saveServiceRequest(tx, claimOf(request))')).toBeLessThan(
      body.indexOf('withdrawCandidate('),
    );
  });

  test('G-3/G-4 (Part B): AcceptJobOffer reads the request before the siblings and saves the claim before any offer, assignment or admission write', () => {
    const body = bodyOf(textOf('offer-commands.ts'), 'acceptJobOffer');
    expect(body.indexOf('requestOf(runtime, tx, first.serviceRequestId)')).toBeGreaterThan(0);
    expect(body.indexOf('requestOf(runtime, tx, first.serviceRequestId)')).toBeLessThan(
      body.indexOf('listOffersForRequest'),
    );
    const claim = body.indexOf('saveServiceRequest(tx, accepted.requestClaim)');
    expect(claim).toBeGreaterThan(0);
    for (const later of [
      'saveJobOffer(tx',
      'createAssignment(tx',
      'saveServiceRequest(tx, assigned.request)',
    ]) {
      expect(body.indexOf(later), later).toBeGreaterThan(claim);
    }
    // acceptance and assignment are one function, hence one unit of work
    expect(body).toMatch(/assignTechnician\(/);
  });

  test('G-3 (Part B): schedule and reschedule take the request claim, then the calendar lock, then write appointments', () => {
    for (const fn of ['scheduleAppointment', 'rescheduleAppointment']) {
      const body = bodyOf(textOf('appointment-commands.ts'), fn);
      const claim = body.indexOf('saveServiceRequest(tx, claimOf(request))');
      const lock = body.indexOf('lockTechnicianCalendar(');
      const write = body.indexOf('openAndSchedule(');
      expect(claim, fn).toBeGreaterThan(0);
      expect(lock, fn).toBeGreaterThan(claim);
      expect(write, fn).toBeGreaterThan(lock);
    }
    // reschedule's FIRST appointment write (the retirement) is also after the calendar lock
    const resched = bodyOf(textOf('appointment-commands.ts'), 'rescheduleAppointment');
    expect(resched.indexOf('saveAppointment(tx, retired.superseded.change)')).toBeGreaterThan(
      resched.indexOf('lockTechnicianCalendar('),
    );
  });

  test('G-1 (Part B): every progress move and the helpers hand their transitions over', () => {
    const text = textOf('appointment-commands.ts');
    expect(text.match(/handOver\(/g)?.length).toBeGreaterThanOrEqual(4);
    expect(text).toMatch(/UpdateOperationalLocation/);
  });

  test('G-9: UpdateOperationalLocation authorises, then refuses by the decision constant, never reading an input coordinate', () => {
    const text = textOf('appointment-commands.ts');
    const body = bodyOf(text, 'updateOperationalLocation');
    expect(body).toMatch(/LOCATION_CAPTURE_DECIDED/);
    expect(body).not.toMatch(/input\.(latitude|longitude|body|coordinates)/);
    expect(body).not.toMatch(/upsertLocation/);
  });
});

describe('the actor never comes from a body; no policy default allows', () => {
  test('no command reads a requester, technician or user id from its input', () => {
    for (const { name, text } of commandFiles) {
      expect(text, name).not.toMatch(/input\.(requesterUserId|userId|technicianId|actorUserId)/);
    }
  });
  test('the policy helper answers unavailable, never allow, without a port', () => {
    const runtime = readFileSync(`${srcRoot}application/commands/runtime.ts`, 'utf8');
    expect(code(runtime)).toMatch(
      /runtime\.policy === undefined\) return \{ kind: 'UNAVAILABLE' \}/,
    );
  });
});
