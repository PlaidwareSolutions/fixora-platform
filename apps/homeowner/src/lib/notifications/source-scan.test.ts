import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-HO-017 source scans over the lane's own roots: the inbox reads only through `load.ts` and
 * marks read only through `mark-read.ts` (D-3, D-6); nothing is stored on the device (D-9); a notice
 * is never rendered as markup (D-4); the badge is never computed from the loaded page (D-7).
 */
const SRC = resolve(import.meta.dirname, '../..');
const roots = [
  resolve(SRC, 'lib/notifications'),
  resolve(SRC, 'components/notifications'),
  resolve(SRC, 'app/notifications'),
];
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx?$/.test(e.name) && !/\.test(?:-support)?\.tsx?$/.test(e.name) ? [full] : [];
  });
}
const files = roots.flatMap(sources);
const code = (f: string): string =>
  readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const named = (suffix: string) => files.filter((f) => f.endsWith(suffix));

describe('FIX-HO-017 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
  });

  it('calls the inbox reads only from load.ts and the read command only from mark-read.ts', () => {
    for (const f of files) {
      const t = code(f);
      if (!f.endsWith('lib/notifications/load.ts')) {
        expect(t, f).not.toMatch(
          /'listNotifications'|'getUnreadNotificationCount'|'getWorkOrder'|'getAppointment'/,
        );
      }
      if (!f.endsWith('lib/notifications/mark-read.ts')) {
        expect(t, f).not.toMatch(/'markNotificationRead'/);
      }
    }
    expect(named('lib/notifications/load.ts')).toHaveLength(1);
    expect(named('lib/notifications/mark-read.ts')).toHaveLength(1);
  });

  it('stores nothing on the device and caches nothing', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(
        /localStorage|sessionStorage|indexedDB|caches\.|document\.cookie|serviceWorker/,
      );
    }
  });

  it('never renders server text as markup', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(/dangerouslySetInnerHTML|innerHTML|marked|markdown/i);
    }
  });

  it('the badge reads only the server count, never the length of a loaded page', () => {
    const link = code(named('components/notifications/notifications-link.tsx')[0] ?? '');
    expect(link).toMatch(/loadUnreadCount/);
    expect(link).not.toMatch(/loadInboxPage|\.length|readAt|read_at/);
  });

  it('claims no topic cannot be turned off and shows no channel or preference control (the inbox; the Part 2 screen has its own scan, D-27)', () => {
    for (const f of files) {
      expect(code(f), f).not.toMatch(
        /cannot be turned off|can't be turned off|in_app|email|communication-preference|CommunicationPreference/i,
      );
    }
  });

  it('review n3: the screen marks read and opens only through the guarded actions, each over ONE guard kept for the screen', () => {
    const screen = code(named('components/notifications/inbox-screen.tsx')[0] ?? '');
    expect(screen.match(/useRef\(createInFlight\(\)\)/g)).toHaveLength(2);
    expect(screen).toMatch(/markReadOnce\(\s*sendGuard\.current,/);
    expect(screen).toMatch(/openOnce<Resolved>\(\s*openGuard\.current,/);
    // the send and the record read are reached only inside those actions' steps
    expect(screen.match(/sendMarkRead\(/g)).toHaveLength(1);
    expect(screen.match(/resolveTarget\(/g)).toHaveLength(1);
    expect(screen).not.toMatch(/createInFlight\(\)(?!\))/);
  });

  it('review m2: the screen tells the badge from the action step that runs before the shown check', () => {
    const screen = code(named('components/notifications/inbox-screen.tsx')[0] ?? '');
    expect(screen.match(/inboxSignal\.changed\(\)/g)).toHaveLength(1);
    expect(screen).toMatch(/badge: \(\) => \{\s*inboxSignal\.changed\(\);/);
  });
});
