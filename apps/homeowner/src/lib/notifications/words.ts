import type { InboxItem } from './read';

/**
 * What a notice says in the signed-in inbox while its template holds only the neutral text (plan
 * FIX-HO-017 D-4 as amended 2026-12-29). OD-W7-13 stands: a template, and so every text that can
 * leave the app, stays free of content. These words name only the kind of notice the server sent,
 * and what "Open" leads to: never a name, an address, an amount, a time or a finding. They tell what
 * happened then; the record's own page says how it stands now.
 * As soon as a template says something of its own, its words are shown instead of these.
 */
interface Words {
  readonly heading: string;
  readonly body: string;
}

const NEUTRAL_SUBJECT = 'An update from Fixora';
const NEUTRAL_BODY = 'You have an update in Fixora.';

/** The kinds of the catalogue (OD-W7-18 option A); any other kind shows the server's words only. */
const KIND_WORDS: Readonly<Record<string, Words>> = Object.freeze({
  DIAGNOSTIC_RESULT_READY: {
    heading: 'Your diagnosis result is ready',
    body: 'Press Open to go to your diagnosis and read the result.',
  },
  TECHNICIAN_ASSIGNED: {
    heading: 'A technician was assigned to your request',
    body: 'Press Open to see your request and what happens next.',
  },
  APPOINTMENT_SCHEDULED: {
    heading: 'A time was set for your visit',
    body: 'Press Open to see the day and time.',
  },
  SCOPE_CHANGE_REQUESTED: {
    heading: 'Your technician asked to change the work',
    body: 'Press Open to see the change and whether it still waits for an answer.',
  },
  WORK_COMPLETED: {
    heading: 'Your technician recorded the work as complete',
    body: 'Press Open to see what was done.',
  },
  REQUEST_CLOSED_BEFORE_WORK: {
    heading: 'Fixora closed your request',
    body: 'Press Open to see your request.',
  },
  PRIVACY_EXPORT_READY: {
    heading: 'The copy of your data is ready',
    body: 'Press Open to go to the Privacy page and download it.',
  },
});

/** The heading (null: the template has none) and text shown for a notice. */
export function noticeText(item: Pick<InboxItem, 'kind' | 'subject' | 'body'>): {
  readonly heading: string | null;
  readonly body: string;
} {
  const subject = item.subject === '' ? null : item.subject;
  const words = Object.hasOwn(KIND_WORDS, item.kind) ? KIND_WORDS[item.kind] : undefined;
  if (words === undefined || item.body.trim() !== NEUTRAL_BODY)
    return { heading: subject, body: item.body };
  return {
    heading: subject === null || subject.trim() === NEUTRAL_SUBJECT ? words.heading : subject,
    body: words.body,
  };
}
