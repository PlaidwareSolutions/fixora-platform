/** A labelled list of ZIP codes; "none" when empty, so an empty change is said in words. */
export function ZipList({
  label,
  codes,
}: {
  readonly label: string;
  readonly codes: readonly string[];
}) {
  return (
    <p data-zips={label.toLowerCase()}>
      {label} ({String(codes.length)}): {codes.length === 0 ? 'none' : codes.join(', ')}
    </p>
  );
}
