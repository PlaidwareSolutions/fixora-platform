/**
 * Tests for the email alerts: the stateless half-hour windows fire exactly once per crossing and
 * once per 24-hour reminder, configuration problems become codes, messages carry only escaped-safe
 * plain text and repository links, and one failing recipient never stops the others.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { FIXTURE_TOKEN, fakeGitHub, fixturePayloads } from '../test-support/github-fixture.mjs';
import {
  ALERT_INTERVAL_MS,
  MAX_RECIPIENTS,
  REMIND_EVERY_MS,
  alertConfigOf,
  composeAlert,
  decideAlert,
  dueInWindow,
  rawMessage,
  runAlerts,
} from './alerts.mjs';
import { createGitHubClient, fetchLiveSnapshot } from './live-github.mjs';
import { REPOSITORY_URL } from './repository.mjs';
import { createScheduledHandler } from './worker.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (iso) => Date.parse(iso);
// Built at runtime so the tracked file holds no literal mail address.
const address = (local) => [local, 'alerts.example.org'].join('@');
const FROM = address('progress');
const TO = [address('owner'), address('cofounder')];

async function snapshotWith(fetchOptions = {}) {
  const github = fakeGitHub({ payloads: fixturePayloads(), ...fetchOptions });
  const client = createGitHubClient({ fetchImpl: github.fetchImpl, token: FIXTURE_TOKEN });
  return { snapshot: await fetchLiveSnapshot(client, { maxPullDetails: 0 }), github };
}

/** Stands in for the runtime EmailMessage class, which is constructed with `new`. */
function FakeEmailMessage(from, to, raw) {
  Object.assign(this, { from, to, raw });
}

function fakeBinding({ failFor = [] } = {}) {
  const sent = [];
  return {
    sent,
    send: async (message) => {
      if (failFor.includes(message.to)) throw new Error('destination address not verified');
      sent.push(message);
    },
  };
}

function envWith(overrides = {}) {
  return {
    GITHUB_TOKEN: FIXTURE_TOKEN,
    ALERT_FROM: FROM,
    ALERT_TO: TO.join(', '),
    ALERT_EMAIL: fakeBinding(),
    ...overrides,
  };
}

describe('dueInWindow', () => {
  test('fires once when the threshold is crossed and once per reminder period', () => {
    assert.equal(dueInWindow(4 * HOUR - 1, 4 * HOUR), false);
    assert.equal(dueInWindow(4 * HOUR, 4 * HOUR), true);
    assert.equal(dueInWindow(4 * HOUR + ALERT_INTERVAL_MS - 1, 4 * HOUR), true);
    assert.equal(dueInWindow(4 * HOUR + ALERT_INTERVAL_MS, 4 * HOUR), false);
    assert.equal(dueInWindow(4 * HOUR + REMIND_EVERY_MS + 5 * MIN, 4 * HOUR), true);
    assert.equal(dueInWindow(-1, 0), false);
    assert.equal(dueInWindow(null, 0), false);
    assert.equal(dueInWindow(10, null), false);
  });

  test('consecutive half-hour runs see each crossing exactly once', () => {
    const crossingMs = 4 * HOUR + 7 * MIN;
    let hits = 0;
    for (let run = 0; run < 2 * 48; run += 1) {
      if (dueInWindow(run * ALERT_INTERVAL_MS - (crossingMs - 4 * HOUR), 4 * HOUR)) hits += 1;
    }
    assert.equal(hits, 2, 'the crossing plus one reminder in 48 hours');
  });
});

describe('alertConfigOf', () => {
  test('parses the sender and a comma or space separated recipient list', () => {
    const config = alertConfigOf(
      envWith({ ALERT_TO: ` ${TO[0]},${TO[1]}  ${TO[0]}; ${address('third')}` }),
    );
    assert.equal(config.error, null);
    assert.equal(config.from, FROM);
    assert.deepEqual(config.to, [...TO, address('third')]);
  });

  test('turns every configuration problem into a code', () => {
    assert.equal(alertConfigOf(envWith({ ALERT_EMAIL: undefined })).error, 'ALERT_BINDING_MISSING');
    assert.equal(alertConfigOf(envWith({ ALERT_FROM: '' })).error, 'ALERT_NOT_CONFIGURED');
    assert.equal(alertConfigOf(envWith({ ALERT_TO: ' , ' })).error, 'ALERT_NOT_CONFIGURED');
    assert.equal(
      alertConfigOf(envWith({ ALERT_TO: 'not-an-address' })).error,
      'ALERT_ADDRESS_INVALID',
    );
    assert.equal(
      alertConfigOf(envWith({ ALERT_FROM: `Evil\r\nBcc: ${FROM}` })).error,
      'ALERT_ADDRESS_INVALID',
    );
    const many = Array.from({ length: MAX_RECIPIENTS + 1 }, (_, i) => address(`r${i}`)).join(',');
    assert.equal(alertConfigOf(envWith({ ALERT_TO: many })).error, 'ALERT_TOO_MANY_RECIPIENTS');
  });
});

describe('decideAlert', () => {
  test('a pull request that starts waiting is due in the run that follows it', async () => {
    const { snapshot } = await snapshotWith();
    // #77 (review requested) was opened at 16:40.
    const decision = decideAlert(snapshot, { scheduledMs: at('2026-10-31T17:00:00Z') });
    assert.equal(decision.due, true);
    assert.deepEqual(
      decision.dueItems.map((item) => item.number),
      [77],
    );
    assert.equal(decision.items.find((item) => item.number === 77).isNew, true);
    assert.equal(decision.stallDue, false);
  });

  test('nothing is due between crossings', async () => {
    const { snapshot } = await snapshotWith();
    const decision = decideAlert(snapshot, { scheduledMs: at('2026-10-31T18:00:00Z') });
    assert.equal(decision.due, false);
    assert.equal(decision.items.length, 2, 'both items are still listed');
  });

  test('a waiting item is reminded every 24 hours', async () => {
    const { snapshot } = await snapshotWith();
    // #74 (labelled needs-owner) was opened at 12:00 the day before.
    const decision = decideAlert(snapshot, { scheduledMs: at('2026-11-01T12:30:00Z') - 1 });
    assert.deepEqual(
      decision.dueItems.map((item) => item.number),
      [74],
    );
    assert.equal(decision.items.find((item) => item.number === 74).isNew, false);
  });

  test('a stall is due once after four quiet hours and again a day later', async () => {
    const { snapshot } = await snapshotWith();
    // The newest activity in the fixture is 17:56.
    const first = decideAlert(snapshot, { scheduledMs: at('2026-10-31T22:00:00Z') });
    assert.equal(first.stallDue, true);
    assert.equal(first.due, true);
    assert.equal(first.momentum.stalled, true);
    const later = decideAlert(snapshot, { scheduledMs: at('2026-10-31T22:30:00Z') });
    assert.equal(later.stallDue, false);
    assert.equal(later.due, false);
    const reminder = decideAlert(snapshot, { scheduledMs: at('2026-11-01T22:00:00Z') });
    assert.equal(reminder.stallDue, true);
  });

  test('a stall without a threshold or without data is never due', async () => {
    const { snapshot } = await snapshotWith();
    const decision = decideAlert(snapshot, {
      scheduledMs: at('2026-10-31T22:00:00Z'),
      stallAfterMs: null,
    });
    assert.equal(decision.stallDue, false);
    const empty = decideAlert(
      { commits: { data: [] }, openPulls: { data: [] }, closedPulls: { data: [] } },
      { scheduledMs: at('2026-10-31T22:00:00Z') },
    );
    assert.equal(empty.due, false);
  });

  test('GitHub failing everywhere is an error, not a silent all-clear', async () => {
    const { snapshot } = await snapshotWith({ fail: { '*': { status: 500 } } });
    const decision = decideAlert(snapshot, { scheduledMs: at('2026-10-31T22:00:00Z') });
    assert.deepEqual(decision, { error: 'LIVE_GITHUB_HTTP_500', due: false });
  });
});

describe('composeAlert and rawMessage', () => {
  test('lists every waiting item with its repository link and states the momentum', async () => {
    const { snapshot } = await snapshotWith();
    const scheduledMs = at('2026-10-31T22:00:00Z');
    const { subject, text } = composeAlert(decideAlert(snapshot, { scheduledMs }), {
      scheduledMs,
    });
    assert.equal(subject, 'Fixora: no activity for 4 hours');
    assert.ok(text.startsWith('Fixora progress alert, 2026-10-31 22:00 UTC'));
    assert.ok(text.includes('Waiting on you (2, oldest first):'));
    assert.ok(text.includes(`${REPOSITORY_URL}/pull/74`));
    assert.ok(text.includes(`${REPOSITORY_URL}/pull/77`));
    assert.ok(text.includes('labelled needs-owner; waiting 10 h 0 min'));
    assert.ok(text.includes('review requested from fixture-owner'));
    assert.ok(text.includes('Momentum: last activity 4 h 4 min ago, STALLED'));
    assert.ok(!/https?:\/\/(?!github\.com\/PlaidwareSolutions\/fixora-platform\/)/.test(text));
  });

  test('names new waiting items in the subject and marks them', async () => {
    const { snapshot } = await snapshotWith();
    const scheduledMs = at('2026-10-31T17:00:00Z');
    const { subject, text } = composeAlert(decideAlert(snapshot, { scheduledMs }), {
      scheduledMs,
    });
    assert.equal(subject, 'Fixora: 2 items waiting on you');
    assert.ok(text.includes('- NEW #77 FIX-DATA-005 Redis'));
    assert.ok(text.includes('within the 4 hours limit'));
  });

  test('builds a plain-text message whose headers cannot be injected', () => {
    const raw = rawMessage({
      from: FROM,
      to: TO[0],
      subject: 'Fixora: 1 item waiting on you',
      text: 'line one\r\nline two',
      scheduledMs: at('2026-10-31T22:00:00Z'),
      index: 1,
    });
    const [head, body] = raw.split('\r\n\r\n');
    assert.deepEqual(
      head.split('\r\n').map((line) => line.split(':')[0]),
      [
        'From',
        'To',
        'Subject',
        'Date',
        'Message-ID',
        'MIME-Version',
        'Content-Type',
        'Content-Transfer-Encoding',
      ],
    );
    assert.ok(head.includes(`From: Fixora progress <${FROM}>`));
    assert.ok(head.includes(`Message-ID: <fixora-alert-${at('2026-10-31T22:00:00Z')}-1@`));
    assert.ok(body.startsWith('line one'));
  });
});

describe('runAlerts', () => {
  const loadSnapshot = async () => (await snapshotWith()).snapshot;

  test('sends one message per recipient when something is due', async () => {
    const env = envWith();
    const result = await runAlerts({
      env,
      scheduledMs: at('2026-10-31T22:00:00Z'),
      loadSnapshot,
      EmailMessage: FakeEmailMessage,
    });
    assert.deepEqual(result, { code: 'ALERT_SENT', sent: 2 });
    assert.deepEqual(
      env.ALERT_EMAIL.sent.map((message) => message.to),
      TO,
    );
    for (const message of env.ALERT_EMAIL.sent) {
      assert.equal(message.from, FROM);
      assert.ok(message.raw.includes(`To: <${message.to}>`));
      assert.ok(!message.raw.includes(FIXTURE_TOKEN));
    }
  });

  test('one undeliverable recipient does not stop the others', async () => {
    const env = envWith({ ALERT_EMAIL: fakeBinding({ failFor: [TO[0]] }) });
    const result = await runAlerts({
      env,
      scheduledMs: at('2026-10-31T22:00:00Z'),
      loadSnapshot,
      EmailMessage: FakeEmailMessage,
    });
    assert.deepEqual(result, { code: 'ALERT_SEND_FAILED', sent: 1 });
    assert.deepEqual(
      env.ALERT_EMAIL.sent.map((message) => message.to),
      [TO[1]],
    );
  });

  test('sends nothing when nothing is due', async () => {
    const env = envWith();
    const result = await runAlerts({
      env,
      scheduledMs: at('2026-10-31T18:00:00Z'),
      loadSnapshot,
      EmailMessage: FakeEmailMessage,
    });
    assert.deepEqual(result, { code: 'ALERT_NOTHING_DUE', sent: 0 });
    assert.equal(env.ALERT_EMAIL.sent.length, 0);
  });

  test('reports configuration, token and GitHub problems as codes without reading GitHub', async () => {
    let reads = 0;
    const counting = async () => {
      reads += 1;
      return (await snapshotWith()).snapshot;
    };
    const run = (env) =>
      runAlerts({
        env,
        scheduledMs: at('2026-10-31T22:00:00Z'),
        loadSnapshot: counting,
        EmailMessage: FakeEmailMessage,
      });
    assert.equal((await run(envWith({ ALERT_TO: '' }))).code, 'ALERT_NOT_CONFIGURED');
    assert.equal((await run(envWith({ GITHUB_TOKEN: ' ' }))).code, 'LIVE_TOKEN_MISSING');
    assert.equal(reads, 0);
    const failing = await runAlerts({
      env: envWith(),
      scheduledMs: at('2026-10-31T22:00:00Z'),
      loadSnapshot: async () => (await snapshotWith({ fail: { '*': { status: 403 } } })).snapshot,
      EmailMessage: FakeEmailMessage,
    });
    assert.equal(failing.code, 'LIVE_GITHUB_HTTP_403');
    const throwing = await runAlerts({
      env: envWith(),
      scheduledMs: at('2026-10-31T22:00:00Z'),
      loadSnapshot: async () => {
        throw new Error('boom');
      },
      EmailMessage: FakeEmailMessage,
    });
    assert.deepEqual(throwing, { code: 'ALERT_INTERNAL', sent: 0 });
  });
});

describe('the scheduled entry', () => {
  test('reads GitHub with list calls only, sends, and logs one code', async () => {
    const github = fakeGitHub({ payloads: fixturePayloads() });
    const logs = [];
    const scheduled = createScheduledHandler({
      fetchImpl: github.fetchImpl,
      loadEmailMessage: async () => FakeEmailMessage,
      log: (line) => logs.push(line),
    });
    const env = envWith();
    const result = await scheduled({ scheduledTime: at('2026-10-31T22:00:00Z') }, env);
    assert.deepEqual(result, { code: 'ALERT_SENT', sent: 2 });
    assert.deepEqual(logs, ['progress-site alerts: ALERT_SENT (sent 2)']);
    assert.equal(github.calls.length, 4, 'commits, open and closed pull requests, workflow runs');
    assert.ok(github.calls.every((call) => !call.url.includes('/compare/')));
  });

  test('a missing runtime email class becomes ALERT_INTERNAL', async () => {
    const logs = [];
    const scheduled = createScheduledHandler({
      fetchImpl: fakeGitHub().fetchImpl,
      loadEmailMessage: async () => {
        throw new Error('no cloudflare:email');
      },
      log: (line) => logs.push(line),
    });
    const result = await scheduled({ scheduledTime: at('2026-10-31T22:00:00Z') }, envWith());
    assert.deepEqual(result, { code: 'ALERT_INTERNAL', sent: 0 });
    assert.equal(logs.length, 1);
  });

  test('requires its injected dependencies', () => {
    assert.throws(() => createScheduledHandler({}), TypeError);
    assert.throws(() => createScheduledHandler({ fetchImpl: () => null }), TypeError);
  });
});
