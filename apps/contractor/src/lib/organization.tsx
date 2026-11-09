'use client';

import { type ApiResult, createCorrelation } from '@fixora/api-client';
import { type ReactNode, createContext, useContext } from 'react';

import { useServices, useSessionState } from './app-context';
import { type OrgView, deriveContext, resolveView } from './org-context';
import { useLoad } from './use-server';

/**
 * The organization context provider (FIX-CON-001 D-2 to D-4). The context is read from the server
 * each time the person signs in: `getOrganizationMemberships` for who and which role, then
 * `getContractor` for the company's name. Nothing is stored in the browser, so a different person
 * on the same tab never sees a previous organization: the resolver is mounted only while a session
 * exists and is keyed by the session epoch. While signed out nothing is called.
 */

const SIGNED_OUT: OrgView = Object.freeze({ phase: 'signed_out' });

interface OrganizationValue {
  readonly view: OrgView;
  readonly retry: () => void;
}

const OrganizationContext = createContext<OrganizationValue>({
  view: SIGNED_OUT,
  retry: () => undefined,
});

export function useOrganization(): OrganizationValue {
  return useContext(OrganizationContext);
}

function Resolver({ children }: { readonly children: ReactNode }) {
  const { api } = useServices();
  const memberships = useLoad(
    (correlationId) => api.call('getOrganizationMemberships', { correlationId }),
    'memberships',
  );
  const derived =
    memberships.result.phase === 'success'
      ? deriveContext(memberships.result.data.memberships)
      : undefined;
  const organizationId = derived?.kind === 'organization' ? derived.organizationId : undefined;
  const company = useLoad<{ readonly legal_name: string } | undefined>(
    (correlationId): Promise<ApiResult<{ readonly legal_name: string } | undefined>> =>
      organizationId === undefined
        ? Promise.resolve({
            ok: true as const,
            status: 200,
            data: undefined,
            replayed: false,
            correlationId: createCorrelation().correlationId,
          })
        : api.call('getContractor', { params: { contractorId: organizationId }, correlationId }),
    `company:${organizationId ?? 'none'}`,
  );
  const view = resolveView(
    memberships.result.phase === 'success'
      ? { phase: 'success', data: memberships.result.data.memberships }
      : memberships.result,
    company.result,
  );
  const retry = () => {
    memberships.retry();
    company.retry();
  };
  return (
    <OrganizationContext.Provider value={{ view, retry }}>{children}</OrganizationContext.Provider>
  );
}

export function OrganizationProvider({ children }: { readonly children: ReactNode }) {
  const state = useSessionState();
  const signedIn = state.status === 'signed_in' || state.status === 'session_expired';
  if (!signedIn) {
    return (
      <OrganizationContext.Provider value={{ view: SIGNED_OUT, retry: () => undefined }}>
        {children}
      </OrganizationContext.Provider>
    );
  }
  return <Resolver key={state.epoch ?? 0}>{children}</Resolver>;
}
