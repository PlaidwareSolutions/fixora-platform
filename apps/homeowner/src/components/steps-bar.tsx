/** How far the person is in a flow, as the design's bar; the page says it in words beside it. */
export function StepsBar({ now, of }: { readonly now: number; readonly of: number }) {
  return (
    <span className="steps-bar" aria-hidden="true">
      {Array.from({ length: of }, (_, index) => (
        <i key={index} data-done={index < now} />
      ))}
    </span>
  );
}
