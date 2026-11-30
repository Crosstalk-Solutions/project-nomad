export interface KbSearchFilter {
  must?: Array<{ key: string; match: { value: string } }>
  must_not?: Array<{ key: string; match: { any: string[] } }>
}

export function buildKbSearchFilter(
  inactiveSources: string[],
  collection?: string | null
): KbSearchFilter {
  return {
    ...(inactiveSources.length > 0
      ? { must_not: [{ key: 'source', match: { any: inactiveSources } }] }
      : {}),
    ...(collection ? { must: [{ key: 'collection', match: { value: collection } }] } : {}),
  }
}
