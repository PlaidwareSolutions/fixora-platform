import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import { APPOINTMENT_ACTION_OPERATIONS } from './appointment-actions';
import { APPOINTMENT_OPERATIONS } from './appointments';
import { AVAILABILITY_OPERATIONS } from './availability';
import { BRIEF_OPERATIONS } from './brief';
import { CONTEXT_OPERATIONS } from './context';
import { FINDINGS_OPERATIONS } from './findings';
import { JOB_OPERATIONS } from './jobs';
import { OFFER_ACTION_OPERATIONS } from './offer-actions';
import { OFFER_OPERATIONS } from './offers';
import { PROFILE_ACTION_OPERATIONS } from './profile-onboarding';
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
const code = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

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
      for (const match of code(file).matchAll(/\.call\(\s*'([A-Za-z]+)'/g))
        named.add(match[1] ?? '');
    }
    // the only writes: accepting the person's own invitation and, only when the server says the
    // person has no account yet, registering that same person (the invitation acceptance screen)
    expect([...named].sort()).toEqual(
      [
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
        'acceptOrganizationInvitation',
        'registerUser',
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
    // only the offer-actions module names the two writes (FIX-TECH-003)
    for (const file of files.filter((f) => !f.endsWith(join('lib', 'offer-actions.ts')))) {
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
    // FIX-TECH-007 D-6 adds the third, deliberately: the unresolved send of a finding (cleared at sign-out)
    const stores = [
      join('lib', 'pending-intents.ts'),
      join('lib', 'action-intents.ts'),
      join('lib', 'finding-intents.ts'),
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
      const text = code(join(SRC, name));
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
      expect(text, name).not.toMatch(/latitude|longitude|\bprice|earning|distance|role_keys/i);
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

  it('FIX-TECH-020: the only zone used is the one the server states; never the device zone, never a literal zone', () => {
    // every zone-aware format lives in the one module, which takes the zone from a server field
    for (const name of files.map((f) => relative(SRC, f).split(sep).join('/'))) {
      const text = code(join(SRC, name));
      expect(text, name).not.toMatch(/resolvedOptions\(\)\.timeZone|getTimezoneOffset|toLocale/);
      expect(text, name).not.toMatch(/['"](America|Europe|Asia|Pacific|US)\/[A-Za-z_]+['"]/);
    }
    const zoned = code(join(SRC, 'lib/zoned-time.ts'));
    // `timeZone:` is only ever set to the server-stated zone id (or UTC)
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
    expect(screen.match(/\bsetScreen\(/g)).toHaveLength(2);
    expect(screen).toMatch(
      /const apply = \(next: Screen\): void => \{\s*if \(!latest\(\)\) return;/,
    );
    for (const span of callSpans(screen, 'store.get')) {
      expect(span).toBe('store.get(requestId, owner)');
    }
  });
});
