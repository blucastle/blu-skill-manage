import { useEffect, useState } from 'react'
import { ChevronDown, Share2 } from 'lucide-react'
import { getAgentMeta } from '../agents'
import type { Skill } from '../hooks/useSkills'

interface Plan {
  revision: string
  link: boolean
  portable: boolean
  backups: string[]
  targets: { agent: string; path: string; state: string; changes: string[] }[]
}
const actions = { link: '建立共享', copy: '复制 / 更新副本', detach: '解除共享并保留副本', restore: '恢复原目录' }
type Action = keyof typeof actions
const button = 'rounded-lg border border-slate-700 px-3 py-1.5 hover:border-indigo-400 disabled:opacity-40 disabled:cursor-not-allowed'
const eligible = ['未安装', '独立副本', '版本差异', '链接失效']
// Keep tool-specific directory names visible even under a long home path.
const compact = (file: string) => file.replace(/^.*[\\/](?=\.(?:codex|claude|workbuddy|codebuddy|cursor|pi|zcode|agents)[\\/])/, '~/')
const toolName = (agent: string) => getAgentMeta(agent).name

export function SharingPanel({ skill, onRescan }: { skill: Skill; onRescan: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [plan, setPlan] = useState<Plan>()
  const [selection, setSelection] = useState<string[]>([])
  const [backup, setBackup] = useState('')
  const [action, setAction] = useState<Action>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [revision, setRevision] = useState(0)
  const endpoint = '/api/sharing/' + skill.id

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setPlan(undefined)
    setAction(undefined)
    setSelection([])
    setError('')
    async function load() {
      try {
        const response = await fetch(endpoint, { signal: controller.signal })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error)
        if (!controller.signal.aborted) {
          setPlan(data)
          setBackup(data.backups[0] ?? '')
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(String(e))
      }
    }
    void load()
    return () => controller.abort()
  }, [open, revision, endpoint, skill])

  async function apply() {
    if (!plan || !action || busy) return
    setBusy(true)
    setError('')
    setResult('')
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, agents: selection, revision: plan.revision, backup }),
      })
      const data = await response.json()
      if (!response.ok || !data.ok) throw new Error(data.error ?? '操作失败')
      const summary = data.results.map((item: { agent: string; mode: string; backup: boolean }) =>
        toolName(item.agent) + (item.mode === 'link' ? ' 已链接' : ' 独立副本') + (item.backup ? '（原目录已备份）' : ''))
      setResult(actions[action] + '完成 · ' + summary.join('、'))
      await onRescan()
      setRevision(v => v + 1)
    } catch (e) { setError(String(e)) }
    finally { setBusy(false); setAction(undefined) }
  }

  if (skill.scope !== 'global' || !['codex', 'claude-code', 'codebuddy', 'workbuddy', 'cursor', 'pi', 'zcode', 'universal'].includes(skill.agent)) return null
  const chosen = plan?.targets.filter(t => selection.includes(t.agent)) ?? []
  return (
    <section className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 text-xs text-slate-300">
      <button className="w-full flex items-center gap-2 p-3 text-indigo-400 font-medium"
        onClick={() => setOpen(!open)} aria-expanded={open} disabled={busy}>
        <Share2 size={15} />管理共享
        <span className="ml-auto text-slate-400 font-normal">{skill.linked ? '已共享' : '跨工具安装与恢复'}</span>
        <ChevronDown size={15} className={open ? 'rotate-180' : ''} />
      </button>
      {open && <div className="space-y-3 px-3 pb-3 leading-5">
        {result && <p role="status" className="text-emerald-400">{result}</p>}
        {error && <p role="alert" className="text-amber-400">{error}
          <button className="ml-2 underline" onClick={() => setRevision(v => v + 1)}>刷新</button></p>}
        {!plan && !error && <p>正在核对目录…</p>}
        {plan && <fieldset disabled={busy || !!action} className="min-w-0 space-y-3">
          <p className="break-all">{plan.link ? '链接指向' : '当前主版本'} · {compact(skill.symlinkTarget || skill.realPath)}</p>
          {!plan.portable && <p className="text-amber-400">文件缺失、解析失败或包含内部链接。请先检查源目录，也可选择有效主版本修复目标链接。</p>}
          {plan.link && skill.linked && <p className="text-indigo-400">如需添加其他工具，请在上方安装位置选择主目录。</p>}
          {plan.link && plan.portable && <button className={button} onClick={() => setAction('detach')}>{actions.detach}</button>}
          {plan.targets.length > 0 && <>
            <div className="rounded-lg border border-slate-700/60 divide-y divide-slate-700/60">
              {plan.targets.map(t => (
                <div key={t.agent} className="px-3 py-2">
                  <label className="flex gap-2 items-center">
                    <input type="checkbox" className="accent-indigo-500" disabled={!eligible.includes(t.state)}
                      aria-label={'共享到 ' + toolName(t.agent)} checked={selection.includes(t.agent)}
                      onChange={e => setSelection(e.target.checked ? [...selection, t.agent] : selection.filter(id => id !== t.agent))} />
                    <span className="font-medium">{toolName(t.agent)}</span>
                    <span className="flex-1 truncate text-slate-500" title={t.path}>{compact(t.path)}</span>
                    <span className={t.state === '已共享' ? 'text-emerald-400' : t.state === '未安装' ? 'text-slate-500' : 'text-amber-400'}>{t.state}</span>
                  </label>
                  {t.changes.length > 0 && <details className="ml-5 mt-1">
                    <summary className="cursor-pointer text-indigo-400">查看 {t.changes.length} 项差异</summary>
                    <pre className="max-h-28 overflow-auto text-slate-400">{t.changes.join('\n')}</pre>
                  </details>}
                </div>
              ))}
            </div>
            <p className="text-slate-400">链接共用主版本。系统不允许创建链接时自动复制。若工具无法识别链接，可解除共享并保留副本。独立副本需手动更新。</p>
            <div className="flex gap-2 flex-wrap">
              <button className={button + ' bg-indigo-600 text-white'} disabled={!chosen.length} onClick={() => setAction('link')}>{actions.link}</button>
              <button className={button} disabled={!chosen.length} onClick={() => setAction('copy')}>{actions.copy}</button>
            </div>
          </>}
          {plan.backups.length > 0 && <div className="flex flex-wrap items-center gap-2">
            <select aria-label="原目录备份" className="rounded bg-slate-900 p-1.5" value={backup} onChange={e => setBackup(e.target.value)}>
              {plan.backups.map(id => <option key={id} value={id}>{new Date(Number(id.split('-')[0])).toLocaleString('zh-CN')}</option>)}
            </select>
            <button disabled={!plan.link && skill.linked} className={button} onClick={() => setAction('restore')}>{actions.restore}</button>
            {!plan.link && skill.linked && <span>请先解除其他工具的关联</span>}
          </div>}
        </fieldset>}
        {action && <div className="rounded-lg bg-amber-500/10 p-3 space-y-2">
          <strong className="text-amber-400">{actions[action]} · 确认更改</strong>
          {(action === 'detach' || action === 'restore') ? <p className="break-all">{skill.path} 将成为独立目录，其他安装不变。</p> :
            chosen.map(t => <p className="break-all" key={t.agent}>{toolName(t.agent)} · {t.path} · {t.state}</p>)}
          <p>操作会替换上述位置，已有独立目录将先备份。链接会直接指向主版本，所有关联工具均可访问整个目录。</p>
          <div className="flex gap-2">
            <button className={button + ' bg-indigo-600 text-white'} disabled={busy} onClick={apply}>{busy ? '处理中…' : '确认' + actions[action]}</button>
            <button disabled={busy} className={button} onClick={() => setAction(undefined)}>取消</button>
          </div>
        </div>}
      </div>}
    </section>
  )
}
