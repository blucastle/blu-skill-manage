export type UsageSort = 'default' | 'uses-desc' | 'uses-asc' | 'last-desc' | 'last-asc' | 'never'
export type UsageCounts = Record<string, { uses: number; calls: number; reads: number; last: number }>

export function sortByUsage<T extends { id: string; cardId?: string }>(skills: T[], counts: UsageCounts | undefined, sort: UsageSort, unusedIds?: string[]): T[] {
  if (sort === 'never') {
    const eligible = new Set(unusedIds)
    return skills.filter(skill => eligible.has(skill.cardId ?? skill.id))
  }
  if (!counts || sort === 'default') return skills
  const metric = sort.startsWith('uses') ? 'uses' : 'last'
  const direction = sort.endsWith('asc') ? 1 : -1
  return [...skills].sort((a, b) => {
    const left = counts[a.cardId ?? a.id]?.[metric] ?? 0
    const right = counts[b.cardId ?? b.id]?.[metric] ?? 0
    // Missing evidence always goes last. Stable sort preserves the order of ties.
    if (!left || !right) return right - left
    return direction * (left - right)
  })
}
