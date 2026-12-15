export function libraryItemHref(agentId: string, itemId: string, sourceRefId?: string): string {
  const query = new URLSearchParams({ tab: 'knowledge-library', libraryItem: itemId })
  const source = sourceRefId ? `#library-source-${encodeURIComponent(sourceRefId)}` : ''
  return `/agents/${encodeURIComponent(agentId)}?${query}${source}`
}
