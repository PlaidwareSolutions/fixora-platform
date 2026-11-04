import type { ReactNode } from 'react';

import type { IconName, ProvenanceLabel } from '../../lib/property-dashboard/provenance';

/**
 * Provenance label: text plus an icon with a text alternative; colour never carries the meaning
 * (FIX-HO-003 D3, D12). The icon shapes differ per category, and `globals.css` gives each tone its own border pattern
 * (solid, dashed, dotted, double), so the four read apart in grayscale.
 */
const ICONS: Readonly<Record<IconName, ReactNode>> = {
  person: <circle cx="8" cy="5" r="3" />,
  sparkle: <path d="M8 1l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" />,
  template: <rect x="2" y="2" width="12" height="12" strokeDasharray="3 2" fill="none" />,
  check: <path d="M2 8l4 4 8-9" fill="none" strokeWidth="2.5" />,
  question: <path d="M5 5a3 3 0 116 0c0 2-3 2-3 5M8 13v1" fill="none" strokeWidth="2" />,
};

export function ProvenanceIcon({ label }: { readonly label: ProvenanceLabel }) {
  return (
    <svg
      className="prov-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      role="img"
      aria-label={label.iconLabel}
      data-icon={label.icon}
      stroke="currentColor"
      fill="currentColor"
    >
      {ICONS[label.icon]}
    </svg>
  );
}

export function ProvenanceBadge({
  label,
  statusBadge,
}: {
  readonly label: ProvenanceLabel;
  readonly statusBadge?: string | undefined;
}) {
  return (
    <span className="prov">
      <span className={`prov-label prov-${label.tone}`} data-tone={label.tone}>
        <ProvenanceIcon label={label} />
        <span>{label.text}</span>
      </span>
      {statusBadge === undefined ? null : (
        <strong className="prov-status" data-testid="status-badge">
          {statusBadge}
        </strong>
      )}
    </span>
  );
}
