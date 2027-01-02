import { type ReactElement, type ReactNode, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  AT,
  N1,
  N2,
  N3,
  REC,
  REQ,
  inboxItem,
  inboxPage,
} from '../../lib/notifications/fixtures.test-support';
import { type InboxItem, parseInboxPage } from '../../lib/notifications/read';
import {
  INBOX_WORDS,
  InboxItemView,
  InboxList,
  type InboxListProps,
  InboxNoticeRegion,
  ServiceUpdatesOff,
  noticeWords,
} from './inbox-view';
import { NotificationsLinkView } from './notifications-link';

const noop = () => undefined;
const items = (...raw: Record<string, unknown>[]): readonly InboxItem[] => {
  const parsed = parseInboxPage(inboxPage(raw));
  if (parsed.kind !== 'page') throw new Error('fixture');
  return parsed.page.items;
};
const props = (over: Partial<InboxListProps> = {}): InboxListProps => ({
  items: [],
  onReadAgain: noop,
  hasOlder: false,
  olderShown: false,
  stale: false,
  sending: new Set(),
  opening: new Set(),
  loadingOlder: false,
  failures: new Map(),
  olderFailure: undefined,
  onMarkRead: noop,
  onOpen: noop,
  onOlder: noop,
  onCheckNew: noop,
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

describe('FIX-HO-017 D-3, D-4: the inbox', () => {
  it('lists exactly the notices the server listed, in its order, with the unread marker from read_at', () => {
    const html = renderToStaticMarkup(
      <InboxList
        {...props({
          items: items(
            inboxItem(N1, { subject: 'First' }),
            inboxItem(N2, { subject: 'Second', read_at: AT }),
          ),
        })}
      />,
    );
    expect(html.indexOf('First')).toBeLessThan(html.indexOf('Second'));
    expect(html.match(/data-testid="inbox-item"/g)).toHaveLength(2);
    expect(html.match(/data-testid="inbox-unread"/g)).toHaveLength(1);
    expect(html.match(/data-testid="inbox-mark-read"/g)).toHaveLength(1);
    expect(html).toContain(`data-id="${N2}" data-read="true"`);
  });

  it('renders the subject and body as text only: markup is shown, never interpreted', () => {
    const html = renderToStaticMarkup(
      <InboxList
        {...props({
          items: items(
            inboxItem(N1, {
              subject: '<b>Hello</b>',
              body: '<img src=x onerror=alert(1)> **bold** https://example.test',
            }),
          ),
        })}
      />,
    );
    expect(html).toContain('&lt;b&gt;Hello&lt;/b&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; **bold** https://example.test');
    expect(html).not.toMatch(/<img|<b>|<strong>|href="https:\/\/example/);
  });

  it('a notice without a subject is headed "Notice"', () => {
    const html = renderToStaticMarkup(
      <InboxList {...props({ items: items(inboxItem(N1, { subject: null })) })} />,
    );
    expect(html).toContain(`<h2 id="notice-${N1}" tabindex="-1">Notice</h2>`);
  });

  it('an empty inbox says so; a stale list says it may be out of date', () => {
    expect(renderToStaticMarkup(<InboxList {...props()} />)).toContain(INBOX_WORDS.empty);
    expect(
      renderToStaticMarkup(<InboxList {...props({ stale: true, items: items(inboxItem(N1)) })} />),
    ).toContain(INBOX_WORDS.stale);
  });

  it('says under an empty inbox only that service updates are off, with a link to the choice', () => {
    const note = <ServiceUpdatesOff />;
    const html = renderToStaticMarkup(<InboxList {...props({ whenEmpty: note })} />);
    expect(html).toContain('Service updates are switched off for you.');
    expect(html).toContain('href="/account/preferences"');
    expect(
      renderToStaticMarkup(
        <InboxList {...props({ whenEmpty: note, items: items(inboxItem(N1)) })} />,
      ),
    ).not.toContain('inbox-updates-off');
  });

  it('offers older notices only when the server said there are more, and check-new only with older pages shown', () => {
    const one = items(inboxItem(N1));
    expect(renderToStaticMarkup(<InboxList {...props({ items: one })} />)).not.toContain(
      'inbox-older',
    );
    expect(
      renderToStaticMarkup(<InboxList {...props({ items: one, hasOlder: true })} />),
    ).toContain('inbox-older');
    expect(renderToStaticMarkup(<InboxList {...props({ items: one })} />)).not.toContain(
      'inbox-check-new',
    );
    expect(
      renderToStaticMarkup(<InboxList {...props({ items: one, olderShown: true })} />),
    ).toContain('inbox-check-new');
  });
});

describe('FIX-HO-017 D-5, D-6: the controls', () => {
  it('Open is a link for a direct route, a button for an appointment or a work order, absent otherwise', () => {
    const html = renderToStaticMarkup(
      <InboxList
        {...props({
          items: items(
            inboxItem(N1, { related_record: { type: 'SERVICE_REQUEST', id: REQ } }),
            inboxItem(N2, { related_record: { type: 'WORK_ORDER', id: REC } }),
            inboxItem(N3, { related_record: null }),
          ),
        })}
      />,
    );
    expect(html).toContain(`href="/diagnose/request?request=${REQ}"`);
    expect(html.match(/data-testid="inbox-open"/g)).toHaveLength(2);
    expect(html).toMatch(/<button type="button" data-testid="inbox-open"/);
  });

  it('FIX-CON-013: a notice about a company shows its words and counts as unread, with no link', () => {
    const html = renderToStaticMarkup(
      <InboxList
        {...props({
          items: items(
            inboxItem(N1, {
              related_record: { type: 'ORGANIZATION', id: REC },
              body: 'About your company.',
              read_at: null,
            }),
          ),
        })}
      />,
    );
    expect(html).toContain('About your company.');
    expect(html).toContain('data-read="false"');
    expect(html).not.toContain('data-testid="inbox-open"');
    expect(html).not.toContain(REC);
  });

  it('each button calls its own handler with its own notice', () => {
    const [item] = items(inboxItem(N2, { related_record: { type: 'WORK_ORDER', id: REC } }));
    if (item === undefined) throw new Error('fixture');
    const marked: string[] = [];
    const opened: string[] = [];
    const tree = (
      <InboxItemView
        item={item}
        sending={false}
        failure={undefined}
        onMarkRead={(i) => marked.push(i.id)}
        onOpen={(i) => opened.push(i.id)}
      />
    );
    (byTestId(tree, 'inbox-mark-read')[0]?.props.onClick as () => void)();
    (byTestId(tree, 'inbox-open')[0]?.props.onClick as () => void)();
    expect(marked).toEqual([N2]);
    expect(opened).toEqual([N2]);
  });

  it('the mark-read button is disabled while its send is in flight', () => {
    const [item] = items(inboxItem(N1));
    if (item === undefined) throw new Error('fixture');
    const tree = (
      <InboxItemView
        item={item}
        sending={true}
        failure={undefined}
        onMarkRead={noop}
        onOpen={noop}
      />
    );
    expect(byTestId(tree, 'inbox-mark-read')[0]?.props.disabled).toBe(true);
  });

  it('review n1: the Open button of a notice whose record is being read is disabled, the others are not', () => {
    const html = renderToStaticMarkup(
      <InboxList
        {...props({
          items: items(
            inboxItem(N1, { related_record: { type: 'WORK_ORDER', id: REC } }),
            inboxItem(N2, { related_record: { type: 'APPOINTMENT', id: REC } }),
          ),
          opening: new Set([N1]),
        })}
      />,
    );
    expect(html.match(/data-testid="inbox-open"[^>]*disabled=""/g)).toHaveLength(1);
    expect(html.indexOf('disabled=""')).toBeLessThan(html.indexOf(`data-id="${N2}"`));
  });

  it('review m1: each notice heading can take focus without joining the tab order', () => {
    const html = renderToStaticMarkup(<InboxList {...props({ items: items(inboxItem(N1)) })} />);
    expect(html).toContain(`<h2 id="notice-${N1}" tabindex="-1">`);
  });

  it('a refused "Open" is not called a change that is not allowed; a refused "Mark as read" is', () => {
    const say = (change?: boolean) =>
      renderToStaticMarkup(
        <InboxList
          {...props({
            items: items(inboxItem(N2)),
            failures: new Map([
              [N2, { state: 'forbidden', ...(change === undefined ? {} : { change }) }],
            ]),
          })}
        />,
      );
    expect(say()).toContain('You do not have access');
    expect(say()).not.toContain('You cannot make this change');
    expect(say(true)).toContain('You cannot make this change');
  });

  it('a failure is shown beside the notice it is about', () => {
    const html = renderToStaticMarkup(
      <InboxList
        {...props({
          items: items(inboxItem(N1), inboxItem(N2)),
          failures: new Map([[N2, { state: 'forbidden', change: true }]]),
        })}
      />,
    );
    expect(html.indexOf('You cannot make this change')).toBeGreaterThan(
      html.indexOf(`data-id="${N2}"`),
    );
  });

  it('the outcome words come from the server answer kinds only', () => {
    expect(noticeWords(undefined)).toBe('');
    expect(noticeWords({ kind: 'read', id: N1 })).toMatch(/recorded this notice as read/);
    expect(noticeWords({ kind: 'conflict' })).toMatch(/nothing was recorded/);
    for (const kind of ['conflict', 'unreadable_answer'] as const) {
      expect(noticeWords({ kind })).toContain('now shows');
      expect(noticeWords({ kind }, 'failed')).toMatch(/could not be read just now/);
      expect(noticeWords({ kind }, 'failed')).not.toContain('now shows');
    }
  });

  it('that the list is being read is said once, also when a second notice is refused meanwhile', () => {
    const region = (notice: Parameters<typeof noticeWords>[0]) =>
      renderToStaticMarkup(
        <InboxNoticeRegion notice={notice} rereading reads={{ failed: false, running: true }} />,
      );
    expect(region({ kind: 'conflict' })).toContain('Reading the newest details.');
    expect(region({ kind: 'conflict' })).not.toContain('Reading your list again.');
    for (const notice of [undefined, { kind: 'read', id: N1 }] as const)
      expect(region(notice)).toContain('Reading your list again.');
  });
});

describe('FIX-HO-017 D-7: the header link', () => {
  it("carries the server's count in its accessible name, and nothing when unknown", () => {
    const three = renderToStaticMarkup(<NotificationsLinkView count={3} />);
    expect(three).toContain('aria-label="Notifications, 3 unread"');
    expect(three).toContain('data-unread="3"');
    const unknown = renderToStaticMarkup(<NotificationsLinkView count={undefined} />);
    expect(unknown).toContain('aria-label="Notifications"');
    expect(unknown).toContain('data-unread="unknown"');
    expect(unknown).not.toContain('class="badge"');
  });
});
