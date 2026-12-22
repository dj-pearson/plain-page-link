/** A client's address, as contacts stores it. */
export interface AddressParts {
  address: string;
  city: string;
  state: string;
  zip_code: string;
}

/**
 * "12 Oak St, Apt 4, Austin, TX 78701" into its parts, as far as they can be
 * told apart. What cannot stays in `address`: nothing typed is lost, and the
 * agent sees the parts before they are saved.
 */
export function splitAddress(line: string): AddressParts {
  const parts = line
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  let state = '';
  let zip = '';

  if (parts.length > 1 && /^(?:usa?|united states(?: of america)?)$/i.test(parts[parts.length - 1]))
    parts.pop();

  // The street is never read as anything else.
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    const m = /^(.*?)\s*\b(\d{5}(?:-\d{4})?)$/.exec(last);
    if (m) {
      zip = m[2];
      if (m[1]) parts[parts.length - 1] = m[1];
      else parts.pop();
    }
  }
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    // "TX", or "Austin TX" with no comma between.
    const m = /^(?:(.+?)\s+)?([A-Z]{2}|[a-z]{2})$/.exec(last);
    if (m) {
      state = m[2].toUpperCase();
      if (m[1]) parts[parts.length - 1] = m[1];
      else parts.pop();
    }
  }
  let city = '';
  const last = parts[parts.length - 1] ?? '';
  // "Apt 4" and "Unit B" belong to the street.
  if (parts.length > 1 && !/\d|#|^(?:apt|unit|suite|ste|floor|bldg|lot)\b/i.test(last)) {
    city = last;
    parts.pop();
  }
  return { address: parts.join(', '), city, state, zip_code: zip };
}
