import { describe, expect, it } from 'vitest';

import { SKIP_WAITING_MESSAGE } from './sw-script';
import {
  type ContainerLike,
  type RegistrationLike,
  type UpdateSnapshot,
  type WorkerLike,
  createUpdateController,
  updateNoticeFor,
} from './update-controller';

/**
 * The update flow (FIX-HO-018 test matrix T-UP-*). Acceptance criterion 2: a new build during a
 * critical workflow does not reload until the workflow allows it, and never without the person.
 */

class FakeWorker implements WorkerLike {
  state = 'installing';
  readonly messages: unknown[] = [];
  private readonly listeners: (() => void)[] = [];
  postMessage(message: unknown): void {
    this.messages.push(message);
  }
  addEventListener(_type: 'statechange', listener: () => void): void {
    this.listeners.push(listener);
  }
  become(state: string): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

class FakeRegistration implements RegistrationLike {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  updates = 0;
  unregistered = 0;
  failUpdate = false;
  private readonly found: (() => void)[] = [];
  update(): Promise<unknown> {
    this.updates += 1;
    return this.failUpdate ? Promise.reject(new Error('offline')) : Promise.resolve(undefined);
  }
  unregister(): Promise<boolean> {
    this.unregistered += 1;
    return Promise.resolve(true);
  }
  addEventListener(_type: 'updatefound', listener: () => void): void {
    this.found.push(listener);
  }
  /** A new build's worker installs and waits. */
  newBuild(): FakeWorker {
    const worker = new FakeWorker();
    this.installing = worker;
    for (const listener of this.found) listener();
    this.installing = null;
    this.waiting = worker;
    worker.become('installed');
    return worker;
  }
}

class FakeContainer implements ContainerLike {
  controller: unknown;
  registered: { url: string; options: RegistrationOptions }[] = [];
  refuse = false;
  private readonly changes: (() => void)[] = [];
  constructor(
    readonly registration: FakeRegistration,
    controlled: boolean,
  ) {
    this.controller = controlled ? {} : null;
  }
  register(url: string, options: RegistrationOptions): Promise<RegistrationLike> {
    this.registered.push({ url, options });
    return this.refuse ? Promise.reject(new Error('blocked')) : Promise.resolve(this.registration);
  }
  getRegistrations(): Promise<readonly RegistrationLike[]> {
    return Promise.resolve([this.registration]);
  }
  addEventListener(_type: 'controllerchange', listener: () => void): void {
    this.changes.push(listener);
  }
  controllerChanged(): void {
    this.controller = {};
    for (const listener of this.changes) listener();
  }
}

async function setup(options: { controlled?: boolean; enabled?: boolean } = {}) {
  const reports: string[] = [];
  const registration = new FakeRegistration();
  const container = new FakeContainer(registration, options.controlled ?? true);
  const timers: (() => void)[] = [];
  let reloads = 0;
  /** What the page asked the browser to load, in order. */
  const loads: string[] = [];
  const updates = createUpdateController({
    report: (kind, name, code) =>
      reports.push(`${kind}:${name}${code === undefined ? '' : `:${code}`}`),
  });
  const deleted: string[] = [];
  await updates.start({
    container,
    caches: {
      keys: () => Promise.resolve(['fixora-homeowner-static-a', 'other']),
      delete: (name) => {
        deleted.push(name);
        return Promise.resolve(true);
      },
    },
    enabled: options.enabled ?? true,
    reload: () => {
      reloads += 1;
      loads.push('reload');
    },
    stopLoading: () => loads.push('stop'),
    setTimer: (callback) => timers.push(callback),
  });
  return {
    updates,
    registration,
    container,
    reports,
    deleted,
    timers,
    reloads: () => reloads,
    loads,
  };
}

describe('the update controller', () => {
  it('registers /sw.js for the whole origin, bypassing the HTTP cache for update checks (T-UP-1)', async () => {
    const { container } = await setup();
    expect(container.registered).toEqual([
      { url: '/sw.js', options: { scope: '/', updateViaCache: 'none' } },
    ]);
  });

  it('a worker already waiting at the start is looked past at once: it may be the switched-off one (T-UP-15)', async () => {
    const calm = await setup();
    expect(calm.registration.updates).toBe(0);
    for (const failUpdate of [false, true]) {
      const registration = new FakeRegistration();
      registration.waiting = new FakeWorker();
      registration.failUpdate = failUpdate;
      const updates = createUpdateController({ report: () => undefined });
      await updates.start({
        container: new FakeContainer(registration, false),
        caches: undefined,
        enabled: true,
        reload: () => {
          throw new Error('reloaded');
        },
        stopLoading: () => undefined,
      });
      expect(registration.updates).toBe(1);
      // the page had no worker when it loaded: nothing is offered
      expect(updates.getSnapshot().status).toBe('idle');
    }
  });

  it('a first install is not an update: nothing is offered (T-UP-2)', async () => {
    const { updates, registration } = await setup({ controlled: false });
    registration.newBuild();
    expect(updates.getSnapshot().status).toBe('idle');
  });

  it('offers a new build once it waits, and reports it once (T-UP-3)', async () => {
    const { updates, registration, reports } = await setup();
    registration.newBuild();
    expect(updates.getSnapshot().status).toBe('ready');
    expect(updateNoticeFor(updates.getSnapshot())).toBe('ready');
    expect(reports).toEqual(['funnel:pwa_update_available']);
  });

  it('never reloads or activates on its own, whatever happens (T-UP-4)', async () => {
    const { registration, reloads, timers } = await setup();
    const worker = registration.newBuild();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(worker.messages).toEqual([]);
    expect(reloads()).toBe(0);
    expect(timers).toEqual([]);
  });

  it('during a critical workflow offers nothing and refuses to apply; afterwards it applies on the person’s action (T-UP-5, AC-2)', async () => {
    const { updates, registration, container, reloads } = await setup();
    updates.setHeld(true);
    const worker = registration.newBuild();
    expect(updateNoticeFor(updates.getSnapshot())).toBe('none');
    expect(updates.apply()).toBe(false);
    expect(worker.messages).toEqual([]);
    expect(reloads()).toBe(0);
    updates.setHeld(false);
    expect(updateNoticeFor(updates.getSnapshot())).toBe('ready');
    expect(updates.apply()).toBe(true);
    expect(worker.messages).toEqual([{ type: SKIP_WAITING_MESSAGE }]);
    expect(reloads()).toBe(0);
    container.controllerChanged();
    expect(reloads()).toBe(1);
    container.controllerChanged();
    expect(reloads()).toBe(1);
  });

  it('a build activated from another tab is announced, never reloaded (T-UP-6)', async () => {
    const { updates, container, reloads } = await setup();
    container.controllerChanged();
    expect(updates.getSnapshot().status).toBe('updated_elsewhere');
    expect(reloads()).toBe(0);
    updates.setHeld(true);
    expect(updateNoticeFor(updates.getSnapshot())).toBe('none');
    updates.setHeld(false);
    expect(updates.apply()).toBe(true);
    expect(reloads()).toBe(1);
  });

  it('"Not now" hides the offer until a newer build arrives (T-UP-7)', async () => {
    const { updates, registration } = await setup();
    registration.newBuild();
    updates.dismiss();
    expect(updateNoticeFor(updates.getSnapshot())).toBe('none');
    expect(updates.apply()).toBe(true);
  });

  it('re-checks the hold before reloading: moving into a critical workflow after "Update now" defers the reload until it ends (T-UP-8, review m5)', async () => {
    const { updates, registration, container, reloads } = await setup();
    registration.newBuild();
    expect(updates.apply()).toBe(true);
    // the person navigates client-side into capture before the new worker takes over
    updates.setHeld(true);
    expect(updateNoticeFor(updates.getSnapshot())).toBe('applying_held');
    container.controllerChanged();
    expect(reloads()).toBe(0);
    updates.setHeld(true);
    expect(reloads()).toBe(0);
    updates.setHeld(false);
    expect(reloads()).toBe(1);
  });

  it('the bounded-wait fallback reload also waits for the hold to end (T-UP-8b, review m5)', async () => {
    const { updates, registration, timers, reloads } = await setup();
    registration.newBuild();
    updates.apply();
    updates.setHeld(true);
    timers[0]?.();
    expect(reloads()).toBe(0);
    updates.setHeld(false);
    expect(reloads()).toBe(1);
  });

  it('a reload without a waiting worker (updated elsewhere) also respects a hold that starts later', async () => {
    const { updates, container, reloads } = await setup();
    container.controllerChanged();
    updates.setHeld(true);
    expect(updates.apply()).toBe(false);
    updates.setHeld(false);
    expect(updates.apply()).toBe(true);
    expect(reloads()).toBe(1);
  });

  it('reloads after a bounded wait when the new worker never takes over, and reports it (T-UP-9)', async () => {
    const { updates, registration, timers, reloads, reports } = await setup();
    registration.newBuild();
    updates.apply();
    expect(timers).toHaveLength(1);
    timers[0]?.();
    expect(reloads()).toBe(1);
    expect(reports).toContain('error:pwa_update_failed:takeover_timeout');
  });

  it('a takeover that happens while the fallback reload is still loading asks for the reload once more (G-TECH-015-FLAKE-1)', async () => {
    const { updates, registration, container, timers, reloads, reports } = await setup();
    registration.newBuild();
    updates.apply();
    // the takeover stalled: the bounded wait reloads under the old worker
    timers[0]?.();
    expect(reloads()).toBe(1);
    // this page is still here when the new worker takes over: that load hung, so it is asked again
    container.controllerChanged();
    expect(reloads()).toBe(2);
    expect(reports).toContain('error:pwa_update_failed:reload_retried');
    // once only
    container.controllerChanged();
    expect(reloads()).toBe(2);
  });

  it('the reload asked again first cancels the hung one: the browser drops a second identical reload while the first is pending (G-HO-018-FLAKE-2)', async () => {
    const { updates, registration, container, timers, loads } = await setup();
    registration.newBuild();
    updates.apply();
    timers[0]?.();
    expect(loads).toEqual(['reload']);
    container.controllerChanged();
    expect(loads).toEqual(['reload', 'stop', 'reload']);
  });

  it('a hold entered while the first reload hangs defers the reload asked again until it ends (G-HO-018-FLAKE-2)', async () => {
    const { updates, registration, container, timers, loads, reports } = await setup();
    registration.newBuild();
    updates.apply();
    timers[0]?.();
    updates.setHeld(true);
    container.controllerChanged();
    // nothing is cancelled either: that would fail a request the page is sending
    expect(loads).toEqual(['reload']);
    expect(reports).not.toContain('error:pwa_update_failed:reload_retried');
    updates.setHeld(false);
    expect(loads).toEqual(['reload', 'stop', 'reload']);
    expect(reports).toContain('error:pwa_update_failed:reload_retried');
    // once only
    container.controllerChanged();
    updates.setHeld(true);
    updates.setHeld(false);
    expect(loads).toHaveLength(3);
  });

  it('an ordinary takeover reloads without cancelling anything (G-HO-018-FLAKE-2)', async () => {
    const { updates, registration, container, loads } = await setup();
    registration.newBuild();
    updates.apply();
    container.controllerChanged();
    expect(loads).toEqual(['reload']);
  });

  it('a reload after the takeover is never asked again (G-TECH-015-FLAKE-1)', async () => {
    const { updates, registration, container, timers, reloads, reports } = await setup();
    registration.newBuild();
    updates.apply();
    container.controllerChanged();
    expect(reloads()).toBe(1);
    timers[0]?.();
    container.controllerChanged();
    expect(reloads()).toBe(1);
    expect(reports).not.toContain('error:pwa_update_failed:reload_retried');
  });

  it('a reload deferred under a hold before the takeover is not asked again (G-TECH-015-FLAKE-1)', async () => {
    const { updates, registration, container, timers, reloads, reports } = await setup();
    registration.newBuild();
    updates.apply();
    updates.setHeld(true);
    timers[0]?.();
    expect(reloads()).toBe(0);
    container.controllerChanged();
    updates.setHeld(false);
    expect(reloads()).toBe(1);
    expect(reports).not.toContain('error:pwa_update_failed:reload_retried');
  });

  it('reports a refused registration and a failed check without throwing (T-UP-10)', async () => {
    const reports: string[] = [];
    const registration = new FakeRegistration();
    const container = new FakeContainer(registration, true);
    container.refuse = true;
    const updates = createUpdateController({
      report: (kind, name, code) => reports.push(`${kind}:${name}:${String(code)}`),
    });
    await updates.start({
      container,
      caches: undefined,
      enabled: true,
      reload: () => undefined,
      stopLoading: () => undefined,
    });
    expect(reports).toEqual(['error:pwa_registration_failed:register_rejected']);

    const ok = await setup();
    ok.registration.failUpdate = true;
    await ok.updates.check();
    expect(ok.reports).toEqual(['error:pwa_update_failed:update_check_failed']);
  });

  it('a registration that resolves to nothing (workers blocked) is reported, never a crash', async () => {
    const reports: string[] = [];
    const registration = new FakeRegistration();
    const container = new FakeContainer(registration, true);
    container.register = () => Promise.resolve(undefined as unknown as RegistrationLike);
    const updates = createUpdateController({
      report: (kind, name, code) => reports.push(`${kind}:${name}:${String(code)}`),
    });
    await updates.start({
      container,
      caches: undefined,
      enabled: true,
      reload: () => undefined,
      stopLoading: () => undefined,
    });
    expect(reports).toEqual(['error:pwa_registration_failed:no_registration']);
    expect(updates.getSnapshot().status).not.toBe('ready');
  });

  it('a reporter that throws never breaks the flow', async () => {
    const registration = new FakeRegistration();
    const container = new FakeContainer(registration, true);
    const updates = createUpdateController({
      report: () => {
        throw new Error('sink down');
      },
    });
    await updates.start({
      container,
      caches: undefined,
      enabled: true,
      reload: () => undefined,
      stopLoading: () => undefined,
    });
    registration.newBuild();
    expect(updates.getSnapshot().status).toBe('ready');
  });

  it('without service workers it does nothing at all', async () => {
    const updates = createUpdateController({ report: () => undefined });
    await updates.start({
      container: undefined,
      caches: undefined,
      enabled: true,
      reload: () => undefined,
      stopLoading: () => undefined,
    });
    await updates.check();
    expect(updates.apply()).toBe(false);
  });

  it('switched off (the ops fallback): unregisters and deletes only this app’s caches (T-UP-11)', async () => {
    const { container, registration, deleted } = await setup({ enabled: false });
    expect(container.registered).toEqual([]);
    expect(registration.unregistered).toBe(1);
    expect(deleted).toEqual(['fixora-homeowner-static-a']);
  });
});

describe('updateNoticeFor', () => {
  const at = (change: Partial<UpdateSnapshot>): UpdateSnapshot => ({
    status: 'idle',
    held: false,
    dismissed: false,
    ...change,
  });
  it('maps each state, a hold hiding everything but an update the person already asked for', () => {
    expect(updateNoticeFor(at({}))).toBe('none');
    expect(updateNoticeFor(at({ status: 'ready' }))).toBe('ready');
    expect(updateNoticeFor(at({ status: 'ready', held: true }))).toBe('none');
    expect(updateNoticeFor(at({ status: 'updated_elsewhere' }))).toBe('updated_elsewhere');
    expect(updateNoticeFor(at({ status: 'applying' }))).toBe('applying');
    expect(updateNoticeFor(at({ status: 'applying', held: true }))).toBe('applying_held');
  });
});
