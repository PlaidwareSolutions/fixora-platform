import { describe, expect, it } from 'vitest';

import {
  type DeferredPrompt,
  type InstallSnapshot,
  createInstallController,
  detectPlatform,
  installOfferFor,
} from './install-controller';
import type { StorageLike } from './local-state';

/** The install offer (FIX-HO-018 test matrix T-IN-*; OD-W7-20 option A). */

class MemoryStorage implements StorageLike {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

function prompt(outcome: 'accepted' | 'dismissed') {
  const calls = { prevented: 0, prompted: 0 };
  const deferred: DeferredPrompt = {
    preventDefault: () => {
      calls.prevented += 1;
    },
    prompt: () => {
      calls.prompted += 1;
      return Promise.resolve();
    },
    userChoice: Promise.resolve({ outcome }),
  };
  return { deferred, calls };
}

function setup(storage = new MemoryStorage(), platform: 'ios' | 'other' = 'other') {
  const reports: string[] = [];
  const install = createInstallController({
    report: (kind, name, code) =>
      reports.push(`${kind}:${name}${code === undefined ? '' : `:${code}`}`),
  });
  install.start({ storage, standalone: false, platform });
  const offer = () => installOfferFor(install.getSnapshot());
  return { install, reports, storage, offer };
}

describe('the install offer', () => {
  it('is never offered at first launch, even when the browser has a prompt (T-IN-1)', () => {
    const { install, offer } = setup();
    install.promptAvailable(prompt('accepted').deferred);
    expect(offer()).toBe('none');
  });

  it('is offered after a server-confirmed first task, and the browser prompt is held for the tap (T-IN-2)', async () => {
    const { install, offer, reports, storage } = setup();
    const { deferred, calls } = prompt('accepted');
    install.promptAvailable(deferred);
    expect(calls.prevented).toBe(1);
    install.firstTaskCompleted();
    expect(offer()).toBe('prompt');
    expect(JSON.parse(storage.getItem('fixora.homeowner.pwa') ?? '{}')).toEqual({
      firstTask: true,
      dismissed: false,
      v: 1,
    });
    install.shown(offer());
    install.shown(offer());
    await install.accept();
    expect(calls.prompted).toBe(1);
    expect(offer()).toBe('none');
    expect(reports).toEqual([
      'funnel:pwa_install_prompt_shown:prompt',
      'funnel:pwa_install_prompt_accepted',
    ]);
  });

  it('is not shown during a critical workflow (T-IN-3)', () => {
    const { install, offer } = setup();
    install.promptAvailable(prompt('accepted').deferred);
    install.firstTaskCompleted();
    install.setHeld(true);
    expect(offer()).toBe('none');
    install.setHeld(false);
    expect(offer()).toBe('prompt');
  });

  it('once dismissed, is not offered again on this device, across page loads (T-IN-4, OD-HO-018-01)', () => {
    const first = setup();
    first.install.firstTaskCompleted();
    first.install.promptAvailable(prompt('accepted').deferred);
    first.install.dismiss();
    expect(first.offer()).toBe('none');
    expect(first.reports).toEqual(['funnel:pwa_install_prompt_dismissed:offer']);
    const again = setup(first.storage);
    again.install.promptAvailable(prompt('accepted').deferred);
    expect(again.offer()).toBe('none');
  });

  it('the first task belongs to the person: a sign-out clears it, the dismissal stays with the device (T-IN-9, review m11)', () => {
    const first = setup();
    first.install.firstTaskCompleted();
    first.install.promptAvailable(prompt('accepted').deferred);
    expect(first.offer()).toBe('prompt');
    first.install.signedOut();
    expect(first.offer()).toBe('none');
    // the next person on this device starts without the flag: no offer at their first launch
    const next = setup(first.storage);
    next.install.promptAvailable(prompt('accepted').deferred);
    expect(next.offer()).toBe('none');
    expect(JSON.parse(first.storage.getItem('fixora.homeowner.pwa') ?? '{}')).toEqual({
      firstTask: false,
      dismissed: false,
      v: 1,
    });
    // a dismissal survives a sign-out
    next.install.firstTaskCompleted();
    next.install.dismiss();
    next.install.signedOut();
    expect(setup(first.storage).install.getSnapshot().dismissed).toBe(true);
  });

  it('a "no" in the browser’s own prompt counts as dismissed (T-IN-5)', async () => {
    const { install, offer, reports } = setup();
    install.firstTaskCompleted();
    install.promptAvailable(prompt('dismissed').deferred);
    await install.accept();
    expect(offer()).toBe('none');
    expect(install.getSnapshot().dismissed).toBe(true);
    expect(reports).toEqual(['funnel:pwa_install_prompt_dismissed:browser_prompt']);
  });

  it('on iPhone and iPad gives the Add to Home Screen instructions instead of a prompt (T-IN-6)', () => {
    const { install, offer } = setup(new MemoryStorage(), 'ios');
    expect(offer()).toBe('none');
    install.firstTaskCompleted();
    expect(offer()).toBe('ios_instructions');
  });

  it('offers nothing where the browser has no prompt and is not iOS, when installed or in the installed app (T-IN-7)', () => {
    const plain = setup();
    plain.install.firstTaskCompleted();
    expect(plain.offer()).toBe('none');
    const base: InstallSnapshot = {
      firstTask: true,
      dismissed: false,
      standalone: false,
      installed: false,
      platform: 'ios',
      promptAvailable: true,
      held: false,
    };
    expect(installOfferFor(base)).toBe('prompt');
    expect(installOfferFor({ ...base, standalone: true })).toBe('none');
    expect(installOfferFor({ ...base, installed: true })).toBe('none');
  });

  it('rejects an unknown or broken stored record, reports it and starts clean (T-IN-8, section 11 item 6)', () => {
    for (const [raw, reason] of [
      ['{"v":2,"firstTask":true,"dismissed":true}', 'unknown_version'],
      ['{"firstTask":true}', 'unknown_version'],
      ['not json', 'malformed'],
      ['{"v":1,"firstTask":"yes","dismissed":false}', 'malformed'],
    ] as const) {
      const storage = new MemoryStorage();
      storage.setItem('fixora.homeowner.pwa', raw);
      const { install, reports } = setup(storage);
      expect(install.getSnapshot().firstTask, raw).toBe(false);
      expect(storage.getItem('fixora.homeowner.pwa'), raw).toBeNull();
      expect(reports, raw).toEqual([`error:local_state_rejected:${reason}`]);
    }
  });

  it('works from memory when storage refuses access', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    const { install, offer } = setup(throwing as MemoryStorage, 'ios');
    install.firstTaskCompleted();
    expect(offer()).toBe('ios_instructions');
  });
});

describe('detectPlatform', () => {
  it('recognises iPhone, iPad (including the desktop-class user agent) and nothing else', () => {
    expect(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5)).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', 5)).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('other');
    expect(detectPlatform('Mozilla/5.0 (Linux; Android 15; Pixel 9)', 5)).toBe('other');
  });
});
