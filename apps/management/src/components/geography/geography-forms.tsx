'use client';

import { useState } from 'react';

import { isDisplayName } from '../../lib/geography/bodies';
import { useDraft } from '../../lib/commands/use-draft';
import type { ActionReportNames } from '../../lib/commands/use-action';
import { coverageChange, parseZips, zipText } from '../../lib/geography/coverage';
import {
  MARKETS_SCOPE,
  closeServiceRegion,
  openServiceRegion,
  renameCommunity,
  renameServiceRegion,
  replaceCoverage,
  updateMarket,
} from '../../lib/geography/geography-api';
import type { GeographyRefusal } from '../../lib/geography/refusals';
import { timeZoneOptions } from '../../lib/geography/time-zones';
import type { Community, Market, ServiceRegion } from '../../lib/geography/use-markets';
import {
  Command as CommonCommand,
  type FormContext as CommonFormContext,
  type Outcome as CommonOutcome,
  applied,
} from '../common/command';
import { ZipList } from './zip-list';

/**
 * The governed geography commands as confirmed forms (FIX-MGMT-002 D-4, D-5, D-7). Each form is keyed
 * by its record's version on the screen, so a re-read that changes the version starts it again (an
 * open confirmation closes). What was typed is kept in the draft store above the gate until the
 * command succeeds. The client holds no rule: the server decides every command.
 */

/** OD-W8-26 A: the section 15 name of a configuration change; the action is the closed state. */
export const MARKET_REPORTS: ActionReportNames = Object.freeze({
  ok: 'market_configuration_changed',
  failed: 'market_action',
  route: '/manage/markets',
});

export type Outcome = CommonOutcome<GeographyRefusal>;
export type FormContext = CommonFormContext<GeographyRefusal>;

/** One confirmed geography command (the common `Command` with this screen's report names). */
function Command<T>(
  props: Omit<Parameters<typeof CommonCommand<T, GeographyRefusal>>[0], 'reports'>,
) {
  return <CommonCommand<T, GeographyRefusal> {...props} reports={MARKET_REPORTS} />;
}

function NameField({
  id,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const invalid = value !== '' && !isDisplayName(value);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {invalid ? (
        <p className="field-error" id={`${id}-error`}>
          A name has 1 to 120 characters.
        </p>
      ) : null}
    </>
  );
}

/** `updateMarket`: the display name, the time zone, or both. */
export function MarketForm({
  context,
  market,
}: {
  readonly context: FormContext;
  readonly market: Market;
}) {
  const id = `market-${market.market_id}`;
  const [name, setName, resetName] = useDraft(
    `${MARKETS_SCOPE}:market-name:${market.market_id}`,
    market.display_name,
  );
  const [zone, setZone, resetZone] = useDraft(
    `${MARKETS_SCOPE}:market-zone:${market.market_id}`,
    market.time_zone,
  );
  const [zones] = useState(() => timeZoneOptions(market.time_zone));
  const trimmed = name.trim();
  const nameChanged = trimmed !== market.display_name;
  const zoneChanged = zone !== market.time_zone;
  const valid = (nameChanged || zoneChanged) && isDisplayName(name);
  const statement = (
    <>
      <p>This changes the market &quot;{market.display_name}&quot;:</p>
      <ul>
        {nameChanged ? (
          <li>
            its name from &quot;{market.display_name}&quot; to &quot;{trimmed}&quot;
          </li>
        ) : null}
        {zoneChanged ? (
          <li>
            its time zone from {market.time_zone} to {zone}, used for the market&apos;s local times
          </li>
        ) : null}
      </ul>
      <p>It is recorded with your account in the audit log and takes effect at once.</p>
    </>
  );
  return (
    <Command
      context={context}
      id={id}
      reportAs="update_market"
      operation="updateMarket"
      reason={null}
      title={`Change the name or time zone of "${market.display_name}"`}
      level={3}
      statement={statement}
      valid={valid}
      send={() =>
        updateMarket(context.deps, market.market_id, market.version, {
          displayName: nameChanged ? trimmed : undefined,
          timeZone: zoneChanged ? zone : undefined,
        })
      }
      done={(data, replayed) => {
        resetName();
        resetZone();
        return {
          title: 'The market was saved',
          detail: `"${data.display_name}", time zone ${data.time_zone}.${applied(replayed)}`,
        };
      }}
    >
      <NameField
        id={`${id}-name`}
        label={`Name of market "${market.display_name}"`}
        value={name}
        onChange={setName}
      />
      <label htmlFor={`${id}-zone`}>Time zone of market &quot;{market.display_name}&quot;</label>
      <select
        id={`${id}-zone`}
        value={zone}
        onChange={(event) => {
          setZone(event.target.value);
        }}
      >
        {zones.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </Command>
  );
}

/** `renameServiceRegion`. */
export function RegionNameForm({
  context,
  region,
}: {
  readonly context: FormContext;
  readonly region: ServiceRegion;
}) {
  const id = `region-name-${region.service_region_id}`;
  const [name, setName, resetName] = useDraft(
    `${MARKETS_SCOPE}:region-name:${region.service_region_id}`,
    region.display_name,
  );
  const trimmed = name.trim();
  return (
    <Command
      context={context}
      id={id}
      reportAs="rename_service_region"
      operation="renameServiceRegion"
      reason={null}
      title={`Rename the region "${region.display_name}"`}
      statement={
        <p>
          This renames the service region &quot;{region.display_name}&quot; to &quot;{trimmed}
          &quot;. It is recorded with your account in the audit log.
        </p>
      }
      valid={isDisplayName(name) && trimmed !== region.display_name}
      send={() =>
        renameServiceRegion(context.deps, region.service_region_id, region.version, trimmed)
      }
      done={(data, replayed) => {
        resetName();
        return {
          title: 'The region was renamed',
          detail: `It is now "${data.display_name}".${applied(replayed)}`,
        };
      }}
    >
      <NameField
        id={`${id}-input`}
        label={`Name of region "${region.display_name}"`}
        value={name}
        onChange={setName}
      />
    </Command>
  );
}

/** `openServiceRegion` or `closeServiceRegion`: the one move the region's state allows. */
export function RegionStateForm({
  context,
  region,
}: {
  readonly context: FormContext;
  readonly region: ServiceRegion;
}) {
  const opening = region.status === 'CLOSED';
  const id = `region-state-${region.service_region_id}`;
  return (
    <Command
      context={context}
      id={id}
      reportAs={opening ? 'open_service_region' : 'close_service_region'}
      operation={opening ? 'openServiceRegion' : 'closeServiceRegion'}
      reason={null}
      title={`${opening ? 'Open' : 'Close'} the region "${region.display_name}"`}
      statement={
        opening ? (
          <p>
            This opens &quot;{region.display_name}&quot;: from the next serviceability check its{' '}
            {String(region.postal_codes.length)} ZIP codes are served. Opening a real region is the
            founder&apos;s launch decision (FD-01). It is recorded with your account in the audit
            log.
          </p>
        ) : (
          <p>
            This closes &quot;{region.display_name}&quot;: from the next serviceability check its{' '}
            {String(region.postal_codes.length)} ZIP codes are not served. Homes keep the market
            recorded on them. It is recorded with your account in the audit log.
          </p>
        )
      }
      valid
      send={() =>
        opening
          ? openServiceRegion(context.deps, region.service_region_id, region.version)
          : closeServiceRegion(context.deps, region.service_region_id, region.version)
      }
      done={(data, replayed) => ({
        title: data.status === 'OPEN' ? 'The region is open' : 'The region is closed',
        detail: `"${data.display_name}".${applied(replayed)}`,
      })}
    />
  );
}

/**
 * `updateServiceRegionCoverage` (D-7): the new list with what it adds and removes shown before it is
 * sent, and re-applying the current list as the documented repair for homes with no market (plan M5).
 * After a replace, the list it replaced can be put back as a new replace (FIX-MGMT-014 D-6).
 */
export function CoverageForm({
  context,
  region,
}: {
  readonly context: FormContext;
  readonly region: ServiceRegion;
}) {
  const id = `coverage-${region.service_region_id}`;
  const [text, setText, resetText] = useDraft(
    `${MARKETS_SCOPE}:coverage-text:${region.service_region_id}`,
    zipText(region.postal_codes),
  );
  // the list this visit's last replace took away (FIX-MGMT-014 D-6; OD-W8-22 A): offered back as an
  // ordinary replace, kept in memory as drafts are; no read returns an earlier list (G-MGMT-014-1)
  const [earlier, setEarlier] = useDraft(
    `${MARKETS_SCOPE}:coverage-earlier:${region.service_region_id}`,
  );
  const earlierCodes = parseZips(earlier).codes;
  const earlierChange = coverageChange(region.postal_codes, earlierCodes);
  const canPutBack =
    earlier !== '' &&
    text !== earlier &&
    (earlierChange.added.length > 0 || earlierChange.removed.length > 0);
  const parsed = parseZips(text);
  const change = coverageChange(region.postal_codes, parsed.codes);
  const changed = change.added.length > 0 || change.removed.length > 0;
  const invalid = parsed.invalid.length > 0;
  const answer = (
    data: ServiceRegion | Omit<ServiceRegion, 'communities'>,
    replayed: boolean,
    reapplied: boolean,
  ) => {
    const answered = coverageChange(region.postal_codes, data.postal_codes);
    // a list typed in the replace field is kept when the current list is applied again
    if (!reapplied) {
      // a replayed answer to a form already showing the new list has no earlier list to offer
      const unchanged = replayed && zipText(region.postal_codes) === zipText(data.postal_codes);
      if (!unchanged) setEarlier(zipText(region.postal_codes));
      resetText();
    }
    return {
      title: reapplied ? 'The current list was applied again' : 'The ZIP coverage was replaced',
      detail: (
        <>
          <p>
            &quot;{data.display_name}&quot; now covers {String(data.postal_codes.length)} ZIP codes
            (coverage version {String(data.coverage_version)}).{applied(replayed)} The server does
            not say how many homes received a market; the audit log records each one.
          </p>
          <ZipList label="Added" codes={answered.added} />
          <ZipList label="Removed" codes={answered.removed} />
        </>
      ),
    };
  };
  return (
    <>
      <Command
        context={context}
        id={id}
        reportAs="replace_coverage"
        operation="updateServiceRegionCoverage"
        reason={null}
        title={`Replace the ZIP coverage of "${region.display_name}"`}
        statement={
          <>
            <p>
              This replaces the ZIP coverage of &quot;{region.display_name}&quot; (now{' '}
              {String(region.postal_codes.length)} codes) with {String(parsed.codes.length)} codes:
            </p>
            <ZipList label="Added" codes={change.added} />
            <ZipList label="Removed" codes={change.removed} />
            <p>
              It takes effect on the next serviceability check. A home with no market whose ZIP is
              now covered gets this region&apos;s market; a market already recorded on a home is
              never changed, so a removed ZIP keeps its homes&apos; markets. A ZIP of another region
              is refused.
            </p>
          </>
        }
        valid={changed && !invalid}
        send={() =>
          replaceCoverage(context.deps, region.service_region_id, region.version, parsed.codes)
        }
        done={(data, replayed) => answer(data, replayed, false)}
      >
        <label htmlFor={`${id}-zips`}>
          ZIP codes of &quot;{region.display_name}&quot; (five digits each, separated by spaces,
          commas or lines)
        </label>
        <textarea
          id={`${id}-zips`}
          rows={6}
          value={text}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-error` : undefined}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        {invalid ? (
          <p className="field-error" id={`${id}-error`}>
            Not a five-digit ZIP code: {parsed.invalid.join(', ')}
          </p>
        ) : null}
        {canPutBack ? (
          <p className="help put-back">
            <button
              type="button"
              className="secondary"
              data-testid={`${id}-put-back`}
              onClick={() => {
                setText(earlier);
                // the button is gone once the field holds the list: the field takes focus
                document.getElementById(`${id}-zips`)?.focus();
              }}
            >
              Put back the list from before your change ({String(earlierCodes.length)} codes)
            </button>{' '}
            It fills the field above; you review and confirm it as a new change.
          </p>
        ) : null}
      </Command>
      <Command
        context={context}
        id={`reapply-${region.service_region_id}`}
        reportAs="reapply_coverage"
        operation="updateServiceRegionCoverage"
        reason={null}
        title={`Apply the current list of "${region.display_name}" again`}
        statement={
          <p>
            This sends the current {String(region.postal_codes.length)} ZIP codes of &quot;
            {region.display_name}&quot; again, unchanged, as the next coverage version. It is the
            repair for homes created before their ZIP was covered: each home with no market whose
            ZIP this region covers gets the region&apos;s market. A market already recorded on a
            home is never changed.
          </p>
        }
        valid
        send={() =>
          replaceCoverage(
            context.deps,
            region.service_region_id,
            region.version,
            region.postal_codes,
            'reapply',
          )
        }
        done={(data, replayed) => answer(data, replayed, true)}
      />
    </>
  );
}

/** `renameCommunity`. */
export function CommunityForm({
  context,
  community,
}: {
  readonly context: FormContext;
  readonly community: Community;
}) {
  const id = `community-${community.community_id}`;
  const [name, setName, resetName] = useDraft(
    `${MARKETS_SCOPE}:community-name:${community.community_id}`,
    community.display_name,
  );
  const trimmed = name.trim();
  return (
    <Command
      context={context}
      id={id}
      reportAs="rename_community"
      operation="renameCommunity"
      reason={null}
      title={`Rename the community "${community.display_name}"`}
      statement={
        <p>
          This renames the community &quot;{community.display_name}&quot; to &quot;{trimmed}&quot;.
          It is recorded with your account in the audit log.
        </p>
      }
      valid={isDisplayName(name) && trimmed !== community.display_name}
      send={() => renameCommunity(context.deps, community.community_id, community.version, trimmed)}
      done={(data, replayed) => {
        resetName();
        return {
          title: 'The community was renamed',
          detail: `It is now "${data.display_name}".${applied(replayed)}`,
        };
      }}
    >
      <NameField
        id={`${id}-input`}
        label={`Name of community "${community.display_name}"`}
        value={name}
        onChange={setName}
      />
    </Command>
  );
}
