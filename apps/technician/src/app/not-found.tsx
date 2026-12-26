import { StateView } from '../components/state-view';

/** A web address this app has no page for. */
export default function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <StateView state="not_found" />
    </>
  );
}
