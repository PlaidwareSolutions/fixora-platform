'use client';

import { ROLE_LABEL, ROLE_NOTE, type OrgView, offersSection } from '../lib/org-context';
import { ROUTES } from '../lib/routes';
import { StateView } from './state-view';
import { Tile } from './tile';
import { WorkPicture } from './work-picture';

/** The ways on from the dashboard, in the order a company meets them. Presentation only. */
const GROUPS = [
  {
    title: 'Work',
    sections: [
      { href: ROUTES.jobs, icon: 'briefcase', title: 'Jobs', note: 'How many, and how far along' },
      { href: ROUTES.payouts, icon: 'wallet', title: 'Payouts', note: 'What Fixora has paid out' },
      {
        href: ROUTES.availability,
        icon: 'calendar',
        title: 'Availability',
        note: 'When your technicians can work',
      },
    ],
  },
  {
    title: 'People',
    sections: [
      {
        href: ROUTES.technicians,
        icon: 'team',
        title: 'Technicians',
        note: 'Your team and their progress',
      },
      { href: ROUTES.team, icon: 'key', title: 'Team and roles', note: 'Who can do what here' },
    ],
  },
  {
    title: 'Company',
    sections: [
      {
        href: ROUTES.profile,
        icon: 'building',
        title: 'Company profile',
        note: 'Your name and your agreement',
      },
      {
        href: ROUTES.serviceZones,
        icon: 'pin',
        title: 'Service areas',
        note: 'The places you serve',
      },
      {
        href: ROUTES.credentials,
        icon: 'badge',
        title: 'Credentials',
        note: 'Licences and certificates',
      },
      { href: ROUTES.insurance, icon: 'shield', title: 'Insurance', note: 'Your policies' },
    ],
  },
] as const;

/** What the dashboard shows for each organization view (FIX-CON-001 D-4, D-9). Presentation only. */
export function OrganizationView({
  view,
  retry,
}: {
  readonly view: OrgView;
  readonly retry: () => void;
}) {
  switch (view.phase) {
    case 'signed_out':
    case 'loading':
      return <StateView state="loading" />;
    case 'error':
      return (
        <StateView
          state={view.state}
          {...(view.reference === undefined ? {} : { reference: view.reference })}
          onRetry={retry}
        />
      );
    case 'none':
      return (
        <section aria-labelledby="no-org-heading" className="empty" data-state="no_organization">
          <span className="icon-chip" data-icon="building" aria-hidden="true" />
          <h1 id="no-org-heading">No organization yet</h1>
          <p>
            Your account is not part of a service company on Fixora, so there is nothing to show
            here. If you expected to see a company, ask your company administrator to invite you, or
            contact Fixora support.
          </p>
        </section>
      );
    case 'ambiguous':
      return (
        <section aria-labelledby="ambiguous-heading" className="empty" data-state="ambiguous">
          <span className="icon-chip" data-icon="building" aria-hidden="true" />
          <h1 id="ambiguous-heading">We could not choose your organization</h1>
          <p>
            Your account appears to belong to more than one service company, which this app does not
            support yet. Nothing is shown. Contact Fixora support.
          </p>
        </section>
      );
    case 'ready':
      return (
        <>
          <div className="welcome">
            <div>
              <h1 data-testid="organization-name">{view.name}</h1>
              <p className="lead">
                Your role: <span data-testid="organization-role">{ROLE_LABEL[view.role]}</span>
              </p>
              {ROLE_NOTE[view.role] === undefined ? null : <p>{ROLE_NOTE[view.role]}</p>}
            </div>
            <WorkPicture />
          </div>
          <div className="board">
            {GROUPS.map((group) => {
              const sections = group.sections.filter((section) =>
                offersSection(view.role, section.href),
              );
              return sections.length === 0 ? null : (
                <section key={group.title} aria-label={group.title}>
                  <h2>{group.title}</h2>
                  <ul>
                    {sections.map((section) => (
                      <li key={section.href}>
                        <Tile
                          href={section.href}
                          icon={section.icon}
                          title={section.title}
                          note={section.note}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </>
      );
  }
}
