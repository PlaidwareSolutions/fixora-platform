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

/** Telegram Bot API host; the only non-GitHub host the alerts ever call. */
export const TELEGRAM_API = 'https://api.telegram.org';
export const TELEGRAM_TEXT_LIMIT = 4000;
export const TELEGRAM_TIMEOUT_MS = 5000;
const TELEGRAM_TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/;
const TELEGRAM_CHAT = /^(?:-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;

const secretText = (value) => (typeof value === 'string' ? value.trim() : '');
const listOf = (value) => [
  ...new Set(
    secretText(value)
      .split(/[\s,;]+/)
      .filter(Boolean),
  ),
];

/** Parses the Telegram bot token and chat list; both secrets unset means the channel is off. */
export function telegramConfigOf(env) {
  const token = secretText(env?.TELEGRAM_BOT_TOKEN);
  const chats = listOf(env?.TELEGRAM_CHAT_IDS);
  if (token === '' || chats.length === 0) return { error: 'TELEGRAM_NOT_CONFIGURED' };
  if (!TELEGRAM_TOKEN.test(token)) return { error: 'TELEGRAM_TOKEN_INVALID' };
  if (!chats.every((chat) => TELEGRAM_CHAT.test(chat))) return { error: 'TELEGRAM_CHAT_INVALID' };
  if (chats.length > MAX_RECIPIENTS) return { error: 'ALERT_TOO_MANY_RECIPIENTS' };
  return { error: null, token, chats };
}

/** The Telegram text: the subject, then the email body, plain text and within Telegram's limit. */
export function telegramText({ subject, text }) {
  const full = `${subject}\n\n${text.replaceAll('\r\n', '\n')}`;
  return full.length > TELEGRAM_TEXT_LIMIT ? `${full.slice(0, TELEGRAM_TEXT_LIMIT - 1)}…` : full;
}

const emailIsOn = (env) => secretText(env?.ALERT_FROM) !== '' || secretText(env?.ALERT_TO) !== '';
const telegramIsOn = (env) =>
  secretText(env?.TELEGRAM_BOT_TOKEN) !== '' || secretText(env?.TELEGRAM_CHAT_IDS) !== '';

async function sendEmails({ env, config, subject, text, scheduledMs, EmailMessage }) {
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
}

async function sendTelegram({ config, message, fetchImpl }) {
  let sent = 0;
  let failure = null;
  for (const chat of config.chats) {
    try {
      const response = await fetchImpl(`${TELEGRAM_API}/bot${config.token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: message, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
      });
      if (response.ok) sent += 1;
      else failure ??= `TELEGRAM_HTTP_${response.status}`;
    } catch {
      // Network failure or timeout for one chat must not stop the others.
      failure ??= 'TELEGRAM_NETWORK';
    }
  }
  return { code: sent === config.chats.length ? 'ALERT_SENT' : failure, sent };
}

/**
 * One cron run. Never throws. Returns an overall `code` (`ALERT_SENT`, `ALERT_NOTHING_DUE`,
 * `ALERT_SEND_FAILED`, a configuration code, a `LIVE_*` GitHub code or `ALERT_INTERNAL`), the
 * total `sent`, and the per-channel result for `email` and `telegram`. A channel whose secrets are
 * all unset is `off`; a misconfigured channel never stops the other one.
 */
export async function runAlerts({ env, scheduledMs, loadSnapshot, EmailMessage, fetchImpl }) {
  const off = { code: 'off', sent: 0 };
  const result = (code, email = off, telegram = off) => ({
    code,
    sent: email.sent + telegram.sent,
    email,
    telegram,
  });
  try {
    const email = emailIsOn(env) ? alertConfigOf(env) : null;
    const telegram = telegramIsOn(env) ? telegramConfigOf(env) : null;
    const emailState = email ? (email.error ? { code: email.error, sent: 0 } : null) : off;
    const telegramState = telegram
      ? telegram.error
        ? { code: telegram.error, sent: 0 }
        : null
      : off;
    if (!email && !telegram) return result('ALERT_NOT_CONFIGURED');
    const usable = [email, telegram].filter((config) => config && !config.error);
    if (usable.length === 0) {
      return result(
        (emailState.code !== 'off' ? emailState : telegramState).code,
        emailState,
        telegramState,
      );
    }
    const token = env.GITHUB_TOKEN;
    if (typeof token !== 'string' || token.trim() === '') {
      return result('LIVE_TOKEN_MISSING', emailState ?? off, telegramState ?? off);
    }
    const snapshot = await loadSnapshot(token);
    const decision = decideAlert(snapshot, { scheduledMs });
    const idle = (state, code) => state ?? { code, sent: 0 };
    if (decision.error) {
      return result(
        decision.error,
        idle(emailState, decision.error),
        idle(telegramState, decision.error),
      );
    }
    if (!decision.due) {
      return result(
        'ALERT_NOTHING_DUE',
        idle(emailState, 'ALERT_NOTHING_DUE'),
        idle(telegramState, 'ALERT_NOTHING_DUE'),
      );
    }
    const composed = composeAlert(decision, { scheduledMs });
    const emailResult =
      emailState ??
      (await sendEmails({ env, config: email, ...composed, scheduledMs, EmailMessage }));
    const telegramResult =
      telegramState ??
      (await sendTelegram({ config: telegram, message: telegramText(composed), fetchImpl }));
    const ok = [emailResult, telegramResult].every(
      (state) => state.code === 'off' || state.code === 'ALERT_SENT',
    );
    return result(ok ? 'ALERT_SENT' : 'ALERT_SEND_FAILED', emailResult, telegramResult);
  } catch {
    return result('ALERT_INTERNAL');
  }
}
