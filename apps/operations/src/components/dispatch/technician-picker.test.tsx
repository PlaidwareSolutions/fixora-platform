import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { OTHER_TECHNICIAN_ID, TECHNICIAN_ID } from '../../lib/dispatch/fixtures';
import {
  type TechnicianChoice,
  TechnicianChoices,
  chosenNote,
  howMany,
  whyNobody,
  readSince,
  withRefused,
} from './technician-picker';

/** The rows of the technician list. The reads and the choice are proved in the browser suite. */
const noop = (): void => undefined;
const one = (over: Partial<TechnicianChoice> = {}): TechnicianChoice => ({
  technician_id: TECHNICIAN_ID,
  company_name: 'Fixture Plumbing LLC',
  eligible_now: 'YES',
  reason_codes: [],
  ...over,
});
const markup = (
  technicians: readonly TechnicianChoice[],
  over: Partial<Parameters<typeof TechnicianChoices>[0]> & {
    next?: string | null;
    limit?: boolean;
  } = {},
): string =>
  renderToStaticMarkup(
    <TechnicianChoices
      list={{
        technicians: [...technicians],
        next_after: over.next ?? null,
        limit_reached: over.limit === true,
      }}
      chosen=""
      takenOff={new Set()}
      busy={false}
      onChoose={noop}
      onMore={noop}
      {...over}
    />,
  );

describe('the technicians to choose from', () => {
  it('counts who is listed and who can take the job, and says when nobody can', () => {
    const list = (technicians: TechnicianChoice[], next_after: string | null = null) =>
      howMany({ technicians, next_after, limit_reached: false });
    expect(list([one(), one(), one({ eligible_now: 'NO' })], TECHNICIAN_ID)).toBe(
      'Listed so far: 3. Can take the job now: 2.',
    );
    expect(list([one({ eligible_now: 'NO' }), one({ eligible_now: 'UNKNOWN' })])).toBe(
      'Listed: 2. Can take the job now: none confirmed so far. Not known right now: 1.',
    );
    // "nobody" is said only when everybody was read and each answer is no
    const no = one({ eligible_now: 'NO' });
    expect(list([no])).toBe('Listed: 1. Can take the job now: nobody.');
    expect(list([no], TECHNICIAN_ID)).toBe(
      'Listed so far: 1. Can take the job now: none confirmed so far.',
    );
    // there may be technicians no page reaches
    expect(howMany({ technicians: [no], next_after: null, limit_reached: true })).toBe(
      'Listed: 1. Can take the job now: none confirmed so far.',
    );
  });

  it('when the rules exclude everybody, says that it may be the reader and that somebody else can look', () => {
    const count = (technicians: TechnicianChoice[]) =>
      howMany({ technicians, next_after: null, limit_reached: false });
    const barred = one({ eligible_now: 'NO', reason_codes: ['POLICY'] });
    const own = 'This may be because of your own connection to the job. Ask another staff member.';
    expect(count([barred, one({ eligible_now: 'NO', reason_codes: ['TRADE', 'POLICY'] })])).toBe(
      `Listed: 2. Can take the job now: nobody. ${own}`,
    );
    for (const other of [
      one(),
      one({ eligible_now: 'UNKNOWN' }),
      one({ eligible_now: 'NO', reason_codes: ['TRADE'] }),
    ]) {
      expect(count([barred, other])).not.toContain(own);
    }
    expect(count([])).not.toContain(own);
  });

  it('says beside the chosen one what the list says against them', () => {
    expect(chosenNote(one())).toBe('');
    expect(chosenNote(one({ eligible_now: 'UNKNOWN' }))).toContain('not known right now');
    expect(chosenNote(one({ eligible_now: 'NO', reason_codes: ['ZONE'] }))).toBe(
      ' They cannot take the job now: does not work in this area.',
    );
  });

  it('a page read later answers for its own technicians only', () => {
    const refused = new Map([
      [TECHNICIAN_ID, ['CREDENTIAL']],
      [OTHER_TECHNICIAN_ID, ['ZONE']],
    ]);
    const after = readSince(refused, [one({ technician_id: OTHER_TECHNICIAN_ID })]);
    expect([...after.keys()]).toEqual([TECHNICIAN_ID]);
  });

  it('shows whom Fixora refused since the list was read as such, and nobody else', () => {
    const list = {
      technicians: [one(), one({ technician_id: OTHER_TECHNICIAN_ID })],
      next_after: null,
      limit_reached: false,
    };
    const now = withRefused(list, new Map([[TECHNICIAN_ID, ['CREDENTIAL']]]));
    expect(now.technicians.map((t) => t.eligible_now)).toEqual(['NO', 'YES']);
    expect(markup(now.technicians)).toContain('No: a required document is missing or out of date');
    // refused without a reason named
    expect(markup(withRefused(list, new Map([[TECHNICIAN_ID, []]])).technicians)).toContain('>No<');
  });

  it('names the company and the short reference, and offers whoever can take the job', () => {
    const html = markup([one()]);
    expect(html).toContain('Fixture Plumbing LLC');
    expect(html).toContain(TECHNICIAN_ID.slice(0, 8));
    expect(html).toContain('>Choose</button>');
  });

  it('says in words why somebody cannot take it, and does not offer them', () => {
    const html = markup([
      one({ eligible_now: 'NO', reason_codes: ['AVAILABILITY', 'CREDENTIAL'] }),
    ]);
    expect(html).toContain(
      'No: has not set any times to work; a required document is missing or out of date',
    );
    expect(html).not.toContain('</button>');
    expect(html).not.toContain('CREDENTIAL');
  });

  it('when nobody can take the job: says why, how often, and what the person can do', () => {
    const no = (...reason_codes: TechnicianChoice['reason_codes'][number][]) =>
      one({ eligible_now: 'NO', reason_codes });
    const list = [no('CREDENTIAL'), no('AVAILABILITY', 'CREDENTIAL')];
    expect(whyNobody({ technicians: list, next_after: null, limit_reached: false })).toEqual([
      'a required document is missing or out of date (2)',
      'has not set any times to work (1)',
    ]);
    const html = markup(list);
    expect(html).toContain('Nobody on this list can take the job at the moment.');
    expect(html).toContain('read the list again later');
    expect(html).toContain('tell your lead');
    // nobody listed at all: there is no reason to give, and the same next step
    const none = markup([]);
    expect(none).toContain('tell your lead');
    expect(none).not.toContain('Why, with the number');
  });

  it('does not say that nobody can while somebody can, is not known, or is still to be read', () => {
    const no = one({ eligible_now: 'NO', reason_codes: ['TRADE'] });
    const said = 'data-testid="technicians-nobody"';
    expect(markup([no, one()])).not.toContain(said);
    expect(markup([no, one({ eligible_now: 'UNKNOWN' })])).not.toContain(said);
    expect(markup([no], { next: TECHNICIAN_ID })).not.toContain(said);
    // the list was cut: somebody it does not name can still be assigned by reference
    expect(markup([no], { limit: true })).not.toContain(said);
    expect(markup([no])).toContain(said);
  });

  it('a technician the rules exclude is not said to be free later', () => {
    // the household, or the reader's own company: the server gives the general reason
    const html = markup([one({ eligible_now: 'NO', reason_codes: ['POLICY'] })]);
    expect(html).toContain('No: Fixora’s rules do not allow it for this job');
  });

  it('never reads an unknown answer as a yes, and still lets a person try', () => {
    const html = markup([one({ eligible_now: 'UNKNOWN' })]);
    expect(html).toContain('Not known right now');
    expect(html).not.toContain('>Yes<');
    expect(html).toContain('>Choose</button>');
  });

  it('marks who was taken off this request and who is chosen', () => {
    const html = markup([one(), one({ technician_id: OTHER_TECHNICIAN_ID })], {
      chosen: OTHER_TECHNICIAN_ID,
      takenOff: new Set([TECHNICIAN_ID]),
    });
    expect(html.match(/Taken off this request/g)).toHaveLength(1);
    expect(html).toContain('>Chosen<');
    expect(html.match(/>Choose<\/button>/g)).toHaveLength(1);
  });

  it('says that nobody is known, that there is more, and that the list has an end', () => {
    const none = markup([]);
    expect(none).toContain('data-testid="technicians-none"');
    expect(none).toContain('Fixora knows no active technician');
    // not everybody was looked at: "knows none" would say too much
    const notAll = markup([], { limit: true });
    expect(notAll).toContain('could not look at every technician');
    expect(notAll).not.toContain('knows no active technician');
    expect(notAll).toContain('data-testid="technicians-limit"');
    const more = markup([one()], { next: TECHNICIAN_ID, limit: true });
    expect(more).toContain('Show more technicians');
    expect(more).not.toContain('data-testid="technicians-limit"');
    const end = markup([one()], { limit: true });
    expect(end).toContain('data-testid="technicians-limit"');
    expect(end).not.toContain('Show more technicians');
    expect(markup([one()])).not.toContain('data-testid="technicians-limit"');
  });
});
