/**
 * One visit as an iCalendar file (RFC 5545), made on the device. Pure text: every time is an instant
 * in UTC, so the phone's own calendar shows it in the phone's zone. It carries only what the caller
 * passes; the visit calendar passes no address, name or contact.
 */
export interface CalendarEntry {
  /** Stable for one visit, so importing a newer copy replaces the older one where a calendar allows. */
  readonly uid: string;
  /** Rises with every change of the visit (`SEQUENCE`). */
  readonly sequence: number;
  readonly title: string;
  readonly description: string;
  readonly startsAt: string;
  readonly endsAt: string;
}

const stamp = (ms: number): string =>
  new Date(ms)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '');

/** TEXT values: backslash, comma, semicolon and line breaks escaped, other control characters dropped. */
const text = (value: string): string =>
  value
    .replace(/\r\n?/g, '\n')
    .replace(/[\\,;]/g, (c) => `\\${c}`)
    .replace(/\n/g, '\\n')
    // eslint-disable-next-line no-control-regex -- control characters are what is removed
    .replace(/[\u0000-\u001f\u007f]/g, '');

/** A content line of at most 75 octets, continued on lines that start with a space. */
function fold(line: string): string {
  const bytes = new TextEncoder();
  const out: string[] = [];
  let part = '';
  let size = 0;
  for (const char of line) {
    const width = bytes.encode(char).length;
    if (size + width > (out.length === 0 ? 75 : 74)) {
      out.push(part);
      part = '';
      size = 0;
    }
    part += char;
    size += width;
  }
  return [...out, part].join('\r\n ');
}

/** The file's text; undefined when the window is not two instants in order (then nothing is offered). */
export function calendarFile(entry: CalendarEntry, nowMs: number): string | undefined {
  const from = Date.parse(entry.startsAt);
  const to = Date.parse(entry.endsAt);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return undefined;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Fixora//Visit//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${text(entry.uid)}`,
    `SEQUENCE:${String(entry.sequence)}`,
    `DTSTAMP:${stamp(nowMs)}`,
    `DTSTART:${stamp(from)}`,
    `DTEND:${stamp(to)}`,
    `SUMMARY:${text(entry.title)}`,
    `DESCRIPTION:${text(entry.description)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}
