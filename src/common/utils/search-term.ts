/**
 * Free-text filter of a personal list (`?q=`): trimmed, empty means "no
 * filter". Capped so a pasted blob cannot drive a long LIKE scan.
 */
export function searchTerm(
  q: string | undefined,
  max = 100,
): string | undefined {
  const term = q?.trim().slice(0, max);
  return term ? term : undefined;
}

/** Swagger options for the optional `q` filter of a list endpoint. */
export const searchQuery = (description: string) =>
  ({ name: 'q', required: false, type: String, description }) as const;
