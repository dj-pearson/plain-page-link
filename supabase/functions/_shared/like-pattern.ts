/** A LIKE pattern that matches `prefix` literally, then anything (kids may contain `_`). */
export function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\_%]/g, '\\$&')}%`;
}
