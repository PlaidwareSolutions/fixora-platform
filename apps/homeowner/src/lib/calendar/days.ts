import type { PropertyResponse } from '@fixora/api-client';

import type { ArrivalWindow } from '../tracking/appointment-view';
import type { RequestRow, ServicesView } from '../services/load';

/**
 * The days of the calendar page. A day is written `YYYY-MM-DD`; a visit belongs to the day its
 * arrival window starts on in the zone the server names for it (else the device's own zone, as the
 * page then names the time). No zone is written here.
 */
export type Day = string;

export interface CalendarVisit {
  readonly requestId: string;
  readonly row: RequestRow;
  readonly window: ArrivalWindow;
  readonly zone: string | undefined;
  readonly day: Day;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function dayOf(at: Date, zone?: string): Day {
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(zone === undefined ? {} : { timeZone: zone }),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: string) => parts.find((one) => one.type === type)?.value ?? '';
  return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
}

/** The day as an instant that formats as itself in UTC, or undefined when it is no real day. */
function utc(day: Day): Date | undefined {
  if (!DAY.test(day)) return undefined;
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(day) ? at : undefined;
}

export const isDay = (value: string): boolean => utc(value) !== undefined;

/** How far from today a typed date may lie: a year half typed (`0202`) is a real day, but not meant. */
const YEARS_AROUND = 10;

export const isNearDay = (value: string, today: Day): boolean =>
  isDay(value) && Math.abs(Number(value.slice(0, 4)) - Number(today.slice(0, 4))) <= YEARS_AROUND;

/**
 * The zone "today" is read in: the first home still in use whose zone the server knows. An archived
 * home says nothing about where the person lives now; with no such home the device's own zone is used.
 */
export const todayZone = (
  properties: readonly {
    readonly status: PropertyResponse['status'];
    readonly geography: Pick<PropertyResponse['geography'], 'time_zone'>;
  }[],
): string | undefined =>
  properties.find((one) => one.status !== 'ARCHIVED' && one.geography.time_zone !== null)?.geography
    .time_zone ?? undefined;

export function addDays(day: Day, count: number): Day {
  const at = utc(day);
  if (at === undefined) return day;
  at.setUTCDate(at.getUTCDate() + count);
  return at.toISOString().slice(0, 10);
}

/** The seven days of a day's week, Monday first. */
export function weekOf(day: Day): readonly Day[] {
  const weekday = ((utc(day)?.getUTCDay() ?? 1) + 6) % 7;
  return Array.from({ length: 7 }, (_, index) => addDays(day, index - weekday));
}

export function dayText(day: Day, options: Intl.DateTimeFormatOptions): string {
  const at = utc(day);
  return at === undefined
    ? ''
    : new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(at);
}

const SHOWN: ReadonlySet<string> = new Set(['scheduled', 'enroute', 'arrived']);

/** The visits the server has placed in an arrival window, earliest first. */
export function calendarVisits(view: Pick<ServicesView, 'open'>): readonly CalendarVisit[] {
  return view.open
    .flatMap((row): CalendarVisit[] => {
      if (row.kind !== 'request' || row.window === undefined) return [];
      if (row.visit === undefined || !SHOWN.has(row.visit)) return [];
      const zone = row.windowZone;
      const day = dayOf(new Date(row.window.startsAt), zone);
      return [{ requestId: row.requestId, row, window: row.window, zone, day }];
    })
    .sort((a, b) => Date.parse(a.window.startsAt) - Date.parse(b.window.startsAt));
}

/** The day the page opens on: the first visit from today on, else today. */
export const firstDay = (visits: readonly CalendarVisit[], today: Day): Day =>
  visits.find((visit) => visit.day >= today)?.day ?? today;

/** The next day after this one that holds a visit. */
export const nextVisitDay = (visits: readonly CalendarVisit[], day: Day): Day | undefined =>
  visits.find((visit) => visit.day > day)?.day;
