'use client';

import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';
import { WeekCalendarScreen } from '../../components/week-calendar';

/** `/calendar`: my booked visits on a week calendar, protected (signed-out access goes to sign-in). */
export default function CalendarPage() {
  return (
    <Protected>
      <PageHead title="Your calendar" lead="Your booked visits, day by day." />
      <WeekCalendarScreen />
    </Protected>
  );
}
