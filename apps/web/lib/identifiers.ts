/** Checks of path identifiers, shared by pages and the API proxy. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string) {
  return UUID.test(value);
}

/** The position of a file in its snapshot, as the database stores it (a 32-bit integer). */
export function isOrdinal(value: string) {
  return /^(0|[1-9]\d{0,9})$/.test(value) && Number(value) <= 2_147_483_647;
}
