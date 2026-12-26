'use client';

import Link from 'next/link';
import { useState } from 'react';

import { MAX_COMPANY_NAME_LENGTH, UUID, companyNameValid } from '../../lib/credentials/bodies';
import { NEW_COMPANY_SCOPE, createCompany } from '../../lib/credentials/credential-api';
import { COMPANY_CREATE_PERMISSION } from '../../lib/credentials/permissions';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { useShell } from '../../lib/shell-context';
import { CheckedField, NOT_AN_IDENTIFIER } from '../checked-field';
import { ActionPanel } from '../review/action-panel';
import { shortRef } from '../review/labels';
import { type DecisionContext, ONBOARDING_REPORTS, useRefusalHandler } from './decision-forms';

/**
 * The first onboarding leg, "Create the company" (`createContractor`; FIX-OPSW-007 Part 2, P2-3). A
 * repeat is safe only while this page keeps the request; after a reload a second try is a second
 * company, and no read finds a company by its name (G-OPSW-007-4). The screen cannot know that a
 * reload happened, so it warns before every creation.
 */
export const DUPLICATE_WARNING =
  'If you, or someone else, already tried to create this company and saw no answer, for example before this page was reloaded, the company may already exist. Fixora does not check the name and no screen finds a company by its name. Ask your lead to check the audit record before you create it again.';

export function CreateCompany({ context }: { readonly context: DecisionContext }) {
  const { permissions = [] } = useShell();
  const [name, setName] = useDraft(`${NEW_COMPANY_SCOPE}:name`);
  const [created, setCreated] = useState<string | undefined>(undefined);
  const action = useAction<CredentialRefusal>(ONBOARDING_REPORTS);
  const onRefusal = useRefusalHandler(context);
  if (!permissions.includes(COMPANY_CREATE_PERMISSION)) return null;
  const valid = companyNameValid(name);
  return (
    <section className="card single" aria-labelledby="new-company-title" data-section="new-company">
      <h2 id="new-company-title">Create a company</h2>
      {created === undefined ? null : (
        <p className="done" role="status" data-testid="company-created">
          The company was created. Its identifier is <code>{created}</code>; keep it, no screen
          finds a company by its name.{' '}
          <Link href={`/ops/credentials/companies/${created}`}>
            Open company {shortRef(created)}
          </Link>
        </p>
      )}
      <p className="notice" data-testid="company-may-exist">
        {DUPLICATE_WARNING}
      </p>
      {action.refusal?.effect === 'retry' ? (
        <p className="notice" role="status" data-testid="company-unanswered">
          No answer arrived, so the company may exist now. Confirm again on this page with the same
          name: the same request is sent and creates one company only. A changed name or a reloaded
          page makes it a new request, and possibly a second company.
        </p>
      ) : null}
      <ActionPanel
        id="create-company"
        title="Create the company"
        statement={`This creates a company named “${name.trim()}”. It has no administrator, no technician and no work until you invite someone. No screen deletes it. ${DUPLICATE_WARNING}`}
        valid={valid}
        action={action}
        onConfirm={() => {
          context.onNotice(undefined);
          setCreated(undefined);
          void action.run('create_company', () => createCompany(context.deps, name), {
            onOk: (company) => {
              setName('');
              setCreated(company.id);
            },
            onRefusal,
          });
        }}
      >
        <CheckedField
          id="company-name"
          label="Legal name of the company"
          value={name}
          invalid={name !== '' && !valid}
          error={`Use one line of at most ${String(MAX_COMPANY_NAME_LENGTH)} characters, not only spaces.`}
          onChange={setName}
        />
      </ActionPanel>
    </section>
  );
}

export function OpenCompany() {
  const [value, setValue] = useState('');
  const id = value.trim().toLowerCase();
  const valid = UUID.test(id);
  return (
    <form
      aria-label="Open a company by identifier"
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <CheckedField
        id="open-company"
        label="Company identifier"
        value={value}
        invalid={value !== '' && !valid}
        error={NOT_AN_IDENTIFIER}
        hint="The full identifier, as this page shows it when a company is created."
        onChange={setValue}
      />
      {valid ? (
        <Link
          href={`/ops/credentials/companies/${id}`}
          className="button secondary"
          data-testid="open-company-by-id"
        >
          Open company {shortRef(id)}
        </Link>
      ) : null}
    </form>
  );
}
