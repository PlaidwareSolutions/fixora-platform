'use client';

import { startsByDay } from '../lib/visit-time';
import { type Zone, clockIn, dayIn } from '../lib/zoned-time';

/**
 * The phone design's times: the days as large buttons, then the starts of the chosen day. Only starts
 * the caller offers are drawn. The earliest of them all is marked as such, a fact about this list and
 * not advice about the job.
 */
export function TimeChoices({
  starts,
  zone,
  day,
  start,
  onDay,
  onStart,
}: {
  /** Earliest first. */
  readonly starts: readonly number[];
  readonly zone: Zone;
  /** The chosen local day (`YYYY-MM-DD`), or empty. */
  readonly day: string;
  /** The chosen start as an ISO instant, or empty. */
  readonly start: string;
  readonly onDay: (day: string) => void;
  readonly onStart: (start: string) => void;
}) {
  const days = startsByDay(starts, zone);
  const ofDay = days.get(day) ?? [];
  return (
    <div className="time-choices" data-testid="time-choices">
      <ul className="plain choices" aria-label="Days you can choose">
        {[...days.entries()].map(([key, list]) => (
          <li key={key}>
            <button
              type="button"
              className="choice"
              aria-pressed={key === day}
              data-testid="day-choice"
              onClick={() => {
                onDay(key);
              }}
            >
              {dayIn(new Date(list[0] ?? 0).toISOString(), zone)}
            </button>
          </li>
        ))}
      </ul>
      {ofDay.length === 0 ? null : (
        <ul className="plain choices" aria-label="Start times you can choose">
          {ofDay.map((at) => {
            const iso = new Date(at).toISOString();
            return (
              <li key={iso}>
                <button
                  type="button"
                  className="choice"
                  aria-pressed={iso === start}
                  data-testid="time-choice"
                  data-start={iso}
                  onClick={() => {
                    onStart(iso);
                  }}
                >
                  {clockIn(iso, zone)}
                  {at === starts[0] ? (
                    <>
                      {' '}
                      <small>Earliest</small>
                    </>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
