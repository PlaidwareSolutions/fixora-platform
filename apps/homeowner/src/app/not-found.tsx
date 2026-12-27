import { StateView } from '../components/state-view';

/** An address no page has. */
export default function NotFound() {
  return <StateView state="not_found" pageHeading="Page not found" />;
}
