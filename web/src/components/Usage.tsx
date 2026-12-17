import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { sortByUsage, type UsageCounts, type UsageSort } from '../usageSort'
import { Activity } from 'lucide-react'
import { getAgentMeta } from '../agents'
import type { Skill } from '../hooks/useSkills'

interface UsageReport {
  days: number
  counts: UsageCounts
  unavailable: string[]
}

interface UsageState {
  now: number
  days: number
  setDays: (value: number) => void
  sort: UsageSort
  setSort: (value: UsageSort) => void
  report: UsageReport | null
  failed: boolean
}

const Usage = createContext<UsageState | null>(null)

export function UsageProvider({ skills, children }: { skills: Skill[]; children: ReactNode }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const [days, setDays] = useState(7)
  const [sort, setSort] = useState<UsageSort>('default')
  const [report, setReport] = useState<UsageReport | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setReport(null)
    setFailed(false)
    if (!skills.length) return
    const controller = new AbortController()
    const { signal } = controller
    async function refresh() {
      try {
        const response = await fetch('/api/usage?days=' + days, { signal })
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (!signal.aborted) {
          setNow(Date.now())
          setReport(data)
        }
      } catch {
        if (!signal.aborted) setFailed(true)
      }
    }
    void refresh()
    return () => controller.abort()
  }, [skills, days])

  return (
    <Usage.Provider value={{ now, days, setDays, sort, setSort, report: report?.days === days ? report : null, failed }}>
      <div className="min-h-screen bg-slate-950">{children}</div>
    </Usage.Provider>
  )
}

export function useSortedSkills(skills: Skill[]) {
  const { report, sort } = useContext(Usage)!
  return useMemo(() => sortByUsage(skills, report?.counts, sort), [skills, report, sort])
}

const presets = [7, 14, 30]
const control = 'rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 outline-indigo-400'

export function UsageToolbar({ onRank }: { onRank: () => void }) {
  const { days, setDays, sort, setSort, report, failed } = useContext(Usage)!
  const [custom, setCustom] = useState(false)
  const unavailable = report?.unavailable.map(id => getAgentMeta(id).name).join('、')
  const counts = Object.values(report?.counts ?? {})
  const uses = counts.reduce((sum, item) => sum + item.uses, 0)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3 text-xs text-slate-400">
      <label className="inline-flex items-center gap-2 text-slate-300">
        <Activity size={15} className="text-indigo-400" />
        使用记录
        <select
          aria-label="使用记录时间范围"
          className={control}
          value={custom ? 'custom' : days}
          onChange={event => {
            const value = event.target.value
            setCustom(value === 'custom')
            if (value !== 'custom') setDays(Number(value))
          }}
        >
          {presets.map(n => <option key={n} value={n}>近 {n} 天</option>)}
          {!presets.includes(days) && <option value={days}>近 {days} 天</option>}
          <option value="custom">自定义</option>
        </select>
      </label>
      {custom && (
        <form className="inline-flex items-center gap-1" onSubmit={event => {
          event.preventDefault()
          setDays(Number(new FormData(event.currentTarget).get('days')))
          setCustom(false)
        }}>
          <input aria-label="自定义天数" name="days" type="number" required min={1} max={Number.MAX_SAFE_INTEGER}
            step={1} defaultValue={days} autoFocus onFocus={e => e.target.select()} className={control + ' w-20'} />
          天
          <button type="submit" className="rounded-md bg-indigo-600 px-2 py-1 text-white hover:bg-indigo-500">应用</button>
        </form>
      )}
      <select aria-label="使用频率排序" className={control} value={sort} onChange={event => {
        const next = event.target.value as UsageSort
        if (sort === 'default' && next !== 'default') onRank()
        setSort(next)
      }}>
        <option value="default">默认排序</option>
        <option value="uses-desc">最常使用</option>
        <option value="uses-asc">最少使用</option>
        <option value="last-desc">最近使用</option>
        <option value="last-asc">最久未使用</option>
      </select>
      <span role="status">
        {failed ? '读取失败，请重新扫描' : !report ? '正在统计本地记录…' :
          uses ? '全部技能 · 使用 ' + uses + ' 次' : '暂无可核实的记录'}
      </span>
      {unavailable && <span className="text-amber-400">{unavailable} 部分记录不可用</span>}
      <details className="ml-auto">
        <summary className="cursor-pointer text-indigo-400">统计口径</summary>
        <p className="max-w-md py-2 leading-5">
          同一工具、同一会话的一轮任务中，同一技能只计一次。仅有 SKILL.md 读取请求也计入，详情保留调用和读取次数。
          缺少任务标识时，同一会话内从首次请求起 60 秒内的记录合并，无法识别会话时逐条统计。
          记录仅代表使用迹象，不能确认执行成功。排序只看所选时段，暂无记录的技能排在末尾。
        </p>
      </details>
    </div>
  )
}

function relativeTime(last: number, now: number) {
  const minutes = Math.floor((now - last) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前'
  return Math.floor(minutes / 1440) + ' 天前'
}

export function UsageSummary({ id, detail = false }: { id: string; detail?: boolean }) {
  const { report, days, failed, now } = useContext(Usage)!
  const entry = report?.counts[id]
  const latest = entry ? new Date(entry.last).toLocaleString('zh-CN', { hour12: false }) : ''
  const empty = failed ? '统计失败' : report ? '暂无记录' : '统计中…'
  return (
    <div className={detail ? 'text-sm text-slate-300' : 'mt-3 pt-2 border-t border-slate-700/50 text-xs text-slate-400'}
      title={entry ? '最近使用 ' + latest : undefined}>
      <div className="flex flex-wrap justify-between gap-x-2 gap-y-1">
        <span>近 {days} 天 · {entry ? <span className="font-medium text-indigo-400">使用 {entry.uses} 次</span> : empty}</span>
        {entry && <span>最近使用 {detail ? latest : relativeTime(entry.last, now)}</span>}
      </div>
      {detail && entry && (
        <div className="text-xs text-slate-400 mt-1">
          调用 {entry.calls} 次 · 读取 {entry.reads} 次
          <span className="ml-2">同一任务的记录已合并</span>
        </div>
      )}
    </div>
  )
}
