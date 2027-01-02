import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import { APPOINTMENT_ACTION_OPERATIONS } from './appointment-actions';
import { APPOINTMENT_OPERATIONS } from './appointments';
import { AVAILABILITY_OPERATIONS } from './availability';
import { BRIEF_OPERATIONS } from './brief';
import { COMPLETION_OPERATIONS } from './completion';
import { CONTEXT_OPERATIONS } from './context';
import { CREDENTIAL_OPERATIONS } from './credentials';
import { EARNINGS_OPERATIONS } from './earnings';
import { EVIDENCE_OPERATIONS } from './evidence';
import { FINDINGS_OPERATIONS } from './findings';
import { JOB_OPERATIONS } from './jobs';
import { LABEL_PHOTO_OPERATIONS } from './label-photo/read';
import { OFFER_ACTION_OPERATIONS } from './offer-actions';
import { PARTS_OPERATIONS } from './parts';
import { TASKS_OPERATIONS } from './tasks';
import { OFFER_OPERATIONS } from './offers';
import { PROFILE_ACTION_OPERATIONS } from './profile-onboarding';
import { SCOPE_OPERATIONS } from './scope';
import { SCOPE_CHANGE_OPERATIONS } from './scope-change';
import { SYNC_OPERATIONS } from './sync-center';
import { VISIT_TIME_OPERATIONS } from './visit-time';

/**
 * FIX-TECH-001 source scans: the app calls only the three self-scoped operations, decides from no
 * role key, holds no policy and stores nothing of the person beyond the session adapter.
 */
const SRC = resolve(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test(?:-support)?\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}
const files = sources(SRC);
/** FIX-TECH-021 D-8: the files that may name the technician's price (OD-W6-04 option A). */
const PRICE_FILES: readonly string[] = [
  'lib/price-entry.ts',
  'lib/confirm-state.ts',
  'components/price-fields.tsx',
  'lib/scope.ts',
  'lib/scope-intents.ts',
  'components/scope.tsx',
  'lib/scope-change.ts',
  'lib/scope-change-intents.ts',
  'components/scope-change.tsx',
];
/** FIX-TECH-013: the earnings screen's files, which may name the earnings read (never an amount). */
const EARNINGS_FILES: readonly string[] = ['lib/earnings.ts', 'components/earnings.tsx'];
/**
 * Every place the app makes a date or reads a text as one, by file: from now, from milliseconds, or from
 * an instant the server or this device wrote. None is a typed text: that is read by `instantOfLocal`.
 */
const DATES_OF: Readonly<Record<string, readonly string[]>> = {
  'components/appointment-detail.tsx': ['new Date(at).toISOString()'],
  'components/findings.tsx': ['new Date().toISOString()'],
  'components/parts.tsx': ['new Date().toISOString()'],
  'components/sync-center.tsx': ['new Date(ms).toISOString()'],
  'components/tasks.tsx': ['new Date().toISOString()'],
  'components/time-choices.tsx': [
    'new Date(list[0] ?? 0).toISOString()',
    'new Date(at).toISOString()',
  ],
  // two instants, the second one made by the shared rule
  'components/typed-time-note.tsx': ['Date.parse(iso)', "Date.parse(instantOfLocal(text) ?? '')"],
  'components/visit-time.tsx': [
    'new Date(at).toISOString()',
    'new Date(starts[0] ?? 0).toISOString()',
  ],
  // both made by the shared rule just before
  'lib/appointment-actions.ts': ['Date.parse(end)', 'Date.parse(start)'],
  'lib/availability.ts': ['Date.parse(end)', 'Date.parse(start)'],
  'lib/brief.ts': ['Date.parse(expires)'],
  'lib/calendar-file.ts': [
    'new Date(ms)',
    'Date.parse(entry.startsAt)',
    'Date.parse(entry.endsAt)',
  ],
  'lib/evidence.ts': ['new Date(expires)', 'Date.parse(value)'],
  'lib/findings.ts': ['Date.parse(value)'],
  'lib/offers.ts': ['Date.parse(offer.expiresAt)', 'Date.parse(expiresAt)'],
  'lib/offline-queue.ts': [
    'new Date(now()).toISOString()',
    'Date.parse(value)',
    'Date.parse(op.created_at)',
  ],
  'lib/offline-replay.ts': ['Date.parse(operation.created_at)'],
  'lib/parts.ts': ['Date.parse(value)'],
  'lib/scope.ts': ['Date.parse(value)'],
  'lib/scope-change.ts': ['Date.parse(value)'],
  'lib/tasks.ts': ['Date.parse(value)'],
  'lib/time.ts': ['new Date(ms).toISOString()', 'Date.parse(iso)'],
  'lib/visit-time.ts': [
    'new Date(start).toISOString()',
    'new Date(end).toISOString()',
    'new Date(startMs).toISOString()',
    'new Date(startMs + arrivalMinutes * 60_000).toISOString()',
    'Date.parse(iso)',
    'Date.parse(appointment.startsAt)',
    'Date.parse(String(payload.ends_at))',
    'Date.parse(String(payload.starts_at))',
  ],
  'lib/visits.ts': [
    'Date.parse(startsAt)',
    'Date.parse(endsAt)',
    'Date.parse(a.startsAt)',
    'Date.parse(b.startsAt)',
  ],
  // the days of the calendar grid, each held as its midnight in UTC
  'lib/week.ts': [
    'Date.parse(midnight(key))',
    'new Date(ms).toISOString()',
    'new Date(at(key))',
    'new Date(Date.UTC(year, month + months, 0))',
  ],
};

const code = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

/**
 * G-OWNER-BIND-2: a job-intent screen's one send refusal (`jobSendRefusal({ ... })` inside `run`)
 * shows loading or the ordinary error outside the read gate, by design. The read pins count the
 * screen's other state writes, so the refusal block (exactly one per screen) is taken out first.
 */
function withoutRefusal(text: string): string {
  const block = /( *)const refusal = jobSendRefusal\(\{[\s\S]*?\n\1\}\);/g;
  const found = text.match(block) ?? [];
  if (found.length !== 1)
    throw new Error(`expected one jobSendRefusal block, found ${String(found.length)}`);
  return text.replace(block, '');
}

/**
 * A send that hears an account refusal takes the job off the page itself, outside `apply`: exactly one
 * block per screen, and only after the reads still out were ended and the view held was dropped, with
 * nothing on the page but the error. Checked here, then taken out so the read pins count the rest.
 */
function withoutAccountRefusal(text: string): string {
  const block =
    /const refused = useCallback\(\s*\(refusal: AccountRefusal\) => \{\s*if \(!mounted\.current\) return;\s*gate\.begin\(\);\s*(viewRef\.current = undefined;)?(?:[^{}]|\{[^{}]*\})*?(?:setScreen|applyRead)\(\{ phase: 'error', \.\.\.refusal \}\);\s*setRefreshing\(false\);\s*\},/g;
  const found = text.match(block) ?? [];
  if (found.length !== 1)
    throw new Error(`expected one account refusal block, found ${String(found.length)}`);
  // the error is the only screen it writes
  if (found.join('').match(/\b(?:setScreen|applyRead)\(/g)?.length !== 1)
    throw new Error('the account refusal block writes more than the error');
  // the findings screen keeps no view through a failed read, so it has none to drop
  if (
    /rereadFailed|pollFailed/.test(text) &&
    !found.join('').includes('viewRef.current = undefined;')
  )
    throw new Error('the view held for a failed read is not dropped');
  return text.replace(block, '');
}

/** The text of every `name(...)` call in `text`, parentheses balanced. */
function callSpans(text: string, name: string): string[] {
  const spans: string[] = [];
  const opener = new RegExp(`\\b${name}\\(`, 'g');
  for (const match of text.matchAll(opener)) {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < text.length; end += 1) {
      if (text[end] === '(') depth += 1;
      else if (text[end] === ')' && (depth -= 1) === 0) break;
    }
    spans.push(text.slice(match.index, end + 1));
  }
  return spans;
}

describe('FIX-TECH-001 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(15);
  });

  it('calls no operation outside the self-scoped reads, the invitation acceptance and its registration, and the declared writes', () => {
    const named = new Set<string>();
    for (const file of files) {
      // FIX-TECH-021: an operation id may end in its version digit (confirmScopeV2)
      for (const match of code(file).matchAll(/\.call\(\s*'([A-Za-z0-9]+)'/g))
        named.add(match[1] ?? '');
    }
    // the only writes: accepting the person's own invitation and, only when the server says the
    // person has no account yet, registering that same person (the invitation acceptance screen)
    expect([...named].sort()).toEqual(
      [
        ...new Set([
          ...CONTEXT_OPERATIONS,
          ...OFFER_OPERATIONS,
          ...OFFER_ACTION_OPERATIONS,
          ...APPOINTMENT_OPERATIONS,
          ...APPOINTMENT_ACTION_OPERATIONS,
          ...AVAILABILITY_OPERATIONS,
          ...BRIEF_OPERATIONS,
          ...PROFILE_ACTION_OPERATIONS,
          // FIX-TECH-020: the technician's own job list and the visit time
          ...JOB_OPERATIONS,
          ...VISIT_TIME_OPERATIONS,
          // FIX-TECH-007: the technician's own work orders, their findings and recording one
          ...FINDINGS_OPERATIONS,
          // FIX-TECH-008: the job's scope, confirming it and starting work
          ...SCOPE_OPERATIONS,
          // FIX-TECH-009: requesting a scope change and recording the path after a rejection
          ...SCOPE_CHANGE_OPERATIONS,
          // FIX-TECH-011: the job's installed parts and recording one
          ...PARTS_OPERATIONS,
          // FIX-TECH-023: reading a label from a photo, for the part form
          ...LABEL_PHOTO_OPERATIONS,
          // FIX-TECH-022: the job's work tasks and recording one
          ...TASKS_OPERATIONS,
          // FIX-TECH-010: the job's evidence, requesting an upload slot and attaching the photo
          ...EVIDENCE_OPERATIONS,
          // FIX-TECH-012: the completion statement (the evidence read) and completing the work
          ...COMPLETION_OPERATIONS,
          // FIX-TECH-014: the technician's own credential status (one self read)
          ...CREDENTIAL_OPERATIONS,
          // FIX-TECH-013: the technician's own earnings (one self read per company)
          ...EARNINGS_OPERATIONS,
          // FIX-TECH-017: the Sync Center reads the owner and the job's findings (both already read)
          ...SYNC_OPERATIONS,
          'acceptOrganizationInvitation',
          'registerUser',
        ]),
      ].sort(),
    );
  });

  it('never reads role keys and names no administrator or staff route', () => {
    for (const file of files) {
      const text = code(file);
      expect(text, file).not.toMatch(/role_keys|roleKeys|household_role/);
      expect(text, file).not.toMatch(/\/api\/v1\/(manage|contractors\/\{)/);
    }
  });

  it('FIX-TECH-002: the inbox never accepts or declines and reads no address-like field', () => {
    // only the offer-actions module names the two writes (FIX-TECH-003); FIX-TECH-019 review M-1:
    // the telemetry table of the contract's error codes names them as keys of data, never as a call
    const exempt = [join('lib', 'offer-actions.ts'), join('lib', 'telemetry', 'server-codes.ts')];
    for (const file of files.filter((f) => !exempt.some((e) => f.endsWith(e)))) {
      const text = code(file);
      expect(text, file).not.toMatch(/acceptJobOffer|declineJobOffer/);
    }
    for (const file of [join(SRC, 'lib/offers.ts'), join(SRC, 'components/job-offers.tsx')]) {
      const text = code(file);
      expect(text, file).not.toMatch(
        /street|address_line|latitude|longitude|\bprice|earning|distance|console\./i,
      );
      expect(text, file).not.toMatch(/service_request_id|service_region_id|property_id/);
    }
  });

  it('writes the profile to no storage; only the three intent stores touch localStorage', () => {
    // FIX-TECH-007 D-6 adds the third, deliberately: the unresolved send of a finding (cleared at
    // sign-out). FIX-TECH-008 D-6 moves its storage access, unchanged, into the shared job intent
    // store (`job-intents.ts`), which the finding and scope stores both use; still three files
    const stores = [
      join('lib', 'pending-intents.ts'),
      join('lib', 'action-intents.ts'),
      join('lib', 'job-intents.ts'),
    ];
    for (const file of files.filter((f) => !stores.some((s) => f.endsWith(s)))) {
      expect(code(file), file).not.toMatch(/localStorage|indexedDB|document\.cookie/);
    }
  });

  it('FIX-TECH-003: the detail has no free-text field, no address-like field, no cancel or reschedule, and logs nothing', () => {
    const detail = code(join(SRC, 'components/job-offer-detail.tsx'));
    const actions = code(join(SRC, 'lib/offer-actions.ts'));
    const intents = code(join(SRC, 'lib/pending-intents.ts'));
    for (const text of [detail, actions, intents]) {
      expect(text).not.toMatch(
        /street|address_line|latitude|longitude|\bprice|earning|distance|console\./i,
      );
      expect(text).not.toMatch(/cancel[A-Z]|reschedule[A-Z]|counter/i);
    }
    expect(detail).not.toMatch(/<textarea|<input|contentEditable/i);
    // the request id is passed to one call and never put on the screen
    expect(detail).not.toMatch(/\{[^}]*requestId[^}]*\}\s*</);
    // the stored intent holds exactly these fields: no answer, no name, no address
    expect(intents).not.toMatch(/assignment|postal|trade|phone|email|token/i);
  });

  it('keeps the invitation secret out of storage, reports and the router', () => {
    const screen = code(join(SRC, 'components/invitation-acceptance.tsx'));
    const lib = code(join(SRC, 'lib/invitation.ts'));
    for (const text of [screen, lib]) {
      expect(text).not.toMatch(/sessionStorage|localStorage|indexedDB|document\.cookie/);
      expect(text).not.toMatch(/router\.(push|replace)|searchParams|useSearchParams/);
    }
    for (const text of [screen, lib]) {
      expect(text).not.toMatch(/console\./);
      expect(text).not.toMatch(/destinations\./);
      expect(text).not.toMatch(/pushState/);
    }
    // no report call carries the secret: scan each whole call span (balanced parentheses), so a
    // nested call such as report({ x: f(), token }) cannot slip past
    for (const span of callSpans(screen, 'report')) {
      expect(span).not.toMatch(/\b(token|secret)\b/);
    }
  });

  it('FIX-TECH-004: the schedule files hold no policy, log nothing, and read address or contact only in the allowlist module', () => {
    // The TECH-004 set is DERIVED from the folders: every source file that is not named as belonging
    // to an earlier requirement or shared infrastructure. A new file is therefore scanned by default,
    // and an entry that no longer exists fails (two-way), so nothing can dodge the pins by name.
    const EARLIER_ERA = [
      'lib/app-context.tsx',
      'lib/context.ts',
      'lib/invitation.ts',
      'lib/notices.ts',
      'lib/offer-actions.ts',
      'lib/offers.ts',
      'lib/pending-intents.ts',
      'lib/poller.ts',
      'lib/public-config.ts',
      'lib/reporting.ts',
      'lib/routes.ts',
      'lib/security-headers.ts',
      'lib/server-settings.ts',
      'lib/settings.ts',
      'lib/sign-in-provider.ts',
      'lib/sign-in-reasons.ts',
      'lib/status-copy.ts',
      'lib/use-load.ts',
      'components/app-shell.tsx',
      'components/invitation-acceptance.tsx',
      'components/job-offer-detail.tsx',
      'components/job-offers.tsx',
      'components/protected.tsx',
      'components/session-notice.tsx',
      'components/sign-in-methods.tsx',
      'components/state-view.tsx',
      'components/technician-context.tsx',
    ];
    const inFolders = ['lib', 'components'].flatMap((dir) =>
      readdirSync(join(SRC, dir))
        .filter((f) => /\.tsx?$/.test(f) && !/\.test(?:-support)?\.tsx?$/.test(f))
        .map((f) => `${dir}/${f}`),
    );
    for (const earlier of EARLIER_ERA) expect(inFolders, earlier).toContain(earlier);
    const names = inFolders.filter((f) => !EARLIER_ERA.includes(f));
    for (const required of [
      'lib/appointments.ts',
      'lib/appointment-actions.ts',
      'lib/action-intents.ts',
      'lib/availability.ts',
      'lib/time.ts',
      'lib/maps-link.ts',
      'lib/connectivity.ts',
      'components/appointments.tsx',
      'components/appointment-detail.tsx',
      'components/availability.tsx',
      // FIX-TECH-008 joins the same scans
      'lib/scope.ts',
      'lib/scope-intents.ts',
      'lib/job-intents.ts',
      'components/scope.tsx',
      // FIX-TECH-009 joins the same scans
      'lib/scope-change.ts',
      'lib/scope-change-intents.ts',
      'components/scope-change.tsx',
      // FIX-TECH-011 joins the same scans
      'lib/parts.ts',
      'lib/part-intents.ts',
      'components/parts.tsx',
      // FIX-TECH-022 joins the same scans
      'lib/tasks.ts',
      'lib/task-intents.ts',
      'components/tasks.tsx',
      // FIX-TECH-020 joins the same scans (no rule restated, no request id on screen)
      'lib/jobs.ts',
      'lib/visit-time.ts',
      'components/my-jobs.tsx',
      'components/visit-time.tsx',
      'lib/zoned-time.ts',
    ]) {
      expect(names, required).toContain(required);
    }
    for (const name of names) {
      // FIX-TECH-008 D-10 narrows the money ban DELIBERATELY for one file: the settle table of
      // `lib/scope.ts` reads the server's precondition PRICE_REQUIRED by name, once, to say truthfully
      // that the version cannot be confirmed from this screen; it reads, shows and sends no money field
      // FIX-TECH-009 D-10 narrows it the same way, once, for the settle table of `lib/scope-change.ts`
      const raw = code(join(SRC, name));
      const priceNamed = name === 'lib/scope.ts' || name === 'lib/scope-change.ts';
      if (priceNamed) expect(raw.match(/'PRICE_REQUIRED'/g), name).toHaveLength(1);
      const text = priceNamed ? raw.replace("'PRICE_REQUIRED'", "''") : raw;
      expect(text, name).not.toMatch(/console\./);
      // no rule of the server is restated: lead time, allowance, overlap, window length.
      // FIX-TECH-020 (lead ruling, review 4) narrows this DELIBERATELY for one file: the settle
      // table of `lib/visit-time.ts` reads the server's window reasons TOO_SOON and TOO_FAR by name
      // to give each its own truthful words; it computes nothing with them (no lead time, no
      // horizon), and every other file keeps the ban
      expect(text, name).not.toMatch(
        name === 'lib/visit-time.ts'
          ? /RESCHEDULE_LIMIT_REACHED|lead[ _-]?time|\b14 \* 24/i
          : /RESCHEDULE_LIMIT_REACHED|TOO_SOON|TOO_FAR|lead[ _-]?time|\b14 \* 24/i,
      );
      // FIX-TECH-021 D-8 narrows the price word DELIBERATELY for the price module and the scope
      // files that enter, send, store and show the technician's price (OD-W6-04 option A)
      // FIX-TECH-013 narrows the earning word DELIBERATELY for the earnings screen's own files,
      // which name the read they are; no amount is named there (held by the earnings scans below)
      const earningsNamed = EARNINGS_FILES.includes(name);
      expect(text, name).not.toMatch(
        PRICE_FILES.includes(name)
          ? /latitude|longitude|earning|distance|role_keys/i
          : earningsNamed
            ? /latitude|longitude|\bprice|distance|role_keys/i
            : /latitude|longitude|\bprice|earning|distance|role_keys/i,
      );
      // the request id is passed to one call and never put on the screen
      expect(text, name).not.toMatch(/\{[^}]*requestId[^}]*\}\s*</);
    }
    // address and contact are read from the response in exactly one place; no component names the field of a response
    for (const name of names.filter((n) => n !== 'lib/appointments.ts')) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /customer_disclosure|allowed_actions|service_address/,
      );
    }
    // an action is never derived from the state word
    for (const name of ['components/appointment-detail.tsx', 'lib/appointment-actions.ts']) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /state\s*===\s*'(SCHEDULED|CONFIRMED|UNSCHEDULED)'/,
      );
    }
    // the only free-entry controls are the typed times and the reason radios
    const detail = code(join(SRC, 'components/appointment-detail.tsx'));
    expect(detail).not.toMatch(/<textarea|contentEditable/i);
    // a disclosed address or contact is text only: the detail builds no tel:, mailto: or sms: link,
    // and its only hrefs are routes of this app
    expect(detail).not.toMatch(/\b(tel|mailto|sms):/i);
    // FIX-TECH-005 narrows this deliberately: the ONE non-route href is `mapsHref`, and it is
    // assigned only from the audited helper `mapsLinkFor`, fed only the disclosed address
    let mapsHrefs = 0;
    for (const attribute of detail.matchAll(/href=\{([^}]*)\}|href="([^"]*)"/g)) {
      const value = attribute[1] ?? '';
      if (value === 'mapsHref') mapsHrefs += 1;
      else expect(value, attribute[0]).toMatch(/^(ROUTES\.|briefHref$)/);
    }
    expect(mapsHrefs).toBe(1);
    expect(detail.match(/\bmapsHref\s*=(?!=)/g)).toHaveLength(1);
    expect(detail).toMatch(/const mapsHref = mapsLinkFor\(d\?\.address\);/);
    expect(detail).not.toMatch(/href=\{[^}]*(disclosure|contactPhone|contactName|address)/);
    // no other file builds a maps URL: no absolute http(s) literal anywhere in the app source
    // (pages and proxy included) outside the audited helper
    const everySource = files.map((f) => relative(SRC, f).split(sep).join('/'));
    expect(everySource).toContain('proxy.ts');
    expect(everySource.some((f) => f.startsWith('app/'))).toBe(true);
    for (const name of everySource.filter((n) => n !== 'lib/maps-link.ts')) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(/https?:\/\//i);
      expect(text, name).not.toMatch(/google\.[a-z]+\/maps|maps\.apple|geo:/i);
    }
    const helper = code(join(SRC, 'lib/maps-link.ts'));
    const interpolations = [...helper.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]);
    expect(interpolations).toEqual(['MAPS_SEARCH', 'strictEncode(text)']);
    // location is never read or requested (OD-W4-05): no geolocation, no permission prompt. The bare
    // word is banned too, which catches bracket access and destructuring; the one allowed file is the
    // header that DENIES it (Permissions-Policy geolocation=())
    for (const name of everySource) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /navigator\.geolocation|getCurrentPosition|watchPosition|permissions\.query|UpdateOperationalLocation|updateOperationalLocation/,
      );
      if (name !== 'lib/security-headers.ts') expect(text, name).not.toMatch(/\bgeolocation\b/i);
    }
  });

  it('FIX-TECH-020: a zone is the one the server states or, named, that of the device; one module formats, never a literal zone', () => {
    // dated note 2026-12-30: the device's zone is read by the shared `ownZone` and in the one module only
    const importsOwnZone = files
      .map((f) => relative(SRC, f).split(sep).join('/'))
      .filter((name) => /\bownZone\b/.test(code(join(SRC, name))));
    expect(importsOwnZone).toEqual(['lib/zoned-time.ts']);
    // the zone of the calendar grid is no zone of a time: only the grid's own module takes it
    const gridZone = files
      .map((f) => relative(SRC, f).split(sep).join('/'))
      .filter((name) => /\bCALENDAR_ZONE\b/.test(code(join(SRC, name))));
    expect(gridZone.sort()).toEqual(['lib/week.ts', 'lib/zoned-time.ts']);
    // every zone-aware format lives in that module, and a typed time is read by the shared rule alone
    for (const name of files.map((f) => relative(SRC, f).split(sep).join('/'))) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(/resolvedOptions\(\)\.timeZone|getTimezoneOffset|toLocale/);
      expect(text, name).not.toMatch(/['"](America|Europe|Asia|Pacific|US)\/[A-Za-z_]+['"]/);
      if (name !== 'lib/zoned-time.ts') {
        expect(text, name).not.toMatch(
          /Intl\.DateTimeFormat|\.get(Hours|Minutes|Date|Day|Month|FullYear)\(|to(Time|Date)String/,
        );
        // the shared texts would leave out whose zone it is; a day is read in a named zone
        expect(text, name).not.toMatch(/\b(whenText|clockText|utcText)\b/);
        for (const use of text.matchAll(/\bdayText\(([^)]*)\)/g)) {
          expect(use[1], use[0]).toMatch(/, 'UTC'$/);
        }
        // a date is made, or a text read as one, only where the list above says so, and every entry is used
        const own = DATES_OF[name] ?? [];
        for (const use of own) expect(text, name).toContain(use);
        expect(
          own.reduce((left, use) => left.replaceAll(use, ''), text),
          name,
        ).not.toMatch(/new Date\b|\bDate\.parse\b/);
      }
    }
    const zoned = code(join(SRC, 'lib/zoned-time.ts'));
    // `timeZone:` is only ever set to the id of a named zone
    for (const use of zoned.matchAll(/timeZone:\s*([^,}\n]+)/g)) {
      expect(use[1]?.trim(), use[0]).toMatch(/^(zone\.id|stated|zoneId|id)$/);
    }
    // the visit-time form offers no native date or time control (a zoneless local-looking value)
    expect(code(join(SRC, 'components/visit-time.tsx'))).not.toMatch(
      /type="(datetime-local|date|time)"/,
    );
  });

  it('FIX-TECH-004: times are never rendered in a guessed zone', () => {
    for (const name of [
      'components/appointments.tsx',
      'components/appointment-detail.tsx',
      'components/availability.tsx',
      'components/my-jobs.tsx',
      'components/visit-time.tsx',
    ]) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /timeZone:\s*(?!\s*'UTC')|America\/|toLocale|getTimezoneOffset/,
      );
    }
  });
});

describe('FIX-TECH-006 brief source scans', () => {
  const briefFiles = [
    'lib/brief.ts',
    'components/brief.tsx',
    'app/jobs/[requestId]/brief/page.tsx',
  ];

  it('the brief files exist and are scanned', () => {
    for (const name of briefFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('persists nothing, logs nothing and caches nothing', () => {
    for (const name of briefFiles) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\./,
      );
      expect(text, name).not.toMatch(
        /router\.|useRouter|searchParams|useSearchParams|pushState|replaceState/,
      );
    }
  });

  it('builds no href, window location or script from server data, and no markup from a string', () => {
    for (const name of briefFiles) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /dangerouslySetInnerHTML|innerHTML|window\.open|location\.(href|assign|replace)/,
      );
      expect(text, name).not.toMatch(
        /\b(tel|mailto|sms|geo):|maps-link|maps\.google|openstreetmap/i,
      );
    }
    // the screen's links are the way back, a route of this app, and (FIX-TECH-007 D-1, narrowed
    // deliberately) the findings of the same job, built only by the UUID-guarded `findingsPath`
    // from the route's own request id
    const screen = code(join(SRC, 'components/brief.tsx'));
    for (const attribute of screen.matchAll(/href=\{([^}]*)\}|href="([^"]*)"/g)) {
      expect(attribute[1] ?? '', attribute[0]).toMatch(/^(ROUTES\.|findingsHref$)/);
    }
    expect(screen.match(/\bfindingsHref\s*=(?!=)/g)).toHaveLength(1);
    expect(screen).toMatch(/const findingsHref = findingsPath\(requestId\);/);
    // the app's one allowed place for a link of its own into the brief: the appointment detail
    expect(code(join(SRC, 'components/appointment-detail.tsx'))).toContain(
      'briefPath(appointment.requestId)',
    );
  });

  it('reads the media fields and the link in the parse module alone; the link is never reported', () => {
    for (const name of briefFiles.filter((n) => n !== 'lib/brief.ts')) {
      expect(code(join(SRC, name)), name).not.toMatch(/read_url|expires_at|asset_id|content_type/);
    }
    // the only use of the validated link in a component is the src of a media element
    const screen = code(join(SRC, 'components/brief.tsx'));
    for (const use of screen.matchAll(/\.url\b/g)) {
      expect(screen.slice(Math.max(0, use.index - 12), use.index), use[0]).toMatch(/src=\{item$/);
    }
    for (const name of briefFiles) expect(code(join(SRC, name)), name).not.toMatch(/\breport\(/);
  });

  it('holds no price, currency, estimate, address or contact word and states no reason for a refusal', () => {
    for (const name of briefFiles) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /\$\{?\s*\d|currency|\bprice|\bquote|estimate|street|address|phone|email/i,
      );
    }
    // copy is claimed only from a code that proves it: the refusal and the not-ready view hold no reason words
    const screen = code(join(SRC, 'components/brief.tsx'));
    const refused = /case 'refused':[\s\S]*?case 'unreadable'/.exec(screen)?.[0] ?? '';
    expect(refused).not.toBe('');
    expect(refused).not.toMatch(/assign|cancel|ended|suspend|removed|permission|company|account/i);
  });

  it('holds no write: no form, input, textarea or button other than the two read retries', () => {
    const screen = code(join(SRC, 'components/brief.tsx'));
    expect(screen).not.toMatch(/<form|<input|<textarea|<select|contentEditable|onSubmit/);
    expect(screen.match(/<button/g)?.length).toBe(3);
  });
});

describe('FIX-TECH-007 findings source scans', () => {
  const findingFiles = [
    'lib/findings.ts',
    'lib/finding-intents.ts',
    'components/findings.tsx',
    'app/jobs/[requestId]/findings/page.tsx',
  ];

  it('the findings files exist and are scanned', () => {
    for (const name of findingFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('restates no rule of the server: no work-order state is named, no state word is read', () => {
    for (const name of findingFiles) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /\b(CREATED|ACCEPTED|TECH_REVIEW|SCOPE_CONFIRMED|SCHEDULED|EN_ROUTE|ARRIVED|IN_PROGRESS|COMPLETED|CUSTOMER_REVIEW|CLOSED|CANCELLED|SCOPE_CHANGE_PENDING)\b/,
      );
      // the work order's state word and its change instant are never read (the list item's `state` included)
      expect(text, name).not.toMatch(
        /\b(w|item|workOrder|work_order)\.state\b|'state'|state_changed_at/,
      );
    }
  });

  it('only the intent store touches device storage; the screen and the reads persist and log nothing', () => {
    for (const name of findingFiles.filter((n) => n !== 'lib/finding-intents.ts')) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\./,
      );
    }
    expect(code(join(SRC, 'lib/finding-intents.ts'))).not.toMatch(
      /sessionStorage|indexedDB|console\.|brief/i,
    );
  });

  it('the brief is never written into a finding or the store, and reports carry no text', () => {
    const screen = code(join(SRC, 'components/findings.tsx'));
    // the store is fed only the draft's text and the server's ids and version
    // (and, for the accept of the lead ruling on G-TECH-007-1, the server's version alone)
    for (const span of callSpans(screen, 'store.begin')) {
      expect([
        "store.begin(requestId, owner, view.workOrderId, 'record', body)",
        "store.begin(requestId, owner, view.workOrderId, 'accept', body)",
      ]).toContain(span);
    }
    expect(screen).toMatch(/const body: AcceptBody = \{ expected_version: view\.version \};/);
    const body = /const body: FindingBody = \{[\s\S]*?\n {6}\};/.exec(screen)?.[0] ?? '';
    expect(body).not.toBe('');
    expect(body).not.toMatch(/brief|answer|presentation|recommendation/i);
    for (const span of callSpans(screen, 'reporter.report')) {
      expect(span).not.toMatch(/text|description|draft|body/i);
    }
  });

  it('the sign-out clears the findings data of this device (OD-W5-12 option A; review M1: through the session)', () => {
    // registered once as a session cleanup, so EVERY sign-out the session runs clears it
    const context = code(join(SRC, 'lib/app-context.tsx'));
    expect(context).toMatch(
      /createSessionController\(\{ provider, destinations \}\);\s*clearFindingIntentsOnSignOut\(session\);/,
    );
    // every store read is the signed-in person's own (review M1)
    const screen = code(join(SRC, 'components/findings.tsx'));
    // review M3: a read's screen is applied only through the latest-read gate (and the reload)
    expect(withoutAccountRefusal(withoutRefusal(screen)).match(/\bsetScreen\(/g)).toHaveLength(2);
    expect(screen).toMatch(
      /const apply = \(next: Screen\): void => \{\s*if \(!latest\(\)\) return;/,
    );
    for (const span of callSpans(screen, 'store.get')) {
      expect(span).toBe('store.get(requestId, owner)');
    }
  });
});

describe('FIX-TECH-008 scope source scans', () => {
  const scopeFiles = [
    'lib/scope.ts',
    'lib/scope-intents.ts',
    'components/scope.tsx',
    'app/jobs/[requestId]/scope/page.tsx',
  ];

  it('the scope files exist and are scanned', () => {
    for (const name of [...scopeFiles, 'lib/job-intents.ts'])
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('restates no rule of the server: no work-order state is named, no state word is read', () => {
    // review m5 narrows this DELIBERATELY for one file: `lib/scope.ts` reads the server's
    // `work_order_state` once and compares it with exactly 'IN_PROGRESS' once, for a DISPLAY line
    // ("Fixora holds the work on this job as in progress"); the screen names the field once and in
    // no handler, so no control is derived from it (can_confirm_scope and can_start_work stay the gates)
    const lib = code(join(SRC, 'lib/scope.ts'));
    expect(lib.match(/'work_order_state'/g), 'lib/scope.ts').toHaveLength(1);
    expect(lib.match(/'IN_PROGRESS'/g), 'lib/scope.ts').toHaveLength(1);
    expect(lib).toMatch(/workInProgress: own\(current, 'work_order_state'\) === 'IN_PROGRESS',/);
    const screen = code(join(SRC, 'components/scope.tsx'));
    expect(screen.match(/\bworkInProgress\b/g), 'components/scope.tsx').toHaveLength(1);
    expect(screen).toMatch(/startPart = view\.workInProgress \?/);
    const handlers = /const handlers: ScopeHandlers = \{[\s\S]*?\n {2}\};/.exec(screen)?.[0] ?? '';
    expect(handlers).not.toBe('');
    expect(handlers).not.toMatch(/workInProgress/);
    for (const name of [...scopeFiles, 'lib/job-intents.ts']) {
      const raw = code(join(SRC, name));
      const text =
        name === 'lib/scope.ts'
          ? raw.replace("'work_order_state'", "''").replace("'IN_PROGRESS'", "''")
          : raw;
      expect(text, name).not.toMatch(
        /\b(CREATED|ACCEPTED|TECH_REVIEW|SCOPE_CONFIRMED|SCHEDULED|EN_ROUTE|ARRIVED|IN_PROGRESS|COMPLETED|CUSTOMER_REVIEW|CLOSED|CANCELLED|SCOPE_CHANGE_PENDING|PENDING|APPROVED|REJECTED)\b/,
      );
      // the work order's state word, a change's status and their instants are never read
      expect(text, name).not.toMatch(
        /work_order_state|'state'|'status'|\.status\b|state_changed_at/,
      );
    }
  });

  it('FIX-TECH-021 D-6, D-8: money is parsed, added and formatted only in lib/price-entry.ts; no file sends a null price or calls a retired operation', () => {
    for (const file of files) {
      const name = relative(SRC, file);
      const text = code(file);
      if (name === 'lib/price-entry.ts') {
        expect(text).toMatch(/from '@fixora\/money'/);
        expect(text).toMatch(/parseDecimal\(text\.trim\(\), currency\)/);
        continue;
      }
      expect(text, name).not.toMatch(/@fixora\/money/);
      expect(text, name).not.toMatch(/parseDecimal|toDecimalString|amount_minor|amountMinor/);
      // no binary-number arithmetic in a file that handles the price (file sizes elsewhere may round)
      if (PRICE_FILES.includes(name)) {
        expect(text, name).not.toMatch(/parseFloat|Number\(|toFixed\(|Math\.round|\+ ?=/);
      }
      expect(text, name).not.toMatch(/price: null/);
      expect(text, name).not.toMatch(/\.call\(\s*'(confirmScope|requestScopeChange)'/);
    }
    // the job intent store holds no rule of its own about the price
    expect(code(join(SRC, 'lib/job-intents.ts'))).not.toMatch(/price|amount|total|currency|money/i);
    // the confirmation body is the version, the words and the stored price, nothing else
    const lib = code(join(SRC, 'lib/scope.ts'));
    const confirm = /api\.call\('confirmScopeV2', \{[\s\S]*?\n\s*\}\);/.exec(lib)?.[0] ?? '';
    expect(confirm).not.toBe('');
    expect(confirm).toMatch(
      /body: \{\s*expected_version: body\.expected_version,\s*work_description: body\.work_description,\s*price: body\.price,\s*\}/,
    );
  });

  it('only the shared job intent store touches device storage; the scope files persist and log nothing', () => {
    for (const name of scopeFiles) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\./,
      );
    }
  });

  it('the store is fed only the draft words and the server version; nothing is sent while offline; reports carry no text', () => {
    const screen = code(join(SRC, 'components/scope.tsx'));
    for (const span of callSpans(screen, 'store.begin')) {
      expect(span).toBe('store.begin(requestId, owner, view.workOrderId, action, body)');
    }
    expect(screen.match(/\bbegin\('(confirm|start)', body\)/g)).toEqual([
      "begin('confirm', body)",
      "begin('start', body)",
    ]);
    // FIX-TECH-021 D-7: the body is exactly what the confirm state named (version, words, price)
    expect(screen).toMatch(/const body: ConfirmBody = confirmedBody\(named\);/);
    expect(screen).toMatch(/const body: StartBody = \{ expected_version: view\.version \};/);
    // D-7: the online check comes before every begin, so an offline tap stores and sends nothing
    for (const handler of ['confirm', 'start']) {
      const body =
        new RegExp(`\\n {4}${handler}: \\(\\) => \\{[\\s\\S]*?\\n {4}\\},`).exec(screen)?.[0] ?? '';
      expect(body, handler).not.toBe('');
      expect(body.indexOf('isOnline()'), handler).toBeGreaterThan(-1);
      expect(body.indexOf('isOnline()'), handler).toBeLessThan(body.indexOf('begin('));
    }
    for (const span of callSpans(screen, 'reporter.report')) {
      expect(span).not.toMatch(/text|description|draft|body/i);
    }
  });

  it('review m2: both forms check the text by the server count before any send, and no text area counts UTF-16 units', () => {
    // FIX-TECH-021 D-7: on the scope screen the check runs at the review, before the confirm state opens
    for (const [file, handler, max, send] of [
      ['components/findings.tsx', 'save', 'MAX_DESCRIPTION', 'store.begin('],
    ] as const) {
      const screen = code(join(SRC, file));
      expect(screen, file).not.toMatch(/maxLength=/);
      const body =
        new RegExp(`\\n {4}${handler}: \\(\\) => \\{[\\s\\S]*?\\n {4}\\},`).exec(screen)?.[0] ?? '';
      expect(body, file).not.toBe('');
      const check = body.indexOf(`textProblem(draft.text, ${max})`);
      expect(check, file).toBeGreaterThan(-1);
      expect(check, file).toBeLessThan(body.indexOf(send));
    }
  });

  it('re-review option: the scope screen reviews through the pure reviewDraft (the server count) before opening the confirm state', () => {
    const screen = code(join(SRC, 'components/scope.tsx'));
    expect(screen).not.toMatch(/maxLength=/);
    const review = /\n {4}review: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    const check = review.indexOf('reviewDraft(readNow(view), draft, MAX_WORK_DESCRIPTION)');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(review.indexOf('setConfirming(next)'));
  });

  it("the sign-out clears the scope data of this device; every read is the owner's and through the latest-read gate", () => {
    const context = code(join(SRC, 'lib/app-context.tsx'));
    expect(context).toMatch(
      /clearFindingIntentsOnSignOut\(session\);\s*clearScopeIntentsOnSignOut\(session\);/,
    );
    const screen = code(join(SRC, 'components/scope.tsx'));
    expect(withoutAccountRefusal(withoutRefusal(screen)).match(/\bsetScreen\(/g)).toHaveLength(2);
    expect(screen).toMatch(
      /const apply = \(next: Screen\): void => \{\s*if \(!latest\(\)\) return;/,
    );
    for (const span of callSpans(screen, 'store.get')) {
      expect(span).toBe('store.get(requestId, owner)');
    }
  });

  it('links only to routes of this app: My jobs and the findings of the same job; the findings link to the scope', () => {
    const screen = code(join(SRC, 'components/scope.tsx'));
    // FIX-TECH-009 D-1 adds the scope-change screen of the same job; FIX-TECH-011 D-1 its parts
    // screen; FIX-TECH-010 D-1 its evidence screen
    for (const attribute of screen.matchAll(/href=\{([^}]*)\}|href="([^"]*)"/g)) {
      expect(attribute[1] ?? '', attribute[0]).toMatch(
        /^(ROUTES\.jobs|ROUTES\.schedule|findings|changes|parts|tasks|evidence|complete)$/,
      );
    }
    expect(screen).toMatch(/const findings = findingsPath\(requestId\);/);
    const findings = code(join(SRC, 'components/findings.tsx'));
    expect(findings).toMatch(/const scopeHref = scopePath\(requestId\);/);
  });
});

describe('FIX-TECH-009 scope-change source scans', () => {
  const changeFiles = [
    'lib/scope-change.ts',
    'lib/scope-change-intents.ts',
    'components/scope-change.tsx',
    'app/jobs/[requestId]/scope-change/page.tsx',
  ];

  it('the scope-change files exist and are scanned', () => {
    for (const name of changeFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it("D-4: the server's change word is read in one allowlist, for display; no control is derived from it or from a state word", () => {
    // the DELIBERATE narrowing of FIX-TECH-008 D-4 for this screen: `lib/scope-change.ts` names the
    // server's three change words once each, in the STATUS_WORDS allowlist, and reads `status` once
    const lib = code(join(SRC, 'lib/scope-change.ts'));
    expect(lib.match(/'status'/g), 'status read').toHaveLength(1);
    for (const word of ['PENDING', 'APPROVED', 'REJECTED']) {
      expect(lib.match(new RegExp(`\\b${word}\\b`, 'g')), word).toHaveLength(1);
    }
    expect(lib).toMatch(
      /STATUS_WORDS: Readonly<Record<string, ChangeStatus>> = Object\.freeze\(\{\s*PENDING: 'waiting',\s*APPROVED: 'approved',\s*REJECTED: 'rejected',\s*\}\);/,
    );
    const stripped = lib
      .replace(/\bPENDING\b|\bAPPROVED\b|\bREJECTED\b/g, '')
      .replace("own(value, 'status')", '');
    for (const name of changeFiles) {
      const text = name === 'lib/scope-change.ts' ? stripped : code(join(SRC, name));
      // no work-order state word, no state field, no change status read anywhere else
      expect(text, name).not.toMatch(
        /\b(CREATED|ACCEPTED|TECH_REVIEW|SCOPE_CONFIRMED|SCHEDULED|EN_ROUTE|ARRIVED|IN_PROGRESS|COMPLETED|CUSTOMER_REVIEW|CUSTOMER_APPROVED|CUSTOMER_REJECTED|CLOSED|CANCELLED|SCOPE_CHANGE_PENDING|PENDING|APPROVED|REJECTED)\b/,
      );
      expect(text, name).not.toMatch(/work_order_state|'state'|'status'|state_changed_at/);
    }
    // the handlers send only on the server's own answers; the change word and the in-progress word
    // (display only, FIX-TECH-008 m5 reused through the allowlist) are never conditions of a send
    const screen = code(join(SRC, 'components/scope-change.tsx'));
    const handlers = /const handlers: ChangeHandlers = \{[\s\S]*?\n {2}\};/.exec(screen)?.[0] ?? '';
    expect(handlers).not.toBe('');
    expect(handlers).not.toMatch(/\.status\b|workInProgress|proposedId|recordedPath/);
    expect(handlers).toMatch(/!current\.canRequest/);
    expect(handlers).toMatch(/!current\.canRecordPath/);
    expect(screen.match(/\bworkInProgress\b/g)).toHaveLength(1);
    expect(screen).toMatch(/if \(view\.scope\.workInProgress\) \{/);
  });

  it('FIX-TECH-021 D-8: the request body is the version, the words and the stored price; the path body its choice', () => {
    const lib = code(join(SRC, 'lib/scope-change.ts'));
    const request = /api\.call\('requestScopeChangeV2', \{[\s\S]*?\n\s*\}\);/.exec(lib)?.[0] ?? '';
    expect(request).not.toBe('');
    expect(request).toMatch(
      /body: \{\s*expected_version: body\.expected_version,\s*work_description: body\.work_description,\s*price: body\.price,\s*\}/,
    );
    const path =
      /api\.call\('recordRejectionPathChoice', \{[\s\S]*?\n\s*\}\);/.exec(lib)?.[0] ?? '';
    expect(path).not.toBe('');
    expect(path).toMatch(
      /body: \{ expected_version: body\.expected_version, choice: body\.choice \}/,
    );
  });

  it('FIX-TECH-021 D-7: the confirm states send only what they named, and close when a read changes it', () => {
    for (const file of ['components/scope.tsx', 'components/scope-change.tsx']) {
      const screen = code(join(SRC, file));
      // opening the confirm state sends nothing: the review handler never begins a send
      const review = /\n {4}review: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
      expect(review, file).not.toBe('');
      expect(review, file).not.toMatch(/begin\(|run\(|api\.|isOnline/);
      const cancel = /\n {4}cancel: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
      expect(cancel, file).not.toMatch(/begin\(|run\(|api\./);
      // a read that no longer names it closes it, the render offers it only while named, and the
      // send is refused unless named (review MINOR-2: the rules live in lib/confirm-state.ts)
      expect(screen.match(/stillNamed\(/g)?.length ?? 0, file).toBeGreaterThanOrEqual(3);
      expect(screen, file).toMatch(/setConfirmClosed\(true\)/);
    }
  });

  it('only the shared job intent store touches device storage; the files log nothing', () => {
    for (const name of changeFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\./,
      );
    }
  });

  it('the store is fed only the draft words, the choice and the server version; nothing is sent while offline; reports carry no text', () => {
    const screen = code(join(SRC, 'components/scope-change.tsx'));
    for (const span of callSpans(screen, 'store.begin')) {
      expect(span).toBe('store.begin(requestId, owner, current.scope.workOrderId, action, body)');
    }
    expect(screen.match(/\bbegin\('(request|path)', body\)/g)).toEqual([
      "begin('request', body)",
      "begin('path', body)",
    ]);
    // FIX-TECH-021 D-7: the body is exactly what the confirm state named
    expect(screen).toMatch(/const body: RequestBody = confirmedBody\(named\);/);
    expect(screen).toMatch(
      /const body: PathBody = \{ expected_version: current\.scope\.version, choice \};/,
    );
    for (const handler of ['request', 'record']) {
      const body =
        new RegExp(`\\n {4}${handler}: \\(\\) => \\{[\\s\\S]*?\\n {4}\\},`).exec(screen)?.[0] ?? '';
      expect(body, handler).not.toBe('');
      expect(body.indexOf('isOnline()'), handler).toBeGreaterThan(-1);
      expect(body.indexOf('isOnline()'), handler).toBeLessThan(body.indexOf('begin('));
    }
    // the server's own count before any send (at the review, FIX-TECH-021 D-7); no UTF-16 count
    expect(screen).not.toMatch(/maxLength=/);
    const review = /\n {4}review: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    const check = review.indexOf('reviewDraft(readNow(current), draft, MAX_WORK_DESCRIPTION)');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(review.indexOf('setConfirming(next)'));
    for (const span of callSpans(screen, 'reporter.report')) {
      expect(span).not.toMatch(/text|description|draft|body|choice/i);
    }
  });

  it("the sign-out clears the scope-change data of this device; every read is the owner's and through the latest-read gate; the poll is the inbox interval", () => {
    const context = code(join(SRC, 'lib/app-context.tsx'));
    expect(context).toMatch(
      /clearScopeIntentsOnSignOut\(session\);\s*clearScopeChangeIntentsOnSignOut\(session\);/,
    );
    expect(context.match(/clearScopeChangeIntentsOnSignOut\(session\)/g)).toHaveLength(1);
    const screen = code(join(SRC, 'components/scope-change.tsx'));
    // review m1/m2/m8: every read applies through `applyRead` (one setScreen) after its gate check:
    // the load through `apply` (latest), the poll only after `gate.isLatest(token)`; the reload sets loading
    expect(screen.match(/\bsetScreen\(/g)).toHaveLength(2);
    // the third: a poll the server refuses takes the view away (nothing refused stays on a page)
    expect(withoutAccountRefusal(withoutRefusal(screen)).match(/\bapplyRead\(/g)).toHaveLength(3);
    expect(screen).toMatch(
      /const apply = \(next: Screen\): void => \{\s*if \(!latest\(\)\) return;\s*applyRead\(next\);/,
    );
    expect(screen).toMatch(/token = gate\.begin\(\);/);
    expect(screen).toMatch(
      /if \(!gate\.isLatest\(token\) \|\| !mounted\.current\) return;[\s\S]*?applyRead\(screenOf\(read\.data\)\);/,
    );
    // a failed tick keeps the view, is reported, and the poll goes on (no error screen from the poll)
    const pollEffect = /return startChangePoll\(\{[\s\S]*?\n {4}\}\);/.exec(screen)?.[0] ?? '';
    expect(pollEffect).not.toBe('');
    expect(pollEffect).toMatch(/reporter\.report\(\{\s*kind: 'error',\s*name: 'load_failed'/);
    expect(pollEffect).toMatch(/setPollFailed\(true\);/);
    // the one exception: a refusal, after which nothing of the job may stay on the page
    expect(pollEffect.match(/phase: 'error'/g)).toHaveLength(1);
    expect(pollEffect).toMatch(
      /if \(isReadRefusal\(state\)\) \{\s*applyRead\(\{ phase: 'error', state, [^}]*\}\);\s*return;\s*\}/,
    );
    expect(pollEffect).toMatch(/intervalMs: CHANGE_POLL_INTERVAL_MS,/);
    expect(screen).not.toMatch(/setInterval\(/);
    expect(screen).toMatch(/const polling = pollsNow\(view, busy\);/);
    for (const span of callSpans(screen, 'store.get')) {
      expect(span).toBe('store.get(requestId, owner)');
    }
  });

  it('links only to routes of this app: My jobs and the scope of the same job; the scope links here', () => {
    const screen = code(join(SRC, 'components/scope-change.tsx'));
    for (const attribute of screen.matchAll(/href=\{([^}]*)\}|href="([^"]*)"/g)) {
      expect(attribute[1] ?? '', attribute[0]).toMatch(/^(ROUTES\.jobs|scope)$/);
    }
    expect(screen.match(/const scope = scopePath\(requestId\);/g)).toHaveLength(2);
    const scope = code(join(SRC, 'components/scope.tsx'));
    expect(scope).toMatch(/const changes = scopeChangePath\(requestId\);/);
  });
});

describe('FIX-TECH-011 parts source scans', () => {
  const partFiles = [
    'lib/parts.ts',
    'lib/part-intents.ts',
    'components/parts.tsx',
    'app/jobs/[requestId]/parts/page.tsx',
  ];

  it('the parts files exist and are scanned', () => {
    for (const name of partFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('restates no rule of the server: no work-order state is named, no state word is read; only the server flags gate a control', () => {
    for (const name of partFiles) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /\b(CREATED|ACCEPTED|TECH_REVIEW|SCOPE_CONFIRMED|SCHEDULED|EN_ROUTE|ARRIVED|IN_PROGRESS|COMPLETED|CUSTOMER_REVIEW|CUSTOMER_APPROVED|CUSTOMER_REJECTED|CLOSED|CANCELLED|SCOPE_CHANGE_PENDING)\b/,
      );
      expect(text, name).not.toMatch(/work_order_state|'state'|state_changed_at|work_task_id:/);
    }
    const screen = code(join(SRC, 'components/parts.tsx'));
    const handlers = /const handlers: PartsHandlers = \{[\s\S]*?\n {2}\};/.exec(screen)?.[0] ?? '';
    expect(handlers).not.toBe('');
    expect(handlers).toMatch(/!view\.canRecord/);
    expect(handlers).toMatch(/view\.correctable\.includes\(draft\.correcting\)/);
  });

  it('OD-W5-04: no money field is read, shown, stored or sent; the body is exactly the contract fields', () => {
    for (const name of partFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /price|amount|\bcost|total|currency|money|\blines\b/i,
      );
    }
    const lib = code(join(SRC, 'lib/parts.ts'));
    const send = /api\.call\('recordInstalledPart', \{[\s\S]*?\n\s*\}\)/.exec(lib)?.[0] ?? '';
    expect(send).not.toBe('');
    expect(send).toMatch(
      /body: \{\s*expected_version: body\.expected_version,\s*description: body\.description,\s*quantity: body\.quantity,\s*installed_at: body\.installed_at,\s*manufacturer: body\.manufacturer,\s*model_number: body\.model_number,\s*serial_number: body\.serial_number,\s*supersedes_installed_part_id: body\.supersedes_installed_part_id,\s*\.\.\.\(body\.equipment_id === null \? \{\} : \{ equipment_id: body\.equipment_id \}\),\s*\}/,
    );
  });

  it('FIX-SVC-008 Part B S-2: the offered check comes before the store; the list applies only inside the one apply under the read gate', () => {
    const screen = code(join(SRC, 'components/parts.tsx'));
    const save = /\n {4}save: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    expect(save).not.toBe('');
    const check = save.indexOf('offeredItem(equipmentRef.current, draft.equipmentId)');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(save.indexOf('store.begin('));
    expect(save).toMatch(
      /if \(fitted === undefined\) \{\s*setDraft\(\{ \.\.\.draft, equipmentId: null \}\);\s*setGone\(goneReason\(equipmentRef\.current, false\)\);\s*return;\s*\}/,
    );
    expect(save).toMatch(/equipment_id: fitted === null \? null : fitted\.id,/);
    // one read: the list is read inside the load effect after the parts, checked against the gate,
    // and lands in the same single apply (no setScreen of its own)
    expect(withoutAccountRefusal(withoutRefusal(screen)).match(/\bsetScreen\(/g)).toHaveLength(2);
    expect(screen.match(/loadEquipment\(/g)).toHaveLength(1);
    expect(screen).toMatch(
      /\(\) => loadEquipment\(api, requestId, correlationId\),\s*isExpiredAnswer,\s*\);\s*if \(!latest\(\)\) return;/,
    );
    expect(screen).toMatch(/apply\(\{ phase: 'ready', view, equipment \}\);/);
    // a chosen item no longer offered goes back to none, with the notice (never dropped silently)
    expect(screen).toMatch(
      /offeredItem\(equipment, chosen\) === undefined\) \{[\s\S]*?equipmentId: null[\s\S]*?setGone\(goneReason\(equipment, false\)\);/,
    );
  });

  it('FIX-SVC-008 Part B S-3, S-4: the systems are never read, no category is named, the radios come only from offeredEquipment; no report names equipment', () => {
    for (const name of partFiles) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(/\bsystems\b|'systems'/);
      // no category of the Home vocabulary is a literal of the screen (the server's text only)
      expect(text, name).not.toMatch(
        /'(furnace|air_conditioner|heat_pump|water_heater|tank_water_heater|heating_cooling|water_heating|plumbing|electrical|appliances|other)'/,
      );
    }
    const screen = code(join(SRC, 'components/parts.tsx'));
    expect(screen.match(/offeredEquipment\(/g)).toHaveLength(1);
    expect(screen).toMatch(
      /const offered = equipment\.kind === 'list' \? offeredEquipment\(equipment\.items\) : \[\];/,
    );
    expect(screen.match(/type="radio"/g)).toHaveLength(2);
    for (const span of callSpans(screen, 'reporter.report')) {
      expect(span).not.toMatch(/equipment|category/i);
    }
    const lib = code(join(SRC, 'lib/parts.ts'));
    expect(lib).toMatch(
      /export const offeredEquipment = \(items: readonly EquipmentItem\[\]\): readonly EquipmentItem\[\] =>\s*items\.filter\(\(item\) => item\.category !== null\);/,
    );
  });

  it('only the shared job intent store touches device storage; the files log nothing; reports carry no words', () => {
    for (const name of partFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\./,
      );
    }
    const screen = code(join(SRC, 'components/parts.tsx'));
    for (const span of callSpans(screen, 'reporter.report')) {
      expect(span).not.toMatch(/description|draft|body|manufacturer|serial|model/i);
    }
  });

  it('the store is fed only the typed words, the server version and a listed correction; nothing is sent while offline or before the server bounds are checked', () => {
    const screen = code(join(SRC, 'components/parts.tsx'));
    for (const span of callSpans(screen, 'store.begin')) {
      expect(span).toBe("store.begin(requestId, owner, view.workOrderId, 'record', body)");
    }
    const save = /\n {4}save: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    expect(save).not.toBe('');
    const begin = save.indexOf('store.begin(');
    expect(save.indexOf('problemsOf(draft)')).toBeGreaterThan(-1);
    expect(save.indexOf('problemsOf(draft)')).toBeLessThan(begin);
    expect(save.indexOf('isOnline()')).toBeGreaterThan(-1);
    expect(save.indexOf('isOnline()')).toBeLessThan(begin);
    expect(screen).not.toMatch(/maxLength=/);
    for (const span of callSpans(screen, 'store.get')) {
      expect(span).toBe('store.get(requestId, owner)');
    }
    // never polled: no timer drives a read
    expect(screen).not.toMatch(/setInterval\(|setTimeout\(/);
    // review m3: "Forget it" and a refusal refill the form only through draftOfSent (a correction stays one)
    const forget = /\n {4}forget: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    expect(forget).toMatch(/setDraft\(draftOfSent\(mine\.body\)\);/);
    expect(screen.match(/draftOfSent\(/g)).toHaveLength(3);
  });

  it('the sign-out clears the part data of this device; every read applies through the latest-read gate', () => {
    const context = code(join(SRC, 'lib/app-context.tsx'));
    expect(context).toMatch(
      /clearScopeChangeIntentsOnSignOut\(session\);\s*clearPartIntentsOnSignOut\(session\);/,
    );
    expect(context.match(/clearPartIntentsOnSignOut\(session\)/g)).toHaveLength(1);
    const screen = code(join(SRC, 'components/parts.tsx'));
    expect(withoutAccountRefusal(withoutRefusal(screen)).match(/\bsetScreen\(/g)).toHaveLength(2);
    expect(screen).toMatch(
      /const apply = \(next: Screen\): void => \{\s*if \(!latest\(\)\) return;/,
    );
    // a failed background re-read keeps the last view (rule 6): only a foreground read shows the error
    expect(screen).toMatch(
      /if \(background && viewRef\.current !== undefined && !isReadRefusal\(state\)\) \{\s*setRefreshing\(false\);\s*setRereadFailed\(true\);\s*return;\s*\}/,
    );
  });

  it('links only to routes of this app: the scope and scope-change screens of the same job and My jobs; the scope screen links here', () => {
    const screen = code(join(SRC, 'components/parts.tsx'));
    for (const attribute of screen.matchAll(/href=\{([^}]*)\}|href="([^"]*)"/g)) {
      expect(attribute[1] ?? '', attribute[0]).toMatch(/^(ROUTES\.jobs|scope|changes)$/);
    }
    const scope = code(join(SRC, 'components/scope.tsx'));
    expect(scope).toMatch(/const parts = partsPath\(requestId\);/);
    // FIX-TECH-009 item (d): the link is not drawn while a send or re-read is in flight
    expect(scope).toMatch(/\{parts === undefined \|\| busy \? null : \(/);
  });
});

describe('FIX-TECH-010 evidence source scans', () => {
  const evidenceFiles = [
    'lib/evidence.ts',
    'lib/uploader.ts',
    'components/evidence.tsx',
    'app/jobs/[requestId]/evidence/page.tsx',
  ];

  it('the evidence files exist and are scanned', () => {
    for (const name of evidenceFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('AC-3: no evidence file touches device storage, a cache, a worker or the console', () => {
    for (const name of evidenceFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\./,
      );
    }
  });

  it('AC-3: the upload link is read in one place, held in one ref, and never reaches state, a URL, a report or an error', () => {
    const lib = code(join(SRC, 'lib/evidence.ts'));
    // the only read of the link field of the answer
    expect(lib.match(/'upload_url'/g)).toHaveLength(1);
    const screen = code(join(SRC, 'components/evidence.tsx'));
    expect(screen).not.toMatch(/upload_url|object_key|objectKey|bucket/);
    // the link lives in linkRef only: assigned the slot's link, or dropped
    for (const match of screen.matchAll(/linkRef\.current = ([^;]+);/g)) {
      expect(match[1], match[0]).toMatch(/^(undefined|slot\.link)$/);
    }
    // no state setter is ever given a link or a slot
    expect(screen).not.toMatch(/set[A-Z][A-Za-z]*\([^)]*(link|slot)\b/);
    // nothing of a link is routed or reported
    expect(screen).not.toMatch(/router\.|searchParams|pushState|replaceState/);
    for (const span of callSpans(screen, 'reporter.report')) {
      expect(span).not.toMatch(/link|url|slot|evidenceId|file|kind:\s*current/i);
    }
    // the uploader never reads the thrown value of a failed send (its message can hold the address)
    const uploader = code(join(SRC, 'lib/uploader.ts'));
    expect(uploader).toMatch(/\} catch \{\s*return \{ kind: 'network' \};/);
  });

  it('restates no rule: no evidence state, count, type or size is named outside the server statements', () => {
    for (const name of ['lib/evidence.ts', 'components/evidence.tsx']) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /IN_PROGRESS|ARRIVED|SCOPE_CHANGE_PENDING|CUSTOMER_APPROVED|CUSTOMER_REJECTED|20_971_520|20971520/,
      );
    }
    const screen = code(join(SRC, 'components/evidence.tsx'));
    // the controls open only from the server's statements and the storage origin
    expect(screen).toMatch(/!view\.canAdd/);
    expect(screen).toMatch(/view\.limits === null \|\| !uploadOffered/);
    // the file inputs accept exactly the server's list
    expect(screen).toMatch(/const accept = limits\.allowedContentTypes\.join\(','\);/);
    // no compression or re-encoding (Technician App Specification section 18)
    expect(screen).not.toMatch(/canvas|toBlob|createImageBitmap|getUserMedia/);
  });

  it('nothing is sent while offline; never polled; every read applies through the latest-read gate', () => {
    const screen = code(join(SRC, 'components/evidence.tsx'));
    const run = /const run = useCallback\([\s\S]*?\n {2}\);/.exec(screen)?.[0] ?? '';
    expect(run).not.toBe('');
    expect(run.indexOf('isOnline()')).toBeGreaterThan(-1);
    expect(run.indexOf('isOnline()')).toBeLessThan(run.indexOf('requestSlot('));
    expect(screen).not.toMatch(/setInterval\(|setTimeout\(/);
    expect(withoutAccountRefusal(screen).match(/\bsetScreen\(/g)).toHaveLength(2);
    expect(screen).toMatch(
      /const apply = \(next: Screen\): void => \{\s*if \(!latest\(\)\) return;/,
    );
    expect(screen).toMatch(
      /if \(background && viewRef\.current !== undefined && !isReadRefusal\(state\)\) \{\s*setRefreshing\(false\);\s*setRereadFailed\(true\);\s*return;\s*\}/,
    );
  });

  it('review m3: leaving the screen aborts the upload, and no step, attach or report follows an await once it is gone', () => {
    const screen = code(join(SRC, 'components/evidence.tsx'));
    expect(screen).toMatch(/abortRef\.current\?\.abort\(\);/);
    expect(screen).toMatch(/signal: controller\.signal,/);
    const run = /const run = useCallback\([\s\S]*?\n {2}\);/.exec(screen)?.[0] ?? '';
    // each awaited step is followed by the liveness check before anything else
    for (const call of ['requestSlot(', 'putObject(', 'attachPhoto(']) {
      const at = run.indexOf(call);
      expect(at, call).toBeGreaterThan(-1);
      const after = run.slice(at);
      expect(after.indexOf('if (!live()) return;'), call).toBeGreaterThan(-1);
      expect(after.indexOf('if (!live()) return;'), call).toBeLessThan(after.indexOf(';\n') + 400);
    }
    // the success report comes after the check that follows the attach
    const attach = run.indexOf('attachPhoto(');
    expect(run.indexOf("'evidence_attached'")).toBeGreaterThan(
      run.indexOf('if (!live()) return;', attach),
    );
  });

  it('review m4: a run refuses a photo started on another work order', () => {
    const screen = code(join(SRC, 'components/evidence.tsx'));
    const run = /const run = useCallback\([\s\S]*?\n {2}\);/.exec(screen)?.[0] ?? '';
    expect(run.indexOf('start.workOrderId !== view.workOrderId')).toBeGreaterThan(-1);
    expect(run.indexOf('start.workOrderId !== view.workOrderId')).toBeLessThan(
      run.indexOf('requestSlot('),
    );
  });

  it('links only to routes of this app: the scope and parts screens of the same job and My jobs; the scope screen links here', () => {
    const screen = code(join(SRC, 'components/evidence.tsx'));
    for (const attribute of screen.matchAll(/href=\{([^}]*)\}|href="([^"]*)"/g)) {
      expect(attribute[1] ?? '', attribute[0]).toMatch(/^(ROUTES\.jobs|scope|parts)$/);
    }
    const scope = code(join(SRC, 'components/scope.tsx'));
    expect(scope).toMatch(/const evidence = evidencePath\(requestId\);/);
    expect(scope).toMatch(/\{evidence === undefined \|\| busy \? null : \(/);
  });
});

describe('FIX-TECH-012 completion source scans', () => {
  const completionFiles = [
    'lib/completion.ts',
    'components/completion.tsx',
    'app/jobs/[requestId]/complete/page.tsx',
  ];
  const screen = (): string => code(join(SRC, 'components/completion.tsx'));
  const handler = (name: string): string =>
    new RegExp(`\\n {4}${name}: \\(\\) => \\{[\\s\\S]*?\\n {4}\\},`).exec(screen())?.[0] ?? '';

  it('the completion files exist and are scanned', () => {
    for (const name of completionFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('OD-W5-12 A: no completion file touches device storage, a cache, a worker, a timer or the console', () => {
    for (const name of completionFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\.|setInterval\(|setTimeout\(/,
      );
    }
  });

  it('restates no rule: no work-order state but the one confirming word, no count compared, no amount', () => {
    for (const name of ['lib/completion.ts', 'components/completion.tsx']) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(
        /IN_PROGRESS|ARRIVED|SCOPE_CHANGE_PENDING|CUSTOMER_APPROVED|CUSTOMER_REVIEW|CLOSED|price|amount|payment/,
      );
      // the screen never compares what Fixora holds with a minimum
      expect(text, name).not.toMatch(/held\s*[<>]=?|minimum\s*[<>]=?|[<>]=?\s*r\.minimum/);
    }
    expect(code(join(SRC, 'lib/completion.ts')).match(/'COMPLETED'/g)).toHaveLength(1);
    expect(screen()).not.toMatch(/'COMPLETED'/);
  });

  it('D-4: only the confirm handler starts an attempt; open and cancel send nothing', () => {
    const text = screen();
    expect(text.match(/\bcreateIntent\(\)/g)).toHaveLength(1);
    expect(handler('confirm')).toMatch(/createIntent\(\)/);
    for (const name of ['open', 'cancel', 'reload']) {
      expect(handler(name), name).not.toBe('');
      expect(handler(name), name).not.toMatch(/run\(|sendCompletion|createIntent/);
    }
    // the confirm state is opened only from the server's true
    expect(handler('open')).toMatch(/view\?\.canComplete !== true\) return;/);
    // and confirm re-checks that what it names is still what the server last stated
    expect(handler('confirm')).toMatch(
      /view\.workOrderId !== named\.workOrderId \|\|\s*view\.version !== named\.version \|\|\s*!view\.canComplete/,
    );
    // Try again re-sends the HELD attempt (its key), never a new one
    expect(handler('retry')).toMatch(/const attempt = attemptRef\.current;/);
    expect(handler('retry')).not.toMatch(/createIntent/);
  });

  it('nothing is sent while offline; leaving the screen aborts; nothing follows the answer once gone', () => {
    const text = screen();
    const run = /const run = useCallback\([\s\S]*?\n {2}\);/.exec(text)?.[0] ?? '';
    expect(run).not.toBe('');
    expect(run.indexOf('isOnline()')).toBeGreaterThan(-1);
    expect(run.indexOf('isOnline()')).toBeLessThan(run.indexOf('sendCompletion('));
    expect(text).toMatch(/abortRef\.current\?\.abort\(\);/);
    expect(run).toMatch(/sendCompletion\(api, bound, attempt, controller\.signal\)/);
    const after = run.slice(run.indexOf('sendCompletion('));
    expect(after.indexOf('if (!live()) return;')).toBeGreaterThan(-1);
    expect(after.indexOf('if (!live()) return;')).toBeLessThan(after.indexOf('settleCompletion('));
  });

  it('D-4 and D-5: a read closes a confirm state whose job changed and drops an attempt of another work order', () => {
    const text = screen();
    const apply =
      /const apply = \(next: Screen\): void => \{[\s\S]*?\n {4}\};/.exec(text)?.[0] ?? '';
    expect(apply).toMatch(
      /^const apply = \(next: Screen\): void => \{\s*if \(!latest\(\)\) return;/,
    );
    expect(apply).toMatch(
      /view\?\.workOrderId !== named\.workOrderId \|\|\s*view\.version !== named\.version \|\|\s*!view\.canComplete/,
    );
    expect(apply).toMatch(/view\.workOrderId !== held\.workOrderId\) \{\s*hold\(undefined\);/);
  });

  it('links only to routes of this app: the scope and photos screens of the same job and My jobs; the scope screen links here', () => {
    const text = screen();
    for (const attribute of text.matchAll(/href=\{([^}]*)\}|href="([^"]*)"/g)) {
      expect(attribute[1] ?? '', attribute[0]).toMatch(/^(ROUTES\.jobs|scope|evidence)$/);
    }
    const scope = code(join(SRC, 'components/scope.tsx'));
    expect(scope).toMatch(/const complete = completePath\(requestId\);/);
    expect(scope).toMatch(/\{complete === undefined \|\| busy \? null : \(/);
  });
});

describe('FIX-TECH-016 offline queue source scans', () => {
  const queueFiles = ['lib/offline-queue.ts', 'lib/offline-replay.ts', 'lib/offline-findings.ts'];

  it('the queue files exist and are scanned', () => {
    for (const name of queueFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('D-4: names no storage API (only job-intents.ts touches it), logs nothing and runs no timer', () => {
    for (const name of queueFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\.|setInterval\(|setTimeout\(/,
      );
    }
  });

  it('D-4: the envelope holds no link, photo, brief, address or answer field', () => {
    const queue = code(join(SRC, 'lib/offline-queue.ts'));
    expect(queue).not.toMatch(/upload_url|signed|https?:|\bbrief\b|address|photo|\bblob\b|postal/i);
  });

  it('D-7: the replayer reads only the owner and sends only through the finding sender', () => {
    const replay = code(join(SRC, 'lib/offline-replay.ts'));
    expect([...replay.matchAll(/\.call\('([A-Za-z]+)'/g)].map((m) => m[1])).toEqual([
      'getOrganizationMemberships',
    ]);
    expect([...replay.matchAll(/\bsend[A-Z][A-Za-z]*\(/g)].map((m) => m[0])).toEqual([
      'sendFinding(',
    ]);
  });

  it('D-1, D-6, D-9: only the findings screen queues, only a finding, and only while the device says it is offline', () => {
    for (const file of files) {
      const text = code(file);
      if (file.endsWith(join('components', 'findings.tsx'))) continue;
      expect(text, file).not.toMatch(/\.enqueue\(/);
    }
    const screen = code(join(SRC, 'components/findings.tsx'));
    expect([...screen.matchAll(/\.enqueue\(\{\s*type: '([^']+)'/g)].map((m) => m[1])).toEqual([
      'service.record_finding',
    ]);
    // the queue branch is taken only on the device's offline word (routeSave, unit-tested in offline-findings)
    expect(screen).toMatch(/routeSave\(\{ online: isOnline\(\), earlier \}\)/);
    expect(screen).toMatch(
      /if \(routed\.kind === 'queue'\) \{\s*const queued = offline\.queue\.enqueue\(/,
    );
    // every Save, online and offline, first asks both places about an earlier try (section 10)
    const save = /\n {4}save: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    const asks = save.indexOf('earlierTry(stores, requestId, owner, draft.text)');
    expect(asks).toBeGreaterThan(-1);
    expect(asks).toBeLessThan(save.indexOf('offline.queue.enqueue('));
    expect(asks).toBeLessThan(
      save.indexOf("store.begin(requestId, owner, view.workOrderId, 'record'"),
    );
    expect(screen.match(/'record', body\)/g)).toHaveLength(1);
    // only the person's own button decides that the same words are another finding
    expect(screen.match(/\brecordAsNew\(/g)).toHaveLength(1);
    expect(screen).toMatch(
      /saveAsNew: \(\) => \{[^}]*recordAsNew\(stores, requestId, owner, draft\.text\);/,
    );
    // accepting refuses offline before anything is stored or sent
    const accept = /accept: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    const refusal = "if (routeAccept(isOnline()) === 'refuse_offline')";
    expect(accept.indexOf(refusal)).toBeGreaterThan(-1);
    expect(accept.indexOf(refusal)).toBeLessThan(accept.indexOf('store.begin('));
  });
});

describe('FIX-TECH-014 credential source scans', () => {
  const credentialFiles = [
    'lib/credentials.ts',
    'components/credentials.tsx',
    'app/credentials/page.tsx',
  ];

  it('the credential files exist and are scanned', () => {
    for (const name of credentialFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('the client computes no date or window: no clock, no date arithmetic, no day count (OD-W5-13)', () => {
    for (const name of credentialFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /Date\.now|new Date\(|Date\.parse|getTime\(|performance\.now|setInterval|setTimeout|\bdays?\b|soon/i,
      );
    }
  });

  it('reads only: no write, no command, no storage, no console; nothing is queued', () => {
    for (const name of credentialFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /runCommand|method:\s*'POST'|localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\.|<form|<input|<textarea/,
      );
    }
    expect(code(join(SRC, 'lib/credentials.ts')).match(/\bapi\.call\(/g)).toHaveLength(1);
  });

  it('an alert is drawn only from the three server states; EXPIRING raises none and reads as VERIFIED', () => {
    const lib = code(join(SRC, 'lib/credentials.ts'));
    const body = /export function alertsOf[\s\S]*?\n}\n/.exec(lib)?.[0] ?? '';
    expect(body).toMatch(/'SUSPENDED'/);
    expect(body).toMatch(/'ELIGIBILITY_BLOCKED'/);
    expect(body).toMatch(/'EXPIRED'/);
    expect(body).not.toMatch(/EXPIRING|expiresAt/);
    expect(lib).toMatch(/EXPIRING: \{ heading: 'Verified', tone: 'ready' \}/);
  });
});

describe('FIX-TECH-016 Part 2: nothing of the appointment or the offer is queued offline (G-TECH-016-3 option A)', () => {
  const detail = code(join(SRC, 'components/appointment-detail.tsx'));
  const offerDetail = code(join(SRC, 'components/job-offer-detail.tsx'));
  const intents = code(join(SRC, 'lib/action-intents.ts'));

  it('the appointment screen sends nothing on reconnect and holds no queued state', () => {
    expect(detail).not.toMatch(/addEventListener\(\s*'online'/);
    expect(detail).not.toMatch(/markSent|queuedRef|queuedAt|'queued'|send-queued/);
    // the only app-level reconnect trigger that sends is the Part 1 replayer, which sends findings
    // only; FIX-TECH-013 D-11: the earnings re-read on reconnect is a read (held below)
    for (const file of files) {
      if (file.endsWith(join('lib', 'offline-replay.ts'))) continue;
      if (file.endsWith(join('lib', 'earnings.ts'))) continue;
      // FIX-TECH-023: tells a screen to show the hint again, and sends nothing (held below)
      if (file.endsWith(join('lib', 'connectivity.ts'))) continue;
      expect(code(file), file).not.toMatch(/addEventListener\(\s*'online'/);
    }
  });

  it('a progress tap is refused on the device offline word BEFORE anything is stored or sent', () => {
    const begin = /const begin = useCallback\([\s\S]*?\n {2}\);/.exec(detail)?.[0] ?? '';
    // the decision is startTap (behaviour-tested in appointment-detail.test.tsx); begin stores nothing itself
    const step = 'startTap(store, appointment.id, ownerRef.current, action, payload, isOnline())';
    expect(begin.indexOf(step)).toBeGreaterThan(-1);
    expect(begin.indexOf(step)).toBeLessThan(begin.indexOf('run('));
    expect(begin).not.toMatch(/store\.begin\(/);
    const start = /export function startTap\([\s\S]*?\n\}/.exec(detail)?.[0] ?? '';
    expect(
      start.indexOf("routeAppointmentTap(action, online) === 'refuse_offline'"),
    ).toBeGreaterThan(-1);
    expect(start.indexOf("routeAppointmentTap(action, online) === 'refuse_offline'")).toBeLessThan(
      start.indexOf('store.begin(subjectId, ownerId, action, payload)'),
    );
  });

  it('a Wave 4 queued tap is deleted at load through loadedDetail (behaviour-tested), and the load sends nothing', () => {
    expect(detail).toMatch(/show\(loadedDetail\(appointment, store, owner\.data\)\);/);
    const loader = /export function loadedDetail\([\s\S]*?\n\}/.exec(detail)?.[0] ?? '';
    expect(loader.indexOf('store.dropQueuedTap(appointment.id)')).toBeLessThan(
      loader.indexOf('store.get(appointment.id, ownerId)'),
    );
    const load =
      /loadAppointment\(api, appointmentId[\s\S]*?\}, \[api, session, reporter, appointmentId/.exec(
        detail,
      )?.[0] ?? '';
    expect(load.length).toBeGreaterThan(0);
    expect(load).not.toMatch(/\brun\(|send[A-Z]\w*\(/);
  });

  it('review MAJOR-1: opening an offer never sends a stored response; only the check sends it, after a re-read', () => {
    const load =
      /loadOffer\(api, offerId[\s\S]*?\}, \[api, session, reporter, offerId/.exec(
        offerDetail,
      )?.[0] ?? '';
    expect(load.length).toBeGreaterThan(0);
    // FIX-TECH-OWNER-BIND: the step is read through loadedStep, which reads only the owner's response
    expect(load).toMatch(/loadedStep\(store, offer, owner\.data\)/);
    expect(offerDetail).toMatch(/return \{ stored, step: onLoadStep\(stored, offer\.state\) \};/);
    expect(load).not.toMatch(/\brun\(|send[A-Z]\w*\(/);
    const check = /check: \(\) => \{[\s\S]*?\n {4}\},/.exec(offerDetail)?.[0] ?? '';
    expect(check.indexOf('loadOffer(')).toBeGreaterThan(-1);
    expect(check.indexOf('onCheckStep(')).toBeGreaterThan(check.indexOf('loadOffer('));
    expect(check.indexOf('run(')).toBeGreaterThan(check.indexOf('onCheckStep('));
  });

  it('the action intent store writes no offline or sent flag and returns no queued tap', () => {
    expect(intents).not.toMatch(/markSent|offline:|sent:/);
    expect(intents).toMatch(/if \(!isPlain\(item\) \|\| isQueuedTap\(item\)\) return undefined;/);
  });

  it('accepting an offer is refused on the device offline word BEFORE anything is stored or sent', () => {
    const start = /const start = useCallback\([\s\S]*?\n {2}\);/.exec(offerDetail)?.[0] ?? '';
    const refusal = "if (routeOfferResponse(action, isOnline()) === 'refuse_offline')";
    expect(start.indexOf(refusal)).toBeGreaterThan(-1);
    expect(start.indexOf(refusal)).toBeLessThan(start.indexOf('store.begin('));
    expect(start.indexOf(refusal)).toBeLessThan(start.indexOf('run('));
  });
});

describe('FIX-TECH-017 Sync Center source scans', () => {
  const syncFiles = ['lib/sync-center.ts', 'components/sync-center.tsx', 'app/sync/page.tsx'];
  const screen = code(join(SRC, 'components/sync-center.tsx'));
  const lib = code(join(SRC, 'lib/sync-center.ts'));

  it('the Sync Center files exist and are scanned', () => {
    for (const name of syncFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('nothing new on the device: no storage API, cache, worker, timer, console or reconnect listener', () => {
    for (const name of syncFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\.|setInterval\(|setTimeout\(|addEventListener\(\s*'online'/,
      );
    }
  });

  it('reads only the owner and the findings; sends only the Part 1 replay, and only from Send now after the offline check', () => {
    expect([...screen.matchAll(/\.call\('([A-Za-z]+)'/g)].map((m) => m[1])).toEqual([
      'getOrganizationMemberships',
    ]);
    expect(screen.match(/loadFindings\(/g)).toHaveLength(1);
    for (const text of [screen, lib]) {
      expect(text).not.toMatch(/runCommand|\.enqueue\(|\bsend[A-Z][A-Za-z]*\(|method:\s*'POST'/);
    }
    expect(lib).not.toMatch(/\.call\(|\.replay\(/);
    // the one send: replay(listed), inside sendNow, after the device's offline word is read at the tap,
    // and only for the findings the page lists
    expect(screen.match(/\.replay\(/g)).toHaveLength(1);
    expect(screen).toMatch(
      /const listed = snapshot\.waiting\.operations\.map\(\(op\) => op\.operation_id\);/,
    );
    // review MINOR-6 (mutation M6): the word itself appears once, so no other path (an indexed
    // `['replay']()`, a destructured name) can replay; opening the page runs openSync alone
    expect(screen.match(/(?<!-)\breplay\b(?!\s*[!=]==)/g)).toHaveLength(1);
    const open =
      /\/\/ S-5: opening the page[\s\S]*?\n {2}\}, \[/.exec(
        readFileSync(join(SRC, 'components/sync-center.tsx'), 'utf8'),
      )?.[0] ?? '';
    expect(open).toMatch(/openSync\(\{ api, session, reporter, replayer, correlationId \}\)/);
    const send = /sendNow: \(\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    expect(send.indexOf('if (!isOnline())')).toBeGreaterThan(-1);
    expect(send.indexOf('if (!isOnline())')).toBeLessThan(send.indexOf('.replay(listed)'));
  });

  it('section 0: no row, count or placeholder for photos, notes or checklist progress (FIX-TECH-016 Parts 3 and 4)', () => {
    for (const name of syncFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /photo|upload|evidence|checklist|\bnotes?\b/i,
      );
    }
  });

  it('second review MINOR-3: a record read applies only as the newest for its answer; a return re-reads once', () => {
    const effect =
      /\/\/ S-7: Fixora's record of each job under review[\s\S]*?\n {2}\}, \[/.exec(
        readFileSync(join(SRC, 'components/sync-center.tsx'), 'utf8'),
      )?.[0] ?? '';
    // final review MINOR-3: the token logic is `readRecords` (behaviour-tested in sync-center.test.ts);
    // the screen's effect uses it, and a return and Check again restart it (tokens reset, reads cleared)
    expect(effect).toMatch(/readRecords\(\{[\s\S]*reads: reads\.current,/);
    expect(effect).not.toMatch(/reads\.current\.begin\(/);
    const reread = /const reread = \(\): void => \{[\s\S]*?\n {4}\};/.exec(screen)?.[0] ?? '';
    expect(reread.indexOf('if (!returned.current.back()) return;')).toBeGreaterThan(-1);
    expect(reread.indexOf('if (!returned.current.back()) return;')).toBeLessThan(
      reread.indexOf('restartRecords('),
    );
    expect(reread.indexOf('restartRecords(')).toBeLessThan(reread.indexOf('setReadTick('));
    expect(screen).toMatch(
      /checkAgain: \(\) => \{\s*restartRecords\(\{\s*reads: reads\.current,\s*clear: /,
    );
  });

  it('S-7: the reapply is decided by reviewOf from the server statement only, and puts words back without sending', () => {
    const body = /export function reviewOf[\s\S]*?\n}\n/.exec(lib)?.[0] ?? '';
    expect(body).toMatch(/Object\.is\(current\.answer\.view\.canRecord, true\)/);
    const reapply = /reapply: \(answer\) => \{[\s\S]*?\n {4}\},/.exec(screen)?.[0] ?? '';
    expect(reapply).toMatch(/offline\.replayer\.restore\(answer\.operationId\)/);
    expect(reapply).not.toMatch(/\.replay\(|\.call\(/);
  });
});

describe('FIX-TECH-OWNER-BIND: the action and offer intent stores are bound to the signed-in person', () => {
  const screens = [
    'components/appointment-detail.tsx',
    'components/availability.tsx',
    'components/profile-onboarding.tsx',
    'components/visit-time.tsx',
    'components/job-offer-detail.tsx',
    'lib/profile-onboarding.ts',
  ];

  it('every read, reuse and removal names the owner (no one-argument get or resolve is left)', () => {
    let seen = 0;
    for (const name of screens) {
      const text = code(join(SRC, name));
      for (const span of ['store.get', 'store.peek', 'store.resolve'].flatMap((call) =>
        callSpans(text, call),
      )) {
        seen += 1;
        expect(span, name).toMatch(/,/);
      }
      for (const span of callSpans(text, 'store.begin')) {
        // the subject, the owner and the action at least
        expect(span.split(',').length, `${name}: ${span}`).toBeGreaterThanOrEqual(3);
      }
    }
    expect(seen).toBeGreaterThanOrEqual(20);
  });

  it('the screens that read no context take the owner from the self read before anything stored is shown', () => {
    for (const name of [
      'components/appointment-detail.tsx',
      'components/visit-time.tsx',
      'components/job-offer-detail.tsx',
    ]) {
      const text = code(join(SRC, name));
      expect(text, name).toMatch(/loadOwner\(api, correlationId\)/);
      expect(text.indexOf('loadOwner('), name).toBeLessThan(text.indexOf('owner.data'));
    }
    const owner = code(join(SRC, 'lib/owner.ts'));
    expect(owner).toMatch(/api\.call\('getOrganizationMemberships'/);
    expect(owner).toMatch(/user_id/);
  });

  it('review MINOR-1: every send of a stored key re-reads the owner first and goes out only for the same person', () => {
    const sends: Record<string, RegExp> = {
      'components/appointment-detail.tsx': /sendReschedule\(|sendCancel\(|sendProgress\(/,
      'components/job-offer-detail.tsx': /sendAccept\(|sendDecline\(/,
      'components/visit-time.tsx': /sendSchedule\(/,
      'components/availability.tsx': /sendAvailability\(/,
      'components/profile-onboarding.tsx': /sendStep\(/,
    };
    for (const [name, send] of Object.entries(sends)) {
      const text = code(join(SRC, name));
      const check = text.search(/ownerAllows\(\s*api,\s*bound,\s*intent\.ownerId/);
      const same = text.indexOf('if (gate === undefined) return;');
      const first = text.search(send);
      expect(check, name).toBeGreaterThan(-1);
      expect(same, name).toBeGreaterThan(check);
      expect(first, name).toBeGreaterThan(same);
      expect(text.match(/ownerAllows\(/g), name).toHaveLength(1);
    }
  });

  it('every gate asks whether the device still keeps the send it is about to make', () => {
    // FIX-TECH-023: reading a label stores no send ("one press is one read" below), so it has none to ask for
    const readsOnly = join(SRC, 'lib/label-photo/read.ts');
    expect(code(readsOnly)).toContain('{ still: () => true, gone: () => undefined }');
    expect(code(readsOnly)).not.toMatch(
      /IntentStore|KeptSends|kept-sends|localStorage|sessionStorage/,
    );
    const gated = files.filter(
      (file) =>
        file !== join(SRC, 'lib/owner.ts') &&
        file !== readsOnly &&
        /\bownerAllows\(/.test(code(file)),
    );
    expect(gated).toHaveLength(10);
    for (const file of gated) {
      expect(code(file), file).toMatch(
        /keptSend\(\s*\(\) =>\s*(?:ownerRef\.current === intent\.ownerId\s*\? )?store\.standing\(intent\.ownerId, intent\.idempotencyKey\)/,
      );
    }
  });

  it('only a screen being loaded reads with get, which removes what another person left; a button or a send peeks', () => {
    const loads: Record<string, number> = {
      'components/appointment-detail.tsx': 1,
      'components/availability.tsx': 1,
      'components/findings.tsx': 1,
      'components/job-offer-detail.tsx': 2,
      'components/parts.tsx': 1,
      'components/scope-change.tsx': 1,
      'components/scope.tsx': 1,
      'components/tasks.tsx': 1,
      'components/visit-time.tsx': 1,
    };
    for (const file of files) {
      const name = file.slice(SRC.length).replace(/^\//, '');
      const text = code(file);
      expect(callSpans(text, 'store.get').length, name).toBe(loads[name] ?? 0);
      expect(text, name).not.toMatch(/stillStored\(\s*store\.get\(/);
      // each store of this device knows when its page was opened
      if (/export function device\w*IntentStore\(/.test(text)) {
        expect(text, name).toMatch(/return create\w*IntentStore\([^;]*, thisPage\(\)\);/);
      }
    }
    // the home screen shows no stored send, so it removes them itself
    const home = code(join(SRC, 'components/technician-context.tsx'));
    expect(home).toMatch(/store\.claim\(fresh\.userId\);/);
    // and a sign-in on an open page counts as opening it
    expect(code(join(SRC, 'lib/app-context.tsx'))).toMatch(/\bfollowSignIns\(session\);/);
  });

  it('G-OWNER-BIND-1: every gated send goes out on gate.session and its answer is used only after gate.stopped()', () => {
    const sends: Record<string, readonly string[]> = {
      'components/appointment-detail.tsx': ['sendReschedule', 'sendCancel', 'sendProgress'],
      'components/job-offer-detail.tsx': ['sendAccept', 'sendDecline'],
      'components/visit-time.tsx': ['sendSchedule'],
      'components/availability.tsx': ['sendAvailability'],
      'components/profile-onboarding.tsx': ['sendStep'],
    };
    const STOP = 'if (gate.stopped()) return;';
    for (const [name, helpers] of Object.entries(sends)) {
      const text = code(join(SRC, name));
      expect(text.split(STOP).length - 1, `${name}: one stop check`).toBe(1);
      const stop = text.indexOf(STOP);
      const gate = text.search(/const gate = await ownerAllows\(/);
      expect(gate, name).toBeGreaterThan(-1);
      let lastEnd = -1;
      for (const helper of helpers) {
        const opener = new RegExp(`\\b${helper}\\(`, 'g');
        const at = [...text.matchAll(opener)].map((m) => m.index);
        expect(at.length, `${name}: ${helper} is called`).toBeGreaterThan(0);
        const spans = callSpans(text, helper);
        expect(spans.length, `${name}: ${helper}`).toBe(at.length);
        spans.forEach((span, i) => {
          // the helper is given the owner-bound session, never the raw one
          expect(span, `${name}: ${span}`).toMatch(
            new RegExp(`^${helper}\\(\\s*api,\\s*gate\\.session,`),
          );
          const index = at[i] ?? -1;
          expect(index, `${name}: ${helper} after the gate`).toBeGreaterThan(gate);
          expect(index, `${name}: ${helper} before the stop check`).toBeLessThan(stop);
          lastEnd = Math.max(lastEnd, index + span.length);
        });
      }
      // between the last send and the stop check the answer is only mapped (settle), never used
      const between = text.slice(lastEnd, stop);
      expect(between, name).not.toMatch(
        /store\.resolve\(|show\(|report\(|announce\(|setDraft\(|setAttempt\(|onSend|reread\(/,
      );
    }
  });

  it('G-OWNER-BIND-2: every job-intent send goes out on gate.session and its answer is used only after gate.stopped()', () => {
    const sends: Record<string, readonly string[]> = {
      'components/findings.tsx': ['sendAccept', 'sendFinding'],
      'components/scope.tsx': ['sendScopeIntent'],
      'components/scope-change.tsx': ['sendScopeChangeIntent'],
      'components/parts.tsx': ['sendPart'],
    };
    const STOP = 'if (gate.stopped()) return;';
    for (const [name, helpers] of Object.entries(sends)) {
      const text = code(join(SRC, name));
      // one gate per screen, on the stored entry's own owner, with the shared refusal
      expect(text.match(/const gate = await ownerAllows\(/g), name).toHaveLength(1);
      expect(text, name).toMatch(
        /const gate = await ownerAllows\(\s*api,\s*bound,\s*intent\.ownerId,\s*createCorrelation\(\)\.correlationId,\s*refusal,\s*keptSend\(\s*\(\) =>\s*ownerRef\.current === intent\.ownerId\s*\? store\.standing\(intent\.ownerId, intent\.idempotencyKey\)\s*: 'gone',\s*showStored,\s*\),?\s*\);\s*if \(gate === undefined\) return;/,
      );
      expect(text, name).toMatch(/const refusal = jobSendRefusal\(\{/);
      const gate = text.search(/const gate = await ownerAllows\(/);
      let sendsSeen = 0;
      for (const helper of helpers) {
        const at = [...text.matchAll(new RegExp(`\\b${helper}\\(`, 'g'))].map((m) => m.index);
        const spans = callSpans(text, helper);
        expect(spans.length, `${name}: ${helper} is called`).toBeGreaterThan(0);
        expect(spans.length, `${name}: ${helper}`).toBe(at.length);
        spans.forEach((span, i) => {
          sendsSeen += 1;
          // the helper is given the owner-bound session, never the raw one
          expect(span, `${name}: ${span}`).toMatch(
            new RegExp(`^${helper}\\(\\s*api,\\s*gate\\.session,`),
          );
          const index = at[i] ?? -1;
          expect(index, `${name}: ${helper} after the gate`).toBeGreaterThan(gate);
          // the next stop check follows this send, and nothing between them uses the answer
          const end = index + span.length;
          const stop = text.indexOf(STOP, end);
          expect(stop, `${name}: ${helper} is followed by the stop check`).toBeGreaterThan(-1);
          // second review min-1: an allow-list, only the closing of the send's own expression
          // (parentheses, the semicolon, whitespace; comments are already stripped) may stand
          // between the send and the stop check
          expect(text.slice(end, stop), `${name}: ${helper}`).toMatch(/^[\s);]*$/);
        });
      }
      // exactly one stop check per send
      expect(text.split(STOP).length - 1, `${name}: one stop check per send`).toBe(sendsSeen);
      // no send of a stored key on the raw session anywhere on the screen
      for (const helper of helpers) {
        expect(text, `${name}: ${helper} on the raw session`).not.toMatch(
          new RegExp(`\\b${helper}\\(\\s*api,\\s*session\\b`),
        );
      }
    }
  });

  it('both stores clear at every sign-out through the session cleanups', () => {
    const context = code(join(SRC, 'lib/app-context.tsx'));
    expect(context).toMatch(/clearActionIntentsOnSignOut\(session\);/);
    expect(context).toMatch(/clearOfferIntentsOnSignOut\(session\);/);
  });
});

describe('G-CMD-RETRY-PERSON-1: every send is bound to the person of its mounted screen, tap or round', () => {
  const rel = (file: string): string => relative(SRC, file).split(sep).join('/');
  const HELPERS: Record<string, number> = {
    'lib/appointment-actions.ts': 3,
    'lib/availability.ts': 1,
    'lib/completion.ts': 1,
    'lib/evidence.ts': 2,
    'lib/findings.ts': 2,
    'lib/offer-actions.ts': 2,
    'lib/parts.ts': 1,
    'lib/profile-onboarding.ts': 1,
    'lib/scope-change.ts': 1,
    'lib/scope.ts': 1,
    'lib/visit-time.ts': 1,
  };
  const MOUNT_BOUND = [
    'components/appointment-detail.tsx',
    'components/availability.tsx',
    'components/completion.tsx',
    'components/evidence.tsx',
    'components/findings.tsx',
    'components/job-offer-detail.tsx',
    'components/parts.tsx',
    'components/profile-onboarding.tsx',
    'components/scope-change.tsx',
    'components/scope.tsx',
    'components/tasks.tsx',
    'components/visit-time.tsx',
  ];

  it('runBound is the one command runner: one runCommand in the app, on one binding, asked before every retry', () => {
    const calls = files.flatMap((file) =>
      [...code(file).matchAll(/\brunCommand\b(?:<[^>]*>)?\(/g)].map(() => rel(file)),
    );
    expect(calls).toEqual(['lib/owner.ts']);
    const owner = code(join(SRC, 'lib/owner.ts'));
    const body = /export function runBound<Data>\([\s\S]*?\n\}/.exec(owner)?.[0] ?? '';
    expect(body).toMatch(/const run = boundOf\(session\);\s*if \(!run\.current\(\)\) \{/);
    expect(body).toMatch(/run\.withRenewal\(\(\) => call\(next\), isExpiredAnswer\)/);
    expect(body).toMatch(/stillCurrent: run\.current,/);
    expect(owner).toMatch(
      /export type SendSession = Pick<SessionController, 'withRenewal' \| 'bind'> \| BoundSession;/,
    );
  });

  it('every send helper sends through runBound on a SendSession (bind required), never on its own withRenewal', () => {
    for (const [name, count] of Object.entries(HELPERS)) {
      const text = code(join(SRC, name));
      expect(text.match(/\brunBound<\w+>\(\s*session,/g), name).toHaveLength(count);
      expect(text, name).not.toMatch(/withRenewal|runCommand/);
      expect(text, name).toMatch(/type Renewal = SendSession;/);
    }
  });

  it("no session facade without bind: the only withRenewal object literals are the owner gate's", () => {
    for (const file of files) {
      if (rel(file) === 'lib/owner.ts') continue;
      expect(code(file), rel(file)).not.toMatch(/\bwithRenewal:/);
    }
    const owner = code(join(SRC, 'lib/owner.ts'));
    const gate = /export async function ownerAllows\([\s\S]*?\n\}/.exec(owner)?.[0] ?? '';
    expect(gate).toMatch(/session: SendSession,/);
    const bind = gate.indexOf('const run = boundOf(session);');
    const check = gate.indexOf('await checkOwner(');
    expect(bind).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(bind);
    expect(gate.slice(bind, check)).toMatch(/if \(!run\.current\(\)\) return undefined;/);
    expect(gate.slice(check)).toMatch(/^[^\n]*\n\s*if \(!run\.current\(\)\) return undefined;/);
    expect(gate).toMatch(/const bound: BoundSession = \{/);
    expect(gate).toMatch(/return run\.withRenewal\(async \(\) => \{/);
    expect(gate).toMatch(/checkOwner\(api, run, ownerId,/);
    expect(gate).toMatch(/stopped: \(\) => \{\s*if \(!run\.current\(\)\) return true;/);
    expect(gate).not.toMatch(/\bsession\.withRenewal\b/);
  });

  it('each Protected screen binds once at mount and sends only on that binding', () => {
    const binders = files.filter((file) => /\buseMountBinding\(\)/.test(code(file))).map(rel);
    expect(binders.sort()).toEqual([...MOUNT_BOUND, 'lib/app-context.tsx'].sort());
    const hook = code(join(SRC, 'lib/app-context.tsx'));
    expect(hook).toMatch(
      /export function useMountBinding\(\): BoundSession \{\s*const \{ session \} = useServices\(\);\s*const \[bound\] = useState\(\(\) => session\.bind\(\)\);\s*return bound;\s*\}/,
    );
    for (const name of MOUNT_BOUND) {
      const text = code(join(SRC, name));
      expect(text.match(/const bound = useMountBinding\(\);/g), name).toHaveLength(1);
      // no send on the raw session: the gate, completion and evidence take the binding
      expect(text, name).not.toMatch(/ownerAllows\(\s*api,\s*session\b/);
      expect(text, name).not.toMatch(
        /\b(send[A-Z]\w*|requestSlot|attachPhoto)\(\s*api,\s*session\b/,
      );
    }
    expect(code(join(SRC, 'components/completion.tsx'))).toMatch(
      /mounted\.current && !controller\.signal\.aborted && bound\.current\(\)/,
    );
    expect(code(join(SRC, 'components/evidence.tsx'))).toMatch(
      /mounted\.current && !controller\.signal\.aborted && bound\.current\(\)/,
    );
    const offer = code(join(SRC, 'components/job-offer-detail.tsx'));
    expect(offer).toMatch(
      /const again = await loadOffer\(api, offer\.id, createCorrelation\(\)\.correlationId\);\s*if \(!bound\.current\(\)\) return;/,
    );
  });

  it('plan section 0.2: every holder of a mount binding is rendered only inside the epoch-keyed Protected tree', () => {
    // who imports whom, by relative path
    const importers = new Map<string, string[]>();
    for (const file of files) {
      const from = rel(file);
      for (const m of code(file).matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
        const target = rel(resolve(join(file, '..'), m[1] ?? ''));
        for (const ext of ['.tsx', '.ts']) {
          const key = `${target}${ext}`;
          importers.set(key, [...(importers.get(key) ?? []), from]);
        }
      }
    }
    for (const name of MOUNT_BOUND) {
      const seen = new Set<string>();
      const queue = [name];
      const pages: string[] = [];
      while (queue.length > 0) {
        const next = queue.pop() ?? '';
        if (seen.has(next)) continue;
        seen.add(next);
        if (/^app\/.*page\.tsx$/.test(next)) pages.push(next);
        else queue.push(...(importers.get(next) ?? []));
      }
      expect(pages.length, name).toBeGreaterThan(0);
      for (const page of pages) {
        expect(code(join(SRC, page)), `${name} via ${page}`).toMatch(/<Protected>/);
      }
    }
    // the page outside Protected binds per tap, never at mount
    const invitation = code(join(SRC, 'components/invitation-acceptance.tsx'));
    expect(invitation).not.toMatch(/useMountBinding/);
    const accept = /const accept = useCallback\([\s\S]*?\n {2}\}, \[/.exec(invitation)?.[0] ?? '';
    expect(accept.match(/const bound = session\.bind\(\);/g)).toHaveLength(1);
    expect(accept.match(/runBound\(\s*bound,/g)).toHaveLength(2);
    expect(accept).toMatch(/setAccepting\(false\);\s*if \(!bound\.current\(\)\) return;/);
    // review minor 1: nothing is reported once stale
    expect(accept).toMatch(
      /if \(!bound\.current\(\)\) return registered;\s*reporter\.report\(\{ kind: 'funnel', name: 'invitation_registered'/,
    );
    expect(accept).toMatch(/if \(bound\.current\(\)\) intent\.current = kept\(outcome\);/);
    expect(accept).toMatch(/if \(bound\.current\(\)\) registration\.current = kept\(registered\);/);
    // Protected keys its screen on the epoch and renders it only while signed in or expired
    const guard = code(join(SRC, 'components/protected.tsx'));
    expect(guard).toMatch(/const view = protectedView\(state, mountBase\);/);
    expect(guard).toMatch(/<div key=\{view\.key\} data-mount-id=\{view\.key\}>/);
    const view = code(join(SRC, 'lib/protected-view.ts'));
    expect(view).toMatch(/key: `\$\{base\}-\$\{String\(state\.epoch \?\? 0\)\}`/);
  });

  it('hole 1: the replayer binds per round and compares the person through the binding only', () => {
    const replay = code(join(SRC, 'lib/offline-replay.ts'));
    const run =
      /async function run\(only\?: readonly string\[\]\)[\s\S]*?\n {2}\}\n/.exec(replay)?.[0] ?? '';
    const bind = run.indexOf('const round = session.bind();');
    expect(bind).toBeGreaterThan(-1);
    expect(run.indexOf('await owner(guarded, round)')).toBeGreaterThan(bind);
    expect(run).toMatch(
      /const same = \(\): boolean => round\.current\(\) && session\.getState\(\)\.status === 'signed_in';/,
    );
    expect(run).not.toMatch(/epoch/);
    // each attempt first asks the queue whether the finding is still kept, then goes through `guarded`
    expect(run).toMatch(/sendFinding\(\s*kept,\s*round,/);
    // the question is the first thing of the attempt; between it and the guarded call stands only the
    // note that a request goes out, so nothing there can wait or send
    expect(run).toMatch(
      /const kept: Caller = \{\s*call: \(\(name: string, input: \{ readonly correlationId\?: string \}\) => \{\s*const stands = mayContinue\(\) \? queue\.standing\(ownerId, id\) : 'stale';\s*if \(stands !== 'stale' && stands !== 'suspended' && allowed\(stands\)\) \{\s*if \(same\(\)\) untold\.add\(id\);\s*return \(guarded\.call as \(o: string, i: unknown\) => Promise<unknown>\)\(name, input\);\s*\}\s*sent\.stopped = stands;\s*return Promise\.resolve\(\{\s*ok: false,/,
    );
    // the build is asked for every request, the read of the person included
    expect(run).toMatch(
      /const mayContinue = \(\): boolean => options\.mayContinue\?\.\(\) !== false;/,
    );
    expect(run).toMatch(/same\(\) && mayContinue\(\)\s*\? \(api\.call as/);
    // a round of the app's own takes confirmed findings only; a tap takes the one it was for
    expect(run).toMatch(/const allowed = only === undefined \? mayGoByItself : maySend;/);
    // that note is a plain set in the page's memory, and only the guarded caller reaches the API
    expect(replay).toMatch(/const untold = new Set<string>\(\);/);
    expect(run.match(/\bapi\./g)).toHaveLength(1);
    expect(run.match(/guarded\.call\b/g)).toHaveLength(1);
    expect(replay).toMatch(
      /if \(!round\.current\(\)\) return undefined;\s*const answer = await round\.withRenewal\(/,
    );
  });
});

describe('FIX-TECH-013 earnings source scans', () => {
  const earningsFiles = ['lib/earnings.ts', 'components/earnings.tsx', 'app/earnings/page.tsx'];

  it('the earnings files exist and are scanned', () => {
    for (const name of earningsFiles)
      expect(
        files.map((f) => f.slice(SRC.length + 1)),
        name,
      ).toContain(name);
  });

  it('no payout action and nothing kept on the device: no write, command, queue, storage, cache, form or console', () => {
    for (const name of earningsFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /runCommand|method:\s*'POST'|\.enqueue\(|\.replay\(|localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\.|<form|<input|<textarea|setInterval\(|setTimeout\(/,
      );
    }
    // one read, and the screen's only button re-reads
    expect(code(join(SRC, 'lib/earnings.ts')).match(/\bapi\.call\(/g)).toHaveLength(1);
    const screen = code(join(SRC, 'components/earnings.tsx'));
    expect(screen.match(/<button/g)).toHaveLength(1);
    expect(screen).toMatch(/onClick=\{again\}/);
  });

  it('the panel drops its kept list on exactly the refusals the display uses (review nit 4)', () => {
    const screen = code(join(SRC, 'components/earnings.tsx'));
    expect(screen.match(/setLastGood\(undefined\)/g)).toHaveLength(1);
    expect(screen).toMatch(/if \(isEarningsRefusal\(state\)\) setLastGood\(undefined\)/);
    expect(code(join(SRC, 'lib/earnings.ts'))).toMatch(/!isEarningsRefusal\(latest\.state\)/);
  });

  it('no amount is named anywhere on the screen (OD-W6-20 A under FD-11)', () => {
    for (const name of earningsFiles) {
      expect(code(join(SRC, name)), name).not.toMatch(
        /\bamount\b|amount_|_minor|currency|toWire|formatMoney|Money\b/,
      );
    }
  });

  it('the reconnect listener lives only in the earnings module and only re-reads', () => {
    const lib = code(join(SRC, 'lib/earnings.ts'));
    expect(lib).toMatch(/addEventListener\('online'/);
    const screen = code(join(SRC, 'components/earnings.tsx'));
    const online = /onOnline: \(\) => \{[\s\S]*?\n {8}\},/.exec(screen)?.[0] ?? '';
    expect(online).toContain('setAttempt(');
    expect(
      online.replace(
        /setOnline\(true\);|setAsked\(true\);|setAttempt\(\(value\) => value \+ 1\);|\s/g,
        '',
      ),
    ).toBe('onOnline:()=>{},');
  });
});

describe('FIX-TECH-023 label photo source scans', () => {
  const lib = code(join(SRC, 'lib/label-photo/read.ts'));
  const panel = code(join(SRC, 'components/label-photo/label-photo.tsx'));
  const own = files.filter((file) => file.includes(`${sep}label-photo${sep}`));

  it('the photo stays in memory: no storage, queue, evidence, report or log', () => {
    expect(own.map((file) => file.slice(SRC.length + 1)).sort()).toEqual([
      'components/label-photo/label-photo-view.tsx',
      'components/label-photo/label-photo.tsx',
      'lib/label-photo/picture.ts',
      'lib/label-photo/read.ts',
    ]);
    for (const file of own) {
      expect(code(file), file).not.toMatch(
        /localStorage|sessionStorage|indexedDB|document\.cookie|\bcaches\b|serviceWorker|console\.|\.enqueue\(|\/evidence|telemetry|report\w*\(|createObjectURL/,
      );
    }
  });

  it('one press is one read: one send, one attempt, no timer and no listener in the panel', () => {
    expect(lib.match(/\bapi\.call\(/g)).toHaveLength(1);
    expect(lib.match(/\{ attempts: 1 \}/g)).toHaveLength(1);
    expect(lib).not.toMatch(/setTimeout\(|setInterval\(|addEventListener\(/);
    expect(panel).not.toMatch(/setTimeout\(|setInterval\(|addEventListener\(/);
    expect(panel.match(/await read\(/g)).toHaveLength(1);
  });

  it('the person is read again before the photo goes, and an answer for another person is dropped', () => {
    const run = /export async function readLabelFor[\s\S]*?\n\}\n/.exec(lib)?.[0] ?? '';
    const gate = run.indexOf('await ownerAllows(');
    const send = run.indexOf('sendLabelRead(api, gate.session,');
    const stopped = run.indexOf('if (gate.stopped()) return refused;');
    expect(gate).toBeGreaterThan(-1);
    expect(send).toBeGreaterThan(gate);
    expect(stopped).toBeGreaterThan(send);
    expect(files.filter((file) => code(file).includes('sendLabelRead('))).toHaveLength(1);
  });

  it('a change of the connection only shows the hint again', () => {
    expect(code(join(SRC, 'lib/connectivity.ts'))).not.toMatch(/import |api\b|fetch|replay|send/);
    const users = files.filter((file) => code(file).includes('watchConnection'));
    expect(users.map((file) => file.slice(SRC.length + 1)).sort()).toEqual([
      'components/label-photo/label-photo.tsx',
      'lib/connectivity.ts',
    ]);
    expect(panel).toMatch(/useSyncExternalStore\(watchConnection, isOnline, \(\) => true\)/);
  });
});
