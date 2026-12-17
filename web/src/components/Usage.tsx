import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Activity } from 'lucide-react'
import { getAgentMeta } from '../agents'
import type { Skill } from '../hooks/useSkills'

interface UsageReport {
  counts: Record<string, { calls: number; reads: number; last: number }>
  unavailable: string[]
}

interface UsageState {
  days: number
  setDays: (value: number) => void
  report: UsageReport | null
  failed: boolean
}

const Usage = createContext<UsageState | null>(null)

export function UsageProvider({ skills, children }: { skills: Skill[]; children: ReactNode }) {
  const [days, setDays] = useState(7)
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
        if (!signal.aborted) setReport(data)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
    }
    void refresh()
    return () => controller.abort()
  }, [skills, days])

  return (
    <Usage.Provider value={{ days, setDays, report, failed }}>
      <div className="min-h-screen bg-slate-950">{children}</div>
    </Usage.Provider>
  )
}

export function UsageToolbar() {
  const { days, setDays, report, failed } = useContext(Usage)!
  const unavailable = report?.unavailable.map(id => getAgentMeta(id).name).join('、')
  const counts = Object.values(report?.counts ?? {})
  const calls = counts.reduce((sum, item) => sum + item.calls, 0)
  const reads = counts.reduce((sum, item) => sum + item.reads, 0)
  const totals = [calls && '调用 ' + calls + ' 次', reads && '读取 ' + reads + ' 次'].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-3 text-xs text-slate-400">
      <label className="inline-flex items-center gap-2 text-slate-300">
        <Activity size={15} className="text-indigo-400" />
        使用记录
        <select
          aria-label="使用记录时间范围"
          className="rounded-md border border-slate-700 bg-slate-900 p-1 outline-indigo-400"
          value={days}
          onChange={event => setDays(Number(event.target.value))}
        >
          {[7, 14, 30].map(n => <option key={n} value={n}>近 {n} 天</option>)}
        </select>
      </label>
      <span role="status">
        {failed ? '读取失败，请重新扫描' : !report ? '正在统计本地记录…' :
          totals ? '全部技能 · ' + totals : '暂无可核实的记录'}
      </span>
      {unavailable && <span className="text-amber-400">{unavailable} 部分记录不可用</span>}
      <details className="ml-auto">
        <summary className="cursor-pointer text-indigo-400">统计口径</summary>
        <p className="max-w-md py-2 leading-5">
          只统计有时间戳且能匹配到技能的本地工具请求。调用指显式技能请求，读取指打开 SKILL.md 的请求，两者可能重叠。工具未记日志、记录已清理或同名技能无法区分时，统计可能偏低。
        </p>
      </details>
    </div>
  )
}

export function UsageSummary({ id, detail = false }: { id: string; detail?: boolean }) {
  const { report, days, failed } = useContext(Usage)!
  const entry = report?.counts[id]
  const latest = entry ? new Date(entry.last).toLocaleString('zh-CN', { hour12: false }) : ''
  const summary = entry
    ? [entry.calls && '调用 ' + entry.calls + ' 次', entry.reads && '读取 ' + entry.reads + ' 次'].filter(Boolean).join(' · ')
    : failed ? '统计失败' : report ? '暂无记录' : '统计中…'
  return (
    <div className={detail ? 'text-sm text-slate-300' : 'mt-3 pt-2 border-t border-slate-700/50 text-xs text-slate-400'}
      title={entry ? '最近记录 ' + latest : undefined}>
      近 {days} 天 · <span className={entry ? 'text-indigo-400' : ''}>{summary}</span>
      {detail && entry && <div className="text-xs text-slate-400 mt-1">最近记录 {latest}</div>}
    </div>
  )
}
