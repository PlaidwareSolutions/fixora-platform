import { tradeName } from '../services/words';
import type { CalendarVisit } from './days';

/**
 * One visit as a calendar file (RFC 5545), made on the device from what the page already shows: no
 * request is sent and nothing is stored. The arrival window is the event, and the text says that the
 * copy does not follow a change. It carries no alarm: the person's calendar app has its own.
 */
const escaped = (text: string): string =>
  text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');

const stamp = (at: Date): string => at.toISOString().replace(/[-:]|\.\d{3}/g, '');

/** A line of at most 75 octets; the rest continues on lines that start with a space. */
function folded(line: string): string {
  const out: string[] = [];
  let current = '';
  let size = 0;
  for (const char of line) {
    const bytes = new TextEncoder().encode(char).length;
    if (size + bytes > 74) {
      out.push(current);
      current = '';
      size = 1;
    }
    current += char;
    size += bytes;
  }
  return [...out, current].join('\r\n ');
}

export function calendarFile(visit: CalendarVisit, now: Date): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Fixora//Homeowner//EN',
    'BEGIN:VEVENT',
    `UID:${visit.requestId}@fixora`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(new Date(visit.window.startsAt))}`,
    `DTEND:${stamp(new Date(visit.window.endsAt))}`,
    `SUMMARY:${escaped(`Fixora visit: ${tradeName(visit.row.tradeCode)}`)}`,
    `LOCATION:${escaped(visit.row.home.address)}`,
    `DESCRIPTION:${escaped('This is the arrival window. This copy does not change by itself: look in Fixora for the current time.')}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .map(folded)
    .join('\r\n');
}

export const calendarFileName = (visit: CalendarVisit): string => `fixora-visit-${visit.day}.ics`;
