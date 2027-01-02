import type {
  PropertyResponse,
  PropertyTwinResponse,
  WaitlistEntryResponse,
} from '@fixora/api-client';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { EMPTY_ADDRESS } from '../../lib/onboarding-property/address';
import { AddressFormView } from './address-form';
import { DoneView } from './done-view';
import { EquipmentStepView } from './equipment-step-view';
import { CreatedView, OutOfAreaView } from './outcome-views';
import type { UnansweredHome } from '../../lib/onboarding-property/unanswered-homes';
import { AnotherHomeQuestion, UnansweredHomeView } from './unanswered-home';
import { WaitlistView } from './waitlist-view';
import { PLACEHOLDER } from '../placeholder';

const noop = () => undefined;

const property = (market: string | null): PropertyResponse => ({
  property_id: '11111111-1111-4111-8111-111111111111',
  household_id: '22222222-2222-4222-8222-222222222222',
  status: 'DRAFT',
  version: 1,
  address: null,
  geography: {
    market_id: null,
    market_name: market,
    time_zone: null,
    service_region_id: null,
    service_region_name: market === null ? null : 'Region',
    community_id: null,
    community_name: null,
  },
  status_changed_at: '2026-01-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
});

const twin = (systems: number): PropertyTwinResponse => ({
  property: property('Market'),
  systems: Array.from({ length: systems }, (_, i) => ({
    system_id: `s${String(i)}`,
    category_key: 'plumbing',
    created_at: '2026-01-01T00:00:00Z',
  })),
  equipment: [],
  facts: [],
});

const html = (node: React.ReactElement): string => renderToStaticMarkup(node);

describe('the address form (AC-12)', () => {
  it('starts empty, labelled, with browser autocomplete tokens and no location use', () => {
    const markup = html(
      <AddressFormView
        fields={EMPTY_ADDRESS}
        errors={{}}
        busy={false}
        households={['a']}
        householdId="a"
        onHousehold={noop}
        onChange={noop}
        onSubmit={noop}
      />,
    );
    for (const label of ['Street address', 'City', 'State (two letters)', 'ZIP code']) {
      expect(markup).toContain(label);
    }
    expect(markup).toContain('postal-code');
    expect(markup).not.toContain('geolocation');
  });

  it('shows field errors as alerts and a household choice only for several', () => {
    const markup = html(
      <AddressFormView
        fields={EMPTY_ADDRESS}
        errors={{ postal: 'Enter a five-digit ZIP code.' }}
        busy
        households={['a', 'b']}
        householdId="a"
        onHousehold={noop}
        onChange={noop}
        onSubmit={noop}
      />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('Household 2');
    expect(markup).toContain('disabled');
  });
});

describe('the out-of-area view (AC-02, AC-03)', () => {
  const view = (checked: boolean) =>
    html(
      <OutOfAreaView
        consentChecked={checked}
        onConsent={noop}
        joined={false}
        consentOnRecord={false}
        busy={false}
        onJoin={noop}
        onSaveAnyway={noop}
      />,
    );
  it('renders the consent unchecked, the join disabled, the placeholder note and no served wording', () => {
    const markup = view(false);
    expect(markup).not.toContain('checked=""');
    expect(markup).toMatch(/<button[^>]*disabled[^>]*>Join the waitlist/);
    expect(markup).toContain(PLACEHOLDER);
    expect(markup).toContain('does not serve your area yet');
    expect(markup).not.toContain('Your home is saved');
  });
  it('enables the join once the box is checked', () => {
    expect(view(true)).not.toMatch(/<button[^>]*disabled[^>]*>Join the waitlist/);
  });
});

describe('the created view and the access states (AC-01, AC-11, AC-14)', () => {
  const view = (
    market: string | null,
    access: 'waiting' | 'ready' | 'pending',
    diagnoseHref?: string,
  ) =>
    html(
      <CreatedView
        property={property(market)}
        access={access}
        onRecheck={noop}
        equipmentHref="/e"
        doneHref="/d"
        diagnoseHref={diagnoseHref}
      />,
    );
  it('goes on to the diagnosis the person came for, only where Fixora serves the home', () => {
    expect(view('Some market', 'ready', '/go')).toContain(
      '<a class="button" href="/go">Start the diagnosis</a>',
    );
    expect(view('Some market', 'ready')).not.toContain('Start the diagnosis');
    expect(view(null, 'ready', '/go')).not.toContain('Start the diagnosis');
    expect(view('Some market', 'waiting', '/go')).not.toContain('Start the diagnosis');
  });
  it('names the market the server returned and links on once ready', () => {
    const markup = view('Some market', 'ready');
    expect(markup).toContain('Some market');
    expect(markup).toContain('href="/e"');
  });
  it('shows the waiting state without links and never not-found', () => {
    const markup = view('Some market', 'waiting');
    expect(markup).toContain('Setting up access');
    expect(markup).not.toContain('href="/e"');
    expect(markup).not.toContain('Not found');
  });
  it('shows the pending state with a manual re-check, not an error', () => {
    const markup = view('Some market', 'pending');
    expect(markup).toContain('still finishing setting up access');
    expect(markup).toContain('Check again');
    expect(markup).not.toContain('Not found');
  });
  it('offers no service action for an unserved area', () => {
    const markup = view(null, 'ready');
    expect(markup).toContain('does not serve this area yet');
    expect(markup).not.toContain('Area</dt>');
  });
});

describe('the equipment step (AC-07, AC-12)', () => {
  const values = {
    systemCategory: 'plumbing',
    systemId: 's0',
    equipmentCategory: 'water_softener',
    model: '',
    serial: '',
  } as const;
  it('offers only the system form until a system exists, and a skip', () => {
    const markup = html(
      <EquipmentStepView
        twin={twin(0)}
        values={values}
        errors={{}}
        busy={false}
        onChange={noop}
        onAddSystem={noop}
        onAddEquipment={noop}
        onFinish={noop}
      />,
    );
    expect(markup).toContain('Add system');
    expect(markup).not.toContain('Add equipment</button>');
    expect(markup).toContain('Skip for now');
    expect(markup).not.toMatch(/brand|age of/i);
  });
  it('says what was just added in a heading that takes the focus, also before the home is read again', () => {
    const view = (justAdded?: string) =>
      html(
        <EquipmentStepView
          twin={twin(0)}
          values={values}
          errors={{}}
          busy={false}
          onChange={noop}
          onAddSystem={noop}
          onAddEquipment={noop}
          onFinish={noop}
          justAdded={justAdded}
        />,
      );
    expect(view('System added: Plumbing')).toMatch(
      /Added so far<\/h2><h3 tabindex="-1"[^>]*>System added: Plumbing<\/h3>/,
    );
    expect(view()).not.toContain('Added so far');
  });
  it('offers the equipment form and Finish once a system exists', () => {
    const markup = html(
      <EquipmentStepView
        twin={twin(1)}
        values={values}
        errors={{ model: 'That is too long.' }}
        busy={false}
        onChange={noop}
        onAddSystem={noop}
        onAddEquipment={noop}
        onFinish={noop}
      />,
    );
    expect(markup).toContain('Add equipment</button>');
    expect(markup).toContain('Finish');
    expect(markup).toContain('That is too long.');
    // the system is plumbing: only its kinds and the catch-all are offered
    const kinds = /<select id="equipment-category">(.*?)<\/select>/.exec(markup)?.[1] ?? '';
    expect([...kinds.matchAll(/<option value="([a-z_]+)"/g)].map((m) => m[1])).toEqual([
      'water_softener',
      'water_filter',
      'sump_pump',
      'garbage_disposal',
      'other',
    ]);
  });
});

describe('the confirmation', () => {
  it('shows the status the server returned and links to the dashboard', () => {
    const markup = html(<DoneView twin={twin(1)} />);
    expect(markup).toContain('>Saved</dd>');
    expect(markup).not.toContain('>DRAFT<');
    expect(markup).toContain('href="/property?property=');
    expect(markup).toContain('Plumbing');
  });
});

it('the confirmation names a system by its current category, not the one first recorded', () => {
  const corrected = {
    ...twin(2),
    facts: [
      {
        attribute: 'category',
        value: 'electrical',
        status: 'REPORTED',
        subject: { type: 'system', system_id: 's1', equipment_id: null },
      },
    ] as unknown as PropertyTwinResponse['facts'],
  };
  const rows = /<ul class="plain-rows">(.*?)<\/ul>/.exec(html(<DoneView twin={corrected} />))?.[1];
  expect(rows).toBe('<li>Plumbing</li><li>Electrical</li>');
});

describe('the waitlist view (AC-04, AC-12)', () => {
  const entry = {
    waitlist_entry_id: 'e1',
    postal_code: '12345',
    market_id: null,
    created_at: '2026-01-01T00:00:00Z',
  };
  it('shows Leave per entry and Withdraw as a separate control, with the placeholder note', () => {
    const markup = html(
      <WaitlistView
        entries={[entry]}
        consentGranted
        busy={false}
        onLeave={noop}
        onWithdraw={noop}
      />,
    );
    expect(markup).toContain('Leave the waitlist');
    expect(markup).toContain('Withdraw my consent');
    expect(markup).toContain(PLACEHOLDER);
  });
  it('says that a ZIP code was left only when the list no longer holds it, under any entry', () => {
    const entry = { waitlist_entry_id: 'w1', postal_code: '99799' } as WaitlistEntryResponse;
    const view = (entries: readonly WaitlistEntryResponse[]) =>
      html(
        <WaitlistView
          entries={entries}
          consentGranted
          busy={false}
          done={{ kind: 'left', zip: '99799' }}
          onLeave={noop}
          onWithdraw={noop}
        />,
      );
    expect(view([])).toMatch(/<p tabindex="-1"[^>]*>You are no longer on the waitlist for ZIP/);
    expect(view([entry])).not.toContain('You are no longer on the waitlist');
    const again = { ...entry, waitlist_entry_id: 'w2' };
    expect(view([again])).not.toContain('You are no longer on the waitlist');
    expect(view([{ ...again, postal_code: '99798' }])).toContain('You are no longer on');
  });
  it('says so when there are no entries and offers no withdraw without consent', () => {
    const markup = html(
      <WaitlistView
        entries={[]}
        consentGranted={false}
        busy={false}
        onLeave={noop}
        onWithdraw={noop}
      />,
    );
    expect(markup).toContain('You are not on a waitlist');
    expect(markup).not.toContain('Withdraw my consent');
  });
});

describe('review copy and paths', () => {
  const view = (consentOnRecord: boolean, checked = false) =>
    html(
      <OutOfAreaView
        consentChecked={checked}
        onConsent={noop}
        joined={false}
        consentOnRecord={consentOnRecord}
        busy={false}
        onJoin={noop}
        onSaveAnyway={noop}
      />,
    );
  it('shows the withdraw path when consent is on record without a waitlist entry (L2)', () => {
    const markup = view(true);
    expect(markup).toContain('consent-on-record');
    expect(markup).toContain('href="/waitlist"');
    expect(view(false)).not.toContain('consent-on-record');
  });
  it('scopes the no-consent sentence to the waitlist and marks it a placeholder (review 4)', () => {
    const markup = view(false);
    expect(markup).toContain('we do not add you to the waitlist');
    expect(markup).not.toContain('keep nothing');
    expect(markup).toContain(PLACEHOLDER);
  });
  it('marks the joined promise a placeholder too', () => {
    const markup = html(
      <OutOfAreaView
        consentChecked
        onConsent={noop}
        joined
        consentOnRecord={false}
        busy={false}
        onJoin={noop}
        onSaveAnyway={noop}
      />,
    );
    expect(markup).toContain('We will tell you when Fixora serves your area.');
    expect(markup).toContain(PLACEHOLDER);
  });
});

describe('a home whose answer was lost', () => {
  const AT = '2026-06-01T10:00:00.000Z';
  const asked = [{ key: 'k', household: 'h', at: AT }];
  const address = (line1: string) => ({
    line1,
    line2: null,
    city: 'Fixture City',
    region_code: 'TX',
    postal_code: '75001',
    country_code: 'US',
  });
  const view = (
    homes: Parameters<typeof UnansweredHomeView>[0]['homes'],
    waiting: readonly UnansweredHome[] = asked,
  ): string =>
    html(
      <UnansweredHomeView
        asked={waiting}
        homes={homes}
        again="To send it again, enter the same address and press Continue."
        onLook={noop}
        busy={false}
        onFound={noop}
      />,
    );
  const old = { ...property(null), address: address('1 Old Street') };
  const fresh = {
    ...old,
    property_id: '33333333-3333-4333-8333-333333333333',
    address: address('2 New Street'),
    created_at: '2026-06-01T10:00:04.000Z',
  };

  it('the home made since is offered as the one that may have been sent, apart from the others', () => {
    const text = view({ phase: 'success', data: { properties: [old, fresh] } });
    const [before = '', after = ''] = text.split('This may be the one you just sent:');
    expect(before).not.toContain('Street');
    const [recent = '', others = ''] = after.split('Your other homes:');
    expect(recent).toContain('2 New Street');
    expect(recent).toContain(`/property?property=${fresh.property_id}`);
    expect(others).toContain('1 Old Street');
  });

  it('a list without it says that it can take a moment, never that it was not added', () => {
    for (const properties of [[], [old]]) {
      const text = view({ phase: 'success', data: { properties } });
      expect(text).toContain('can take a moment to appear');
      expect(text).toContain('Look again');
      expect(text).toContain('To send it again');
      expect(text).not.toContain('This may be the one');
      expect(text).not.toMatch(/was not (added|saved)|nothing was|no home/i);
    }
  });

  it('the person says that the home is in the list; without a list there is nothing to say so of', () => {
    const button = 'My home is in this list';
    for (const properties of [[old], [fresh]])
      expect(view({ phase: 'success', data: { properties } })).toContain(button);
    expect(view({ phase: 'success', data: { properties: [] } })).not.toContain(button);
    expect(view({ phase: 'loading' })).not.toContain(button);
  });

  it('"not added twice" is said only while the request can be told', () => {
    const data = { phase: 'success', data: { properties: [old] } } as const;
    const second = { key: 'l', household: 'h', at: AT };
    expect(view(data)).toContain('not added twice');
    expect(view(data, [...asked, { ...second, content: 'x' }])).toContain('not added twice');
    const several = view(data, [...asked, second]);
    expect(several).not.toContain('not added twice');
    expect(several).not.toContain('To send it again');
    const question = html(
      <AnotherHomeQuestion busy={false} unsure={true} onYes={noop} onNo={noop} />,
    );
    expect(question).toContain('We cannot tell whether you sent this address before.');
    expect(question).toContain('one more home');
    expect(question).not.toContain('not the same request');
  });

  it('a list that could not be read says so', () => {
    const failure = { kind: 'network', correlationId: 'c' } as const;
    expect(view({ phase: 'error', state: 'offline', failure })).toContain('could not be read');
  });

  it('another address: says what going on does, and where to correct one', () => {
    const text = html(<AnotherHomeQuestion busy={false} unsure={false} onYes={noop} onNo={noop} />);
    expect(text).toContain('one more home');
    expect(text).toContain('change its address there');
    // also true of the same address in another household
    expect(text).toContain('This is not the same request as before.');
  });
});
