/**
 * Email alerts for the progress site (see README.md, "Email alerts").
 *
 * The Worker's cron trigger runs every thirty minutes. Each run reads the same GitHub facts as the
 * live panel and emails the owner's recipients when something needs them:
 *
 * - a pull request starts waiting on the owner (labelled `needs-owner` or with a review requested),
 *   and again every 24 hours while it keeps waiting;
 * - nothing has moved for the stall limit (`STALL_AFTER_MS`, four hours), and again every 24 hours
 *   while the stall lasts.
 *
 * Decisions are stateless: each run looks only at the half-hour window that ends at its scheduled
 * time, so every crossing falls into exactly one run and no storage is needed. Everything here is
 * pure; the Worker injects the clock, GitHub client and email binding.
 */
import { REPOSITORY_URL } from './repository.mjs';
import { STALL_AFTER_MS, momentumOf, parseIso, waitingOnOwnerOf } from './live-model.mjs';
import { durationText } from './live-render.mjs';

/** Must match `triggers.crons` in wrangler.jsonc; a test holds the two together. */
export const ALERT_CRON = '*/30 * * * *';
export const ALERT_INTERVAL_MS = 30 * 60 * 1000;
export const REMIND_EVERY_MS = 24 * 60 * 60 * 1000;
export const MAX_RECIPIENTS = 10;
export const SENDER_NAME = 'Fixora progress';

const ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

/**
 * True when an age first reaches `thresholdMs` inside the window, or reaches it again after a
 * whole number of reminder periods.
 */
export function dueInWindow(ageMs, thresholdMs, intervalMs = ALERT_INTERVAL_MS) {
  if (!Number.isFinite(ageMs) || !Number.isFinite(thresholdMs) || ageMs < thresholdMs) return false;
  return (ageMs - thresholdMs) % REMIND_EVERY_MS < intervalMs;
}

/** Parses the sender and the comma- or space-separated recipient list from Worker secrets. */
export function alertConfigOf(env) {
  const from = typeof env?.ALERT_FROM === 'string' ? env.ALERT_FROM.trim() : '';
  const raw = typeof env?.ALERT_TO === 'string' ? env.ALERT_TO : '';
  const to = [
    ...new Set(
      raw
        .split(/[\s,;]+/)
        .map((address) => address.trim())
        .filter(Boolean),
    ),
  ];
  if (!env?.ALERT_EMAIL || typeof env.ALERT_EMAIL.send !== 'function') {
    return { error: 'ALERT_BINDING_MISSING' };
  }
  if (from === '' || to.length === 0) return { error: 'ALERT_NOT_CONFIGURED' };
  if (!ADDRESS.test(from) || !to.every((address) => ADDRESS.test(address))) {
    return { error: 'ALERT_ADDRESS_INVALID' };
  }
  if (to.length > MAX_RECIPIENTS) return { error: 'ALERT_TOO_MANY_RECIPIENTS' };
  return { error: null, from, to };
}

/** What is due at the run scheduled for `scheduledMs`. */
export function decideAlert(snapshot, { scheduledMs, stallAfterMs = STALL_AFTER_MS }) {
  const waiting = waitingOnOwnerOf(snapshot);
  const momentum = momentumOf(snapshot, scheduledMs, stallAfterMs);
  if (waiting.error && momentum.error) return { error: waiting.error, due: false };
  const items = waiting.items.map((item) => {
    const createdMs = parseIso(item.createdIso);
    const ageMs = createdMs === null ? null : scheduledMs - createdMs;
    return { ...item, ageMs, isNew: ageMs !== null && ageMs >= 0 && ageMs < ALERT_INTERVAL_MS };
  });
  const dueItems = items.filter((item) => dueInWindow(item.ageMs, 0));
  const stallDue =
    !momentum.error &&
    Number.isFinite(momentum.thresholdMs) &&
    momentum.latest !== null &&
    dueInWindow(momentum.idleMs, momentum.thresholdMs);
  return {
    error: null,
    due: dueItems.length > 0 || stallDue,
    items,
    dueItems,
    waitingError: waiting.error,
    momentum,
    stallDue,
  };
}

function utcStamp(ms) {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function ageText(ms) {
  if (!Number.isFinite(ms) || ms < 60_000) return 'just now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days`;
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Subject and plain-text body. The subject is built only from fixed words and numbers. */
export function composeAlert(decision, { scheduledMs }) {
  const limit = durationText(decision.momentum?.thresholdMs);
  const parts = [];
  if (decision.dueItems.length > 0) {
    parts.push(`${plural(decision.items.length, 'item')} waiting on you`);
  }
  if (decision.stallDue) parts.push(`no activity for ${limit}`);
  const subject = `Fixora: ${parts.join(', ')}`;

  const lines = [`Fixora progress alert, ${utcStamp(scheduledMs)}`, ''];
  if (decision.waitingError) {
    lines.push(`Waiting on you: could not be read from GitHub (${decision.waitingError}).`);
  } else if (decision.items.length === 0) {
    lines.push('Waiting on you: nothing.');
  } else {
    lines.push(`Waiting on you (${decision.items.length}, oldest first):`);
    for (const item of decision.items) {
      const marker = item.isNew ? 'NEW ' : '';
      const id = item.requirementId && !item.title.includes(item.requirementId);
      lines.push(
        `- ${marker}#${item.number} ${id ? `${item.requirementId} ` : ''}${item.title}${item.draft ? ' (draft)' : ''}`,
        `  ${item.reasons.join('; ')}; waiting ${ageText(item.ageMs)}`,
        `  ${item.url ?? `${REPOSITORY_URL}/pulls`}`,
      );
    }
  }
  lines.push('');
  const momentum = decision.momentum;
  if (!momentum || momentum.error) {
    lines.push(`Momentum: could not be read from GitHub (${momentum?.error ?? 'unknown'}).`);
  } else if (!momentum.latest) {
    lines.push('Momentum: no recent activity returned by GitHub.');
  } else {
    const verdict = momentum.stalled
      ? `STALLED, longer than the ${limit} limit`
      : `within the ${limit} limit`;
    lines.push(
      `Momentum: last activity ${ageText(momentum.idleMs)} ago, ${verdict}.`,
      `  Latest: ${momentum.latest.text}.`,
    );
  }
  lines.push(
    '',
    'Sent by the progress site Worker, which checks GitHub every 30 minutes and writes only when',
    'something starts waiting on you or work stalls, with a reminder every 24 hours while it lasts.',
    'The progress report on main remains the authoritative record.',
  );
  return { subject, text: lines.join('\r\n') };
}

/** RFC 5322 plain-text message for one recipient. Header values are ASCII by construction. */
export function rawMessage({ from, to, subject, text, scheduledMs, index }) {
  const domain = from.split('@')[1];
  return [
    `From: ${SENDER_NAME} <${from}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Date: ${new Date(scheduledMs).toUTCString()}`,
    `Message-ID: <fixora-alert-${scheduledMs}-${index}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
    '',
  ].join('\r\n');
}

/**
 * One cron run. Returns a result code and never throws: `ALERT_SENT`, `ALERT_NOTHING_DUE`, a
 * configuration code, a `LIVE_*` GitHub code or `ALERT_SEND_FAILED`.
 */
export async function runAlerts({ env, scheduledMs, loadSnapshot, EmailMessage }) {
  try {
    const config = alertConfigOf(env);
    if (config.error) return { code: config.error, sent: 0 };
    const token = env.GITHUB_TOKEN;
    if (typeof token !== 'string' || token.trim() === '') {
      return { code: 'LIVE_TOKEN_MISSING', sent: 0 };
    }
    const snapshot = await loadSnapshot(token);
    const decision = decideAlert(snapshot, { scheduledMs });
    if (decision.error) return { code: decision.error, sent: 0 };
    if (!decision.due) return { code: 'ALERT_NOTHING_DUE', sent: 0 };
    const { subject, text } = composeAlert(decision, { scheduledMs });
    let sent = 0;
    for (const [index, to] of config.to.entries()) {
      const raw = rawMessage({ from: config.from, to, subject, text, scheduledMs, index });
      try {
        await env.ALERT_EMAIL.send(new EmailMessage(config.from, to, raw));
        sent += 1;
      } catch {
        // One undeliverable recipient (for example, not yet verified) must not stop the others.
      }
    }
    return { code: sent === config.to.length ? 'ALERT_SENT' : 'ALERT_SEND_FAILED', sent };
  } catch {
    return { code: 'ALERT_INTERNAL', sent: 0 };
  }
}
