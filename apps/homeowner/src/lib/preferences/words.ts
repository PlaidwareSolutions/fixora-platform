/**
 * The preference screen's words (FIX-HO-017 Part 2, plan D-23; OD-W7-13: neutral names only, no
 * sentence that needs counsel). Names exist for the tokens the server states today; a token without
 * a name is shown as itself, so no meaning is invented for it. Which tokens appear is the server's
 * (`choices`); nothing here decides it. No word here says a topic cannot be switched off
 * (OD-ENG-002-02 placeholder A).
 */
const CHANNEL_NAMES: Readonly<Record<string, string>> = Object.freeze({ in_app: 'In this app' });
const TOPIC_NAMES: Readonly<Record<string, string>> = Object.freeze({
  service_updates: 'Service updates',
  account_notices: 'Account notices',
  marketing: 'Marketing messages',
});
/** A short note under a topic, presentation of a rule the server applies (Primary Flow 4). */
const TOPIC_NOTES: Readonly<Record<string, string>> = Object.freeze({
  marketing: 'Needs your marketing consent, which you manage on the Privacy page.',
});

export const channelName = (channel: string): string =>
  Object.hasOwn(CHANNEL_NAMES, channel) ? (CHANNEL_NAMES[channel] ?? channel) : channel;
export const topicName = (topic: string): string =>
  Object.hasOwn(TOPIC_NAMES, topic) ? (TOPIC_NAMES[topic] ?? topic) : topic;
export const topicNote = (topic: string): string | undefined =>
  Object.hasOwn(TOPIC_NOTES, topic) ? TOPIC_NOTES[topic] : undefined;

export const PREFERENCE_WORDS = Object.freeze({
  heading: 'Notification preferences',
  intro: 'What Fixora may tell you, and where. Only the choices Fixora offers you now are listed.',
  on: 'On',
  off: 'Off',
  switchOn: 'Switch on',
  switchOff: 'Switch off',
  notNow: 'Not available to switch on now.',
  confirm: 'Confirm',
  back: 'Go back',
  none: 'Fixora offers you no notification choices now.',
  unreadable: 'Fixora sent your choices in a form this app could not read, so none are shown.',
  stale: 'Fixora could not be reached just now, so these choices may be out of date.',
  tryAgain: 'Try again',
  inbox: 'Your notifications',
  privacy: 'Privacy and consents',
});

/** The confirm state's heading and explanation (D-20). */
export function confirmWords(
  choice: { readonly channel: string; readonly topic: string },
  enabled: boolean,
): { readonly heading: string; readonly body: string } {
  const what = `${topicName(choice.topic)} (${channelName(choice.channel).toLowerCase()})`;
  return enabled
    ? {
        heading: `Switch on ${what}?`,
        body: 'Fixora may then send you these notices.',
      }
    : {
        heading: `Switch off ${what}?`,
        body: 'Fixora then stops sending you these notices.',
      };
}

/** The words of each outcome (D-21), shown only from the server's answer. */
export const CHANGE_COPY = Object.freeze({
  recorded: (answer: { readonly topic: string; readonly enabled: boolean }) =>
    `Fixora recorded ${topicName(answer.topic)} as ${answer.enabled ? 'on' : 'off'}.`,
  conflict: 'Nothing was changed. This page now shows what Fixora has on record.',
  refused:
    'Fixora did not switch this on, so nothing was changed. This page now shows what Fixora has on record.',
  unreadable:
    'Fixora answered in a way this app could not read. This page now shows what Fixora has on record.',
  unconfirmed:
    'This app could not confirm your change. This page now shows what Fixora has on record.',
  /** The same four, while the choices could not be read again: the page then shows nothing newer. */
  notRead: Object.freeze({
    conflict:
      'Nothing was changed, and the newest details could not be read just now. Wait a moment, then check this choice again.',
    refused:
      'Fixora did not switch this on, so nothing was changed. The newest details could not be read just now.',
    unreadable:
      'Fixora answered in a way this app could not read, and the newest details could not be read just now. Wait a moment, then check this choice again.',
    unconfirmed:
      'This app could not confirm your change, and the newest details could not be read just now. Wait a moment, then check this choice again.',
  }),
  confirmClosed:
    'This choice changed before you confirmed, so nothing was sent. Check it again before you change it.',
});
