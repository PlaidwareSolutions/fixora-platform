'use client';

import type {
  ContractorResponse,
  EligibilityBlockResponse,
  OverrideHistoryEntry,
  SupplyCredentialResponse,
  TechnicianActivationReviewResponse,
  TechnicianAvailabilityResponse,
  TechnicianEligibilityResponse,
  TechnicianResponse,
  TradeResponse,
} from '@fixora/api-client';
import { usePageRead } from '@fixora/staff-shell';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { holdsAny } from '../access';
import { useServices } from '../app-context';
import { useReviewDeps } from '../review/use-review-data';
import { useShell } from '../shell-context';
import {
  type CredentialDeps,
  type CredentialResult,
  type QueueStatus,
  readAvailability,
  readBlocks,
  readCompany,
  readCompanyTechnicians,
  readContractorCredentials,
  readEligibility,
  readOverrideHistory,
  readQueue,
  readTechnician,
  readTechnicianCredentials,
  readTechnicianSkills,
  readTrades,
} from './credential-api';
import { COMPANY_READ_PERMISSION } from './permissions';
import type { CredentialRefusal } from './refusals';

/**
 * The reads of the credential review screens (FIX-OPSW-007 D-3). Read when the screen opens, when
 * the tab becomes visible again, when the browser comes back online and on a refresh; there is no
 * timer. A failed re-read keeps what is shown and says so (`stale`), and actions are switched off
 * until a read answers again. While the browser is offline actions are off too, and coming back
 * online reads again before they return (specification section 11, amendment A-43). Nothing is
 * cached anywhere else.
 */

export const useCredentialDeps = (): CredentialDeps | undefined => useReviewDeps();

function useRefreshTriggers(refresh: () => void): boolean {
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && !navigator.onLine,
  );
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    const onOnline = (): void => {
      setOffline(false);
      refresh();
    };
    const onOffline = (): void => {
      setOffline(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refresh]);
  return offline;
}

const nothing = (): void => undefined;

export type Loaded<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly data: T; readonly stale?: CredentialRefusal }
  | { readonly phase: 'failed'; readonly refusal: CredentialRefusal };

export interface ReadState<T> {
  readonly state: Loaded<T>;
  readonly refresh: () => void;
  /** A read is in flight. */
  readonly busy: boolean;
  readonly offline: boolean;
}

/** One read that may be repeated; the latest answer wins, a failure after a success is `stale`. */
function useRead<T>(
  deps: CredentialDeps | undefined,
  read: ((deps: CredentialDeps) => Promise<CredentialResult<T>>) | undefined,
  reportRoute: string,
  /** `read` changes with each read of the page, which has these triggers: then it has none itself. */
  follows = false,
): ReadState<T> {
  const { reporter } = useServices();
  const [state, setState] = useState<Loaded<T>>({ phase: 'loading' });
  const [tick, setTick] = useState(0);
  // with the read it answers: a read that changes, such as a longer list, is under way until answered
  const [answered, setAnswered] = useState<{ readonly read: typeof read; readonly tick: number }>();
  const latest = useRef(0);
  const refresh = useCallback(() => {
    setTick((value) => value + 1);
  }, []);
  const offline = useRefreshTriggers(follows ? nothing : refresh);

  useEffect(() => {
    if (deps === undefined || read === undefined) return;
    const run = ++latest.current;
    void read(deps).then((result) => {
      if (run !== latest.current) return;
      setAnswered({ read, tick });
      if (result.ok) {
        setState({ phase: 'ready', data: result.data });
        return;
      }
      const { refusal } = result;
      reporter.report({
        kind: 'error',
        name: 'credential_load_failed',
        route: reportRoute,
        state: refusal.id,
        correlationId: refusal.reference,
      });
      setState((previous) =>
        previous.phase === 'ready'
          ? { phase: 'ready', data: previous.data, stale: refusal }
          : { phase: 'failed', refusal },
      );
    });
  }, [deps, read, tick, reporter, reportRoute]);

  const busy =
    deps !== undefined &&
    read !== undefined &&
    !(answered?.read === read && answered.tick === tick);
  usePageRead(
    busy,
    state.phase === 'failed' || (state.phase === 'ready' && state.stale !== undefined),
  );
  return { state, refresh, busy, offline };
}

// the queue ------------------------------------------------------------------------------------------

export interface QueuePage {
  readonly items: TechnicianActivationReviewResponse['items'];
  readonly nextAfter: string | null;
}

/**
 * The review queue: the first page for the chosen status, then further pages appended on request
 * ("Show more"). A refresh starts again from the first page, so nothing shown is older than the read.
 */
export function useQueue(status: QueueStatus | undefined): ReadState<QueuePage> & {
  readonly more: () => void;
  readonly moreBusy: boolean;
  readonly moreRefusal: CredentialRefusal | undefined;
} {
  const deps = useCredentialDeps();
  const read = useCallback(
    (d: CredentialDeps) =>
      readQueue(d, { status }).then((result): CredentialResult<QueuePage> =>
        result.ok
          ? {
              ok: true,
              replayed: false,
              data: { items: result.data.items, nextAfter: result.data.next_after },
            }
          : result,
      ),
    [status],
  );
  const { reporter } = useServices();
  const base = useRead(deps, read, '/ops/credentials');
  // the pages appended to one first page; a new first page (a refresh) drops them
  const first = base.state.phase === 'ready' ? base.state.data : undefined;
  const [extra, setExtra] = useState<
    { readonly of: QueuePage; readonly page: QueuePage } | undefined
  >(undefined);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreRefusal, setMoreRefusal] = useState<
    { readonly of: QueuePage; readonly refusal: CredentialRefusal } | undefined
  >(undefined);
  const appended = extra !== undefined && extra.of === first ? extra.page : undefined;

  const shown: Loaded<QueuePage> = useMemo(
    () =>
      base.state.phase === 'ready' && appended !== undefined
        ? {
            ...base.state,
            data: {
              items: [...base.state.data.items, ...appended.items],
              nextAfter: appended.nextAfter,
            },
          }
        : base.state,
    [base.state, appended],
  );

  const more = useCallback(() => {
    if (deps === undefined || first === undefined || shown.phase !== 'ready') return;
    const after = shown.data.nextAfter;
    if (after === null) return;
    setMoreBusy(true);
    setMoreRefusal(undefined);
    void readQueue(deps, { after, status }).then((result) => {
      setMoreBusy(false);
      if (!result.ok) {
        reporter.report({
          kind: 'error',
          name: 'credential_load_failed',
          route: '/ops/credentials',
          state: result.refusal.id,
          correlationId: result.refusal.reference,
        });
        setMoreRefusal({ of: first, refusal: result.refusal });
        return;
      }
      setExtra((previous) => ({
        of: first,
        page: {
          items: [...(previous?.of === first ? previous.page.items : []), ...result.data.items],
          nextAfter: result.data.next_after,
        },
      }));
    });
  }, [deps, first, shown, status, reporter]);

  return {
    ...base,
    state: shown,
    more,
    moreBusy,
    moreRefusal:
      moreRefusal !== undefined && moreRefusal.of === first ? moreRefusal.refusal : undefined,
  };
}

// the workbench --------------------------------------------------------------------------------------

export interface WorkbenchData {
  readonly technician: TechnicianResponse;
  readonly technicianCredentials: readonly SupplyCredentialResponse[];
  readonly companyCredentials: readonly SupplyCredentialResponse[];
  readonly eligibility: TechnicianEligibilityResponse;
  readonly blocks: {
    readonly technician: readonly EligibilityBlockResponse[];
    readonly contractor: readonly EligibilityBlockResponse[];
  };
  readonly history: {
    readonly technician: readonly OverrideHistoryEntry[];
    readonly contractor: readonly OverrideHistoryEntry[];
  };
}

/** Every read of one technician's workbench, all or nothing (D-3). */
export async function readWorkbench(
  deps: CredentialDeps,
  technicianId: string,
): Promise<CredentialResult<WorkbenchData>> {
  const technician = await readTechnician(deps, technicianId);
  if (!technician.ok) return technician;
  const contractorId = technician.data.contractor_id;
  const [credentials, company, eligibility, blocksT, blocksC, historyT, historyC] =
    await Promise.all([
      readTechnicianCredentials(deps, technicianId),
      readContractorCredentials(deps, contractorId),
      readEligibility(deps, technicianId),
      readBlocks(deps, 'technician', technicianId),
      readBlocks(deps, 'contractor', contractorId),
      readOverrideHistory(deps, 'technician', technicianId),
      readOverrideHistory(deps, 'contractor', contractorId),
    ]);
  // the first refusal wins, in a fixed order, so the screen names one cause
  if (!credentials.ok) return credentials;
  if (!company.ok) return company;
  if (!eligibility.ok) return eligibility;
  if (!blocksT.ok) return blocksT;
  if (!blocksC.ok) return blocksC;
  if (!historyT.ok) return historyT;
  if (!historyC.ok) return historyC;
  return {
    ok: true,
    replayed: false,
    data: {
      technician: technician.data,
      technicianCredentials: credentials.data.credentials,
      companyCredentials: company.data.credentials,
      eligibility: eligibility.data,
      blocks: { technician: blocksT.data.blocks, contractor: blocksC.data.blocks },
      history: { technician: historyT.data.overrides, contractor: historyC.data.overrides },
    },
  };
}

export function useWorkbench(technicianId: string | undefined): ReadState<WorkbenchData> {
  const deps = useCredentialDeps();
  const read = useCallback(
    (d: CredentialDeps) =>
      technicianId === undefined
        ? Promise.resolve<CredentialResult<WorkbenchData>>({
            ok: false,
            refusal: { id: 'technician_not_found', effect: 'keep', reference: '' },
          })
        : readWorkbench(d, technicianId),
    [technicianId],
  );
  return useRead(deps, read, '/ops/credentials');
}

// the company (Part 2) -------------------------------------------------------------------------------

export interface CompanyData {
  /** The identifier the page was opened with; every section is read by it. */
  readonly contractorId: string;
  /** `not_permitted`: this account may not read the company, so its name is not known (G-OPSW-007-7). */
  readonly company: ContractorResponse | 'not_permitted';
  readonly credentials: readonly SupplyCredentialResponse[];
  readonly blocks: readonly EligibilityBlockResponse[];
  readonly history: readonly OverrideHistoryEntry[];
}

/**
 * Every read of one company's page but its technicians, all or nothing (P2-5), with one exception: an
 * account that may review credentials but not read the company sees the rest (G-OPSW-007-7). Without
 * the key the company is not asked for: a request known to be refused would count among the server's
 * denials. The server still decides: its refusal for exactly the missing permission is taken the same
 * way, for a key withdrawn meanwhile.
 */
export async function readCompanyPage(
  deps: CredentialDeps,
  contractorId: string,
  /** Whether the server's list for this session holds `contractor.read`. */
  mayReadCompany: boolean,
): Promise<CredentialResult<CompanyData>> {
  const company = mayReadCompany ? await readCompany(deps, contractorId) : undefined;
  if (company?.ok === false && company.refusal.permissionMissing !== true) return company;
  const [credentials, blocks, history] = await Promise.all([
    readContractorCredentials(deps, contractorId),
    readBlocks(deps, 'contractor', contractorId),
    readOverrideHistory(deps, 'contractor', contractorId),
  ]);
  if (!credentials.ok) return credentials;
  if (!blocks.ok) return blocks;
  if (!history.ok) return history;
  return {
    ok: true,
    replayed: false,
    data: {
      contractorId,
      company: company?.ok === true ? company.data : 'not_permitted',
      credentials: credentials.data.credentials,
      blocks: blocks.data.blocks,
      history: history.data.overrides,
    },
  };
}

export function useCompany(contractorId: string | undefined): ReadState<CompanyData> {
  const deps = useCredentialDeps();
  const { permissions = [] } = useShell();
  const mayReadCompany = holdsAny(permissions, COMPANY_READ_PERMISSION);
  const read = useCallback(
    (d: CredentialDeps) =>
      contractorId === undefined
        ? Promise.resolve<CredentialResult<CompanyData>>({
            ok: false,
            refusal: { id: 'contractor_not_found', effect: 'keep', reference: '' },
          })
        : readCompanyPage(d, contractorId, mayReadCompany),
    [contractorId, mayReadCompany],
  );
  return useRead(deps, read, '/ops/credentials');
}

export interface CompanyTechnicians {
  readonly technicians: readonly TechnicianResponse[];
  readonly more: boolean;
}

/** The first `pages` pages of a company's technicians, read together so no two ages are mixed. */
export async function readTechnicianPages(
  deps: CredentialDeps,
  contractorId: string,
  pages: number,
): Promise<CredentialResult<CompanyTechnicians>> {
  const technicians: TechnicianResponse[] = [];
  let after: string | undefined;
  for (let page = 0; page < pages; page += 1) {
    const answer = await readCompanyTechnicians(deps, contractorId, after);
    if (!answer.ok) return answer;
    technicians.push(...answer.data.technicians);
    if (answer.data.next_after === null) {
      return { ok: true, replayed: false, data: { technicians, more: false } };
    }
    after = answer.data.next_after;
  }
  return { ok: true, replayed: false, data: { technicians, more: true } };
}

/** Read again whenever `company`, the page's own read, is a new one: Refresh reads both. */
export function useCompanyTechnicians(
  contractorId: string,
  company: CompanyData,
): ReadState<CompanyTechnicians> & {
  readonly showMore: () => void;
} {
  const deps = useCredentialDeps();
  const [pages, setPages] = useState(1);
  const read = useCallback(
    (d: CredentialDeps) => readTechnicianPages(d, contractorId, pages),
    // the page's read is a reason to read again, not an input of the read
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [contractorId, pages, company],
  );
  const showMore = useCallback(() => {
    setPages((value) => value + 1);
  }, []);
  return { ...useRead(deps, read, '/ops/credentials', true), showMore };
}

// the skills (Part 2) --------------------------------------------------------------------------------

export interface SkillsData {
  /** The version the set was read at: the one a revision must name. */
  readonly version: number;
  readonly held: readonly string[];
  readonly trades: readonly TradeResponse[];
}

/** Read again whenever the technician is: after a command, and with the page's "Refresh". */
export function useSkills(technicianId: string, record: WorkbenchData): ReadState<SkillsData> {
  const deps = useCredentialDeps();
  const read = useCallback(
    async (d: CredentialDeps): Promise<CredentialResult<SkillsData>> => {
      const [skills, trades] = await Promise.all([
        readTechnicianSkills(d, technicianId),
        readTrades(d),
      ]);
      if (!skills.ok) return skills;
      if (!trades.ok) return trades;
      return {
        ok: true,
        replayed: false,
        data: {
          version: skills.data.version,
          held: skills.data.skill_ids,
          trades: trades.data.trades,
        },
      };
    },
    // the page's read is a reason to read again, not an input of the read
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [technicianId, record],
  );
  return useRead(deps, read, '/ops/credentials', true);
}

// when the technician can work (AC-1) ----------------------------------------------------------------

export type AvailabilityData = TechnicianAvailabilityResponse;

/** Read again whenever the technician is: after a command, and with the page's "Refresh". */
export function useAvailability(
  technicianId: string,
  record: WorkbenchData,
): ReadState<AvailabilityData> {
  const deps = useCredentialDeps();
  const read = useCallback(
    (d: CredentialDeps) => readAvailability(d, technicianId),
    // the page's read is a reason to read again, not an input of the read
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [technicianId, record],
  );
  return useRead(deps, read, '/ops/credentials', true);
}
