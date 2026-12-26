import { type Zone, rangeIn } from '../lib/zoned-time';

/** A window of time, with its day written once when both ends are on that day. */
export function TimeRange({
  startsAt,
  endsAt,
  zone,
}: {
  readonly startsAt: string;
  readonly endsAt: string;
  readonly zone: Zone;
}) {
  const [from, to] = rangeIn(startsAt, endsAt, zone);
  return (
    <>
      <time dateTime={startsAt}>{from}</time> to <time dateTime={endsAt}>{to}</time>
    </>
  );
}
