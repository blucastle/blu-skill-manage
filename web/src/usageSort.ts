export type UsageSort = 'default' | 'calls-desc' | 'calls-asc' | 'reads-desc' | 'reads-asc'
export type UsageCounts = Record<string, { calls: number; reads: number; last: number }>

export function sortByUsage<T extends { id: string }>(skills: T[], counts: UsageCounts | undefined, sort: UsageSort): T[] {
  if (!counts || sort === 'default') return skills
  const metric = sort.startsWith('calls') ? 'calls' : 'reads'
  const direction = sort.endsWith('asc') ? 1 : -1
  return [...skills].sort((a, b) => {
    const left = counts[a.id]?.[metric] ?? 0
    const right = counts[b.id]?.[metric] ?? 0
    // Missing evidence always goes last. Stable sort preserves the order of ties.
    if (!left || !right) return right - left
    return direction * (left - right)
  })
}
