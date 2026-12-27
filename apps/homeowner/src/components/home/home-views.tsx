import Link from 'next/link';

import { type PassportProgress, passportText } from '../../lib/services/passport';
import type { ServiceHome } from '../../lib/services/load';
import { ROUTES } from '../../lib/routes';
import { tradeName } from '../../lib/services/words';
import { HousePicture } from '../house-picture';

/** The parts of the founder's home page (mobile design, `main.dart` and `passport.dart`): no state. */

/** The home on top: its address, or, with several homes, the choice of one. */
export function HomeAddress({
  homes,
  selected,
  onSelect,
}: {
  readonly homes: readonly ServiceHome[];
  readonly selected: ServiceHome;
  readonly onSelect: (propertyId: string) => void;
}) {
  if (homes.length === 1) {
    return (
      <p className="home-address" data-testid="home-address">
        {selected.address}
      </p>
    );
  }
  return (
    <p className="home-address">
      <select
        aria-label="Choose a home"
        data-testid="home-choice"
        value={selected.propertyId}
        onChange={(event) => {
          onSelect(event.target.value);
        }}
      >
        {homes.map((home) => (
          <option key={home.propertyId} value={home.propertyId}>
            {home.address}
          </option>
        ))}
      </select>
    </p>
  );
}

export function Ring({ progress }: { readonly progress: PassportProgress | undefined }) {
  const share = progress === undefined ? 0 : progress.done / progress.steps;
  return (
    <svg className="ring" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <circle cx="20" cy="20" r="17.5" className="ring-track" />
      {share > 0 ? (
        <circle
          cx="20"
          cy="20"
          r="17.5"
          pathLength="100"
          strokeDasharray={`${String(share * 100)} 100`}
          className="ring-done"
        />
      ) : null}
      <path d="M13 19.500 20 13.500 27 19.500M15 18.500V26h10v-7.500M18 26v-4h4v4" />
    </svg>
  );
}

/** The passport of the chosen home. `progress` is absent while it loads or when it cannot be read. */
export function PassportCard({
  propertyId,
  progress,
}: {
  readonly propertyId: string;
  readonly progress: PassportProgress | undefined;
}) {
  return (
    <Link
      href={ROUTES.propertyFor(propertyId)}
      className="glass-row"
      data-testid="passport-card"
      data-done={progress?.done}
    >
      <Ring progress={progress} />
      <span className="row-text">
        <strong>Home passport</strong>
        <span className="row-when">
          {progress === undefined ? 'What Fixora knows about it' : passportText(progress)}
        </span>
      </span>
    </Link>
  );
}

export function EnrollCard() {
  return (
    <Link href={ROUTES.propertyOnboarding} className="glass-row" data-testid="enroll-card">
      <Ring progress={undefined} />
      <span className="row-text">
        <strong>Enroll your home</strong>
        <span className="row-when">Optional • Set up whenever you’re ready</span>
      </span>
    </Link>
  );
}

export function FixingHero() {
  return (
    <section className="hero">
      <h2>What needs fixing?</h2>
      <p>
        <Link href={ROUTES.diagnose} className="button">
          Start a diagnosis
        </Link>
      </p>
      <HousePicture />
    </section>
  );
}

/**
 * The pilot's trades (founder round 20, OD-W2-03), in the design's order. A tile is a way in to the
 * one diagnosis; it sends no trade, because the trade is the reviewer's (FIX-DIAG-010, A-52).
 */
const TILES = [
  {
    code: 'PLUMBING',
    path: 'M12 3.500c3.200 3.900 6 7 6 10.500a6 6 0 0 1-12 0c0-3.500 2.800-6.600 6-10.500zM9 14.500a3 3 0 0 0 3 3',
  },
  {
    code: 'HVAC',
    path: 'M12 3v18M4.200 7.500l15.600 9M19.800 7.500l-15.600 9M9.500 4.500 12 7l2.500-2.500M9.500 19.500 12 17l2.500 2.500M4 11l3.400-1L6.500 6.600M20 13l-3.400 1 .9 3.400M20 11l-3.400-1 .9-3.400M4 13l3.400 1-.9 3.400',
  },
  { code: 'ELECTRICAL', path: 'M13.500 3 6 13.500h5L10.500 21 18 10.500h-5z' },
] as const;

export function TradeTiles({ propertyId }: { readonly propertyId: string | undefined }) {
  const href = propertyId === undefined ? ROUTES.diagnose : ROUTES.diagnoseFor(propertyId);
  return (
    <section aria-labelledby="explore" className="plain">
      <h2 id="explore">Explore services</h2>
      <ul className="tiles">
        {TILES.map(({ code, path }) => (
          <li key={code}>
            <Link href={href} data-testid="trade-tile" data-trade={code}>
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d={path} />
              </svg>
              {tradeName(code)}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
