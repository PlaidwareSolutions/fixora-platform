/**
 * The navigation hand-off (FIX-TECH-005, OD-W4-06: no routing vendor): the ONE place a link is built
 * from a customer address. It is a plain maps link by address text only: no coordinates, no device
 * location, no route request. The whole address goes through `encodeURIComponent` into the single
 * `query` parameter, so no character of it can end the parameter, add one or change the host.
 */
const MAPS_SEARCH = 'https://www.google.com/maps/search/?api=1&query=';
const MAX_ADDRESS = 300;

/** Also encodes the characters `encodeURIComponent` leaves alone. */
const strictEncode = (text: string): string =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );

/** The maps link for an address the server sent; undefined when there is no usable address. */
export function mapsLinkFor(address: string | undefined): string | undefined {
  if (address === undefined) return undefined;
  const text = address.trim();
  if (text === '' || text.length > MAX_ADDRESS) return undefined;
  return `${MAPS_SEARCH}${strictEncode(text)}`;
}
