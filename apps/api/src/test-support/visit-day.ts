/**
 * G-FUL-007-1: a technician says "on the way" on the visit's own day, not before it, and the booking
 * offers no visit block that starts at once. A test that books for real therefore lets the days pass:
 * the visit moves four whole weeks back in the store, never through a switch of the product. Whole weeks
 * keep the weekday and the hour, and one fixed step keeps two visits of one technician apart.
 */
export async function visitDayHasCome(
  sql: (text: string, values: readonly string[]) => Promise<unknown>,
  appointmentId: string,
): Promise<void> {
  await sql(
    `UPDATE fulfillment.appointments
        SET window_starts_at = window_starts_at - interval '28 days',
            window_ends_at = window_ends_at - interval '28 days'
      WHERE id = $1`,
    [appointmentId],
  );
}
