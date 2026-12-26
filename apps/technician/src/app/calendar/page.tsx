'use client';

import { Protected } from '../../components/protected';
import { WeekCalendarScreen } from '../../components/week-calendar';

/** `/calendar`: my booked visits on a week calendar, protected (signed-out access goes to sign-in). */
export default function CalendarPage() {
  return (
    <Protected>
      <h1>Your calendar</h1>
      <WeekCalendarScreen />
    </Protected>
  );
}
