import { type WhenOptions, dayText, twiceText, utcText, whenText } from '@fixora/shared-types';

/**
 * Times on the staff screens (`@fixora/shared-types`, `local-time.ts` holds the rules): the UTC time is
 * the title of a `When`, and the server's own value stays on the element.
 */
export {
  SKIPPED_TIME,
  clockText,
  dayText,
  instantOfLocal,
  localTimeProblem,
  ownZone,
  twiceText,
  utcText,
  whenText,
} from '@fixora/shared-types';
export type { WhenOptions };

/** One time on a screen; with `day`, only its day. `none` is the text when there is no time. */
export function When({
  iso,
  zone,
  seconds,
  day = false,
  none = 'Not known',
}: {
  readonly iso: string | null;
  readonly day?: boolean;
  readonly none?: string;
} & WhenOptions) {
  if (iso === null) return none;
  return (
    <time dateTime={iso} title={utcText(iso)}>
      {day ? dayText(iso, zone) : whenText(iso, { zone, seconds })}
    </time>
  );
}

/** `twiceText` below a field; the field names `id` as its description while the text is there. */
export function TwiceNote({ value, id }: { readonly value: string; readonly id: string }) {
  const text = twiceText(value);
  return text === undefined ? null : (
    <p className="help" id={id}>
      {text}
    </p>
  );
}
