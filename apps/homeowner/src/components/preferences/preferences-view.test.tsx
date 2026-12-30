import { type ReactElement, type ReactNode, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { choicesAnswer, wireChoice } from '../../lib/preferences/fixtures.test-support';
import { type Choice, parseChoices } from '../../lib/preferences/read';
import {
  PreferenceList,
  type PreferenceListProps,
  PreferenceNoticeRegion,
  preferenceNoticeWords,
} from './preferences-view';

const noop = () => undefined;
const choices = (...raw: Record<string, unknown>[]): readonly Choice[] => {
  const parsed = parseChoices(choicesAnswer(raw));
  if (parsed.kind !== 'choices') throw new Error('fixture');
  return parsed.choices;
};
const standard = () =>
  choices(
    wireChoice('account_notices'),
    wireChoice('marketing', { can_enable: false }),
    wireChoice('service_updates', { enabled: true }),
  );
const props = (over: Partial<PreferenceListProps> = {}): PreferenceListProps => ({
  choices: standard(),
  stale: false,
  confirming: undefined,
  sending: new Set(),
  failures: new Map(),
  onChoose: noop,
  onConfirm: noop,
  onBack: noop,
  onReadAgain: noop,
  ...over,
});

/** Every element of a tree, function components expanded by calling them (no DOM library). */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  if (typeof element.type === 'function') {
    return elements((element.type as (p: unknown) => ReactNode)(element.props));
  }
  return [element, ...elements(element.props.children as ReactNode)];
}
const byTestId = (node: ReactNode, id: string) =>
  elements(node).filter((e) => e.props['data-testid'] === id);

describe('FIX-HO-017 Part 2: the preference list', () => {
  it('AC-3, D-19: renders exactly the server choices, in its order, grouped by channel', () => {
    const tree = PreferenceList(props());
    const shown = byTestId(tree, 'preference-choice').map((e) => [
      e.props['data-channel'],
      e.props['data-topic'],
      e.props['data-enabled'],
    ]);
    expect(shown).toEqual([
      ['in_app', 'account_notices', 'false'],
      ['in_app', 'marketing', 'false'],
      ['in_app', 'service_updates', 'true'],
    ]);
    expect(byTestId(tree, 'preference-channel').map((e) => e.props['data-channel'])).toEqual([
      'in_app',
    ]);
    const html = renderToStaticMarkup(<PreferenceList {...props()} />);
    expect(html).toContain('In this app');
    expect(html).not.toMatch(/email/i);
  });

  it('D-16, D-17: a control only where the server offers the change; switching off is always offered when on', () => {
    const tree = PreferenceList(props());
    const toggles = byTestId(tree, 'preference-toggle').map((e) => e.props['aria-label']);
    expect(toggles).toEqual(['Switch on: Account notices', 'Switch off: Service updates']);
    const notNow = byTestId(tree, 'preference-not-now');
    expect(notNow).toHaveLength(1);
    const html = renderToStaticMarkup(<PreferenceList {...props()} />);
    expect(html).toContain('Needs your marketing consent');
    // the way on is beside the choice, and only while the server does not offer it
    expect(byTestId(tree, 'preference-consent-link').map((e) => e.props.href)).toEqual([
      '/account/privacy',
    ]);
    const offered = PreferenceList(props({ choices: choices(wireChoice('marketing')) }));
    expect(byTestId(offered, 'preference-consent-link')).toHaveLength(0);
    expect(html).not.toMatch(/cannot be (turned|switched) off/i);
  });

  it('a choice switched on whose can_enable is false still offers switching off', () => {
    const tree = PreferenceList(
      props({ choices: choices(wireChoice('marketing', { enabled: true, can_enable: false })) }),
    );
    expect(byTestId(tree, 'preference-toggle').map((e) => e.props['aria-label'])).toEqual([
      'Switch off: Marketing messages',
    ]);
  });

  it('an unknown token is shown as itself: no meaning is invented', () => {
    const html = renderToStaticMarkup(
      <PreferenceList
        {...props({ choices: choices(wireChoice('x_topic', { channel: 'y_way' })) })}
      />,
    );
    expect(html).toContain('x_topic');
    expect(html).toContain('y_way');
  });

  it('D-20: the confirm state opens beside its choice only, and locks every other control', () => {
    const confirming = { channel: 'in_app', topic: 'service_updates', enabled: false };
    const tree = PreferenceList(props({ confirming }));
    const confirm = byTestId(tree, 'preference-confirm');
    expect(confirm).toHaveLength(1);
    expect(confirm[0]?.props['data-enabled']).toBe('false');
    expect(byTestId(tree, 'preference-toggle').every((e) => e.props.disabled === true)).toBe(true);
    const html = renderToStaticMarkup(<PreferenceList {...props({ confirming })} />);
    expect(html).toContain('Switch off Service updates (in this app)?');
    // review NIT-1 (D-23, OD-W7-13): a neutral body, no consequence sentence
    expect(html).toContain('Fixora then stops sending you these notices.');
    expect(html).not.toMatch(/later|while it is off/i);
    expect(byTestId(tree, 'preference-confirm-send')).toHaveLength(1);
    expect(byTestId(tree, 'preference-confirm-back')).toHaveLength(1);
  });

  it('while a change is sent, its confirm controls are disabled', () => {
    const confirming = { channel: 'in_app', topic: 'account_notices', enabled: true };
    const tree = PreferenceList(
      props({ confirming, sending: new Set(['in_app:account_notices']) }),
    );
    expect(byTestId(tree, 'preference-confirm-send')[0]?.props.disabled).toBe(true);
    expect(byTestId(tree, 'preference-confirm-back')[0]?.props.disabled).toBe(true);
  });

  it('nothing offered, stale and per-choice failures are shown as such', () => {
    expect(byTestId(PreferenceList(props({ choices: [] })), 'preferences-none')).toHaveLength(1);
    expect(renderToStaticMarkup(<PreferenceList {...props({ stale: true })} />)).toContain(
      'data-testid="preferences-stale"',
    );
    const html = renderToStaticMarkup(
      <PreferenceList
        {...props({ failures: new Map([['in_app:marketing', { state: 'offline' as const }]]) })}
      />,
    );
    expect(html).toContain('data-state="offline"');
  });

  it('D-25: the outcome is in a polite region, with no status role', () => {
    const html = renderToStaticMarkup(
      <PreferenceNoticeRegion
        notice={{ kind: 'recorded', topic: 'service_updates', enabled: false }}
        reads={{ failed: false, running: false }}
      />,
    );
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('role="status"');
    expect(html).toContain('Fixora recorded Service updates as off.');
    expect(preferenceNoticeWords({ kind: 'confirm_closed', key: 'in_app:marketing' })).toContain(
      'nothing was sent',
    );
    expect(preferenceNoticeWords(undefined)).toBe('');
    // only a read that worked is called the newest
    for (const kind of ['conflict', 'refused', 'unreadable_answer', 'unconfirmed'] as const) {
      expect(preferenceNoticeWords({ kind }), kind).toContain('This page now shows');
      const notRead = preferenceNoticeWords({ kind }, 'failed');
      expect(notRead, kind).toContain('could not be read just now');
      expect(notRead, kind).not.toContain('now shows');
      expect(preferenceNoticeWords({ kind }, 'running'), kind).toMatch(
        /\. Reading the newest details\.$/,
      );
    }
  });
});
