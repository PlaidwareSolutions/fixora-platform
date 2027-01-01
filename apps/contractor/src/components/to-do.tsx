'use client';

import type {
  ContractorAgreementResponse,
  ContractorCredentialsResponse,
  OwnPayeeSetupResponse,
  SupplyServiceZonesResponse,
  TechniciansResponse,
} from '@fixora/api-client';

import Link from 'next/link';

import { useServices } from '../lib/app-context';
import { ROUTES } from '../lib/routes';
import { type ToDo, toDosOf } from '../lib/to-do';
import { useLoad } from '../lib/use-server';
import { Tile } from './tile';

/**
 * The dashboard's to-do list: what waits for the company, each item a link to the page where it is
 * done. It says "nothing" only when every read was answered; after a failed read it says so and
 * offers to try again, and still shows what the other reads found.
 */
export function ToDoView({
  items,
  phase,
  onRetry,
}: {
  readonly items: readonly ToDo[];
  /** `incomplete`: at least one read failed. */
  readonly phase: 'loading' | 'complete' | 'incomplete';
  readonly onRetry: () => void;
}) {
  return (
    <div className="board to-do" data-testid="to-do" data-phase={phase}>
      <section aria-label="What to do next">
        <h2>What to do next</h2>
        {items.length === 0 ? null : (
          <ul>
            {items.map((item) => (
              <li key={item.key} data-testid="to-do-item">
                <Tile href={item.href} icon={item.icon} title={item.title} note={item.note} />
              </li>
            ))}
          </ul>
        )}
        <p role="status" aria-live="polite">
          {phase === 'loading'
            ? 'Checking what is waiting for you.'
            : phase === 'incomplete'
              ? 'We could not check everything just now.'
              : items.length === 0
                ? "Nothing is waiting for your company's agreement, credentials, insurance or service areas. Open a technician to see whether they can take jobs."
                : ''}
        </p>
        {phase === 'complete' && items.length === 0 ? (
          <p>
            <Link href={ROUTES.technicians}>See your technicians</Link>
          </p>
        ) : null}
        {phase === 'incomplete' ? (
          <button type="button" className="secondary" onClick={onRetry}>
            Try again
          </button>
        ) : null}
      </section>
    </div>
  );
}

/** Reads what the company's own pages read, for the signed-in administrator. */
export function ToDoList({ contractorId }: { readonly contractorId: string }) {
  const { api } = useServices();
  const params = { contractorId };
  const agreement = useLoad<ContractorAgreementResponse>(
    (correlationId) => api.call('getContractorAgreement', { params, correlationId }),
    `to-do-agreement:${contractorId}`,
  );
  const credentials = useLoad<ContractorCredentialsResponse>(
    (correlationId) => api.call('listContractorCredentials', { params, correlationId }),
    `to-do-credentials:${contractorId}`,
  );
  const zones = useLoad<SupplyServiceZonesResponse>(
    (correlationId) => api.call('getContractorServiceZones', { params, correlationId }),
    `to-do-zones:${contractorId}`,
  );
  const technicians = useLoad<TechniciansResponse>(
    (correlationId) => api.call('listTechnicians', { params, query: {}, correlationId }),
    `to-do-technicians:${contractorId}`,
  );
  const paymentSetup = useLoad<OwnPayeeSetupResponse>(
    (correlationId) => api.call('getOwnPayeeSetup', { params, correlationId }),
    `to-do-payment-setup:${contractorId}`,
  );
  const reads = [agreement, credentials, zones, technicians, paymentSetup];
  const phase = reads.some(({ result }) => result.phase === 'loading')
    ? 'loading'
    : reads.some(({ result }) => result.phase === 'error')
      ? 'incomplete'
      : 'complete';
  const items = toDosOf({
    agreement: agreement.result.phase === 'success' ? agreement.result.data : undefined,
    credentials:
      credentials.result.phase === 'success' ? credentials.result.data.credentials : undefined,
    zones: zones.result.phase === 'success' ? zones.result.data.zones : undefined,
    paymentStep:
      paymentSetup.result.phase === 'success' ? paymentSetup.result.data.next_step : undefined,
    technicians:
      technicians.result.phase === 'success' ? technicians.result.data.technicians : undefined,
    moreTechnicians:
      technicians.result.phase === 'success' && technicians.result.data.next_after !== null,
  });
  return (
    <ToDoView
      // the whole list appears at once, so nothing moves under the pointer
      items={phase === 'loading' ? [] : items}
      phase={phase}
      onRetry={() => {
        for (const read of reads) if (read.result.phase === 'error') read.retry();
      }}
    />
  );
}
