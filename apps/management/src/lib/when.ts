import { whenText as shellWhenText } from '@fixora/staff-shell';

export { dayText } from '@fixora/staff-shell';

/** A time as every staff screen writes it, in a sentence; `none` when there is no instant. */
export const whenText = (at: string | null, none = 'not set'): string =>
  at === null ? none : shellWhenText(at);
