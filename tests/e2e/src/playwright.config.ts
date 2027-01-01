import { defineConfig, devices } from '@playwright/test';

import { TECHNICIAN_WEB_ORIGIN, WEB_ORIGIN } from './harness/ports.js';
import { webServers } from './harness/servers.js';

/**
 * The homeowner browser suites (FIX-HO-001 D14). One worker: the specs share one API composition
 * and one database. Chromium only in Wave 1 (Client Standard section 34 lists the wider matrix for
 * the release gates). Traces and screenshots on failure stay local or in the CI artefact, never a
 * credential: the fixture token is test material.
 */
export default defineConfig({
  testDir: './specs',
  fullyParallel: false,
  workers: 1,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: process.env.CI === undefined ? 'list' : [['list'], ['github']],
  timeout: 30_000,
  use: {
    baseURL: WEB_ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      // FIX-TECH-001: the technician specs run in their own project against the technician app
      // (FIX-FUL-008: and the Fulfillment specs whose screens are the technician's);
      // FIX-HO-018: the service worker specs run in their own project (below)
      // (FIX-HO-011, FIX-HO-012: and the homeowner's unmocked scope journeys, whose visits need
      // those fixtures)
      // (FIX-HO-013: and the homeowner's card hold on the real server, whose visit needs them)
      // (FIX-CON-009: and the contractor job report's unmocked journey, whose visit needs them too)
      testIgnore: [
        /(tech|ful)-\d+-.*\.spec\.ts$/,
        /ho-01[89]-.*\.spec\.ts$/,
        /ho-01[1-4]-.*-live\.spec\.ts$/,
        // FIX-HO-020: the service screens' accessibility and telemetry journey (its visit needs them)
        /ho-020-.*-live\.spec\.ts$/,
        /con-009-.*-live\.spec\.ts$/,
        // FIX-SVC-008 Part B: the technician's "Fitted to" on the parts screen
        /svc-008-.*\.spec\.ts$/,
        // FIX-VS-007: one job and its money in the four apps (its visits need them)
        /vs-007-.*\.spec\.ts$/,
        // FIX-VS-009: the refused manual action on the Operations screen (its visit needs them)
        /vs-009-.*\.spec\.ts$/,
        // FIX-VS-012: a partner outage beside a visit (its visit needs them)
        /vs-012-.*\.spec\.ts$/,
        // FIX-OPSW-015: the Operations journeys (their jobs need them)
        /opsw-015-.*\.spec\.ts$/,
      ],
      use: {
        ...devices['Desktop Chrome'],
        // FIX-HO-018: the homeowner app registers a service worker. These suites mock API answers
        // with page.route, which a worker must not stand between; the worker never handles an API
        // request anyway (proved by the pwa project), so here it is blocked.
        serviceWorkers: 'block',
        // FIX-HO-005: a fake camera and microphone stream, with the permission prompt answered
        launchOptions: {
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        },
      },
    },
    {
      // FIX-HO-018: the manifest, the service worker, the update flow and the install offer, with
      // service workers allowed; independent of the other projects (run alone with --project pwa)
      // FIX-HO-019: the reads kept on the device and the worker's offline fallback that shows them
      name: 'pwa',
      testMatch: /ho-01[89]-.*\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'], serviceWorkers: 'allow' },
    },
    {
      name: 'technician',
      // FIX-FUL-006: ful-006 activates the fixture scheduling and booking-blocks versions, which the
      // chromium project's fail-closed specs need ABSENT, so it runs here, after chromium
      // FIX-HO-011, FIX-HO-012: the homeowner's unmocked scope journeys run here too (they need
      // `seedVisit`'s fixtures) and open the homeowner app at its own origin
      // FIX-CON-009: the job report's unmocked journey (it opens the contractor app at its own origin)
      testMatch: [
        /(tech|ful)-\d+-.*\.spec\.ts$/,
        /ho-01[1-4]-.*-live\.spec\.ts$/,
        // FIX-HO-020: the service screens' accessibility and telemetry journey (its visit needs them)
        /ho-020-.*-live\.spec\.ts$/,
        /con-009-.*-live\.spec\.ts$/,
        // FIX-SVC-008 Part B: the parts screen's "Fitted to" (unmocked journey and mocked states)
        /svc-008-.*\.spec\.ts$/,
        // FIX-VS-007: one job and its money in the four apps
        /vs-007-.*\.spec\.ts$/,
        // FIX-VS-009: the refused manual action on the real Operations screen
        /vs-009-.*\.spec\.ts$/,
        // FIX-VS-012: the partner page of the real Management app, and an outage beside a visit
        /vs-012-.*\.spec\.ts$/,
        // FIX-OPSW-015: the Operations journeys (their jobs need them)
        /opsw-015-.*\.spec\.ts$/,
      ],
      // FIX-TECH-015: the worker specs run in technician-pwa (below)
      testIgnore: /tech-015-.*-pwa\.spec\.ts$/,
      // tech-003 activates the technician-compliance fixture policy, which vs-003's fail-closed
      // no-policy assertion needs to be ABSENT: chromium (vs-003) always runs first
      dependencies: ['chromium'],
      // FIX-TECH-015: the technician app registers a service worker; these suites mock API answers
      // with page.route, which a worker must not stand between (the technician-pwa project proves
      // the worker never handles an API request), so here it is blocked
      use: {
        ...devices['Desktop Chrome'],
        baseURL: TECHNICIAN_WEB_ORIGIN,
        serviceWorkers: 'block',
      },
    },
    {
      // FIX-TECH-015: the technician manifest, worker, caches and update flow, with service workers
      // allowed and no page.route; after chromium for the same fixture reason as technician
      name: 'technician-pwa',
      testMatch: /tech-015-.*-pwa\.spec\.ts$/,
      dependencies: ['chromium'],
      use: {
        ...devices['Desktop Chrome'],
        baseURL: TECHNICIAN_WEB_ORIGIN,
        serviceWorkers: 'allow',
      },
    },
  ],
  webServer: webServers(),
});
