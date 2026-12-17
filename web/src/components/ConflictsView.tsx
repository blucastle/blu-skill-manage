import type { Skill, ConflictGroup } from '../hooks/useSkills'
import { AgentBadge } from './SourceBadge'

interface Props {
  conflicts: ConflictGroup[]
  onSkillClick: (skill: Skill) => void
  onDelete: (skill: Skill) => Promise<void>
  busy: Set<string>
}

export function ConflictsView({ conflicts, onSkillClick, onDelete, busy }: Props) {
  const total = conflicts.reduce((n, g) => n + g.skills.length, 0)

  return (
    <div>
      {/* Header */}
      <div className="mb-6 p-5 rounded-xl border border-amber-500/40 bg-amber-500/10">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-semibold text-amber-300 flex items-center gap-2 mb-2">
              <span>⚠</span>
              <span>安装检查</span>
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              跨工具安装相同版本可以正常共存。不同版本会列出差异文件，同一工具在重叠范围内有多个同名目录时提示潜在覆盖。
              点击详情查看安装位置和内容，项目定制版可以保留。
            </p>
          </div>
          <div className="text-right shrink-0 border-l border-amber-500/20 pl-4">
            <div className="text-3xl font-bold text-amber-300 tabular-nums leading-none">{conflicts.length}</div>
            <div className="text-[11px] uppercase tracking-wider text-amber-200 mt-1">待检查</div>
            <div className="text-[11px] text-slate-400 mt-1">共 {total} 个 Skill</div>
          </div>
        </div>
      </div>

      {conflicts.length === 0 && (
        <div className="text-center py-16 text-slate-500">
          <div className="text-4xl mb-3">✨</div>
          <p className="text-sm">没有待检查项</p>
          <p className="text-xs text-slate-600 mt-1">未发现版本差异、潜在覆盖或目录异常</p>
        </div>
      )}

      <div className="space-y-4">
        {conflicts.map((group) => (
          <ConflictGroupCard
            key={group.name}
            group={group}
            onSkillClick={onSkillClick}
            onDelete={onDelete}
            busy={busy}
          />
        ))}
      </div>
    </div>
  )
}

function ConflictGroupCard({
  group,
  onSkillClick,
  onDelete,
  busy,
}: {
  group: ConflictGroup
  onSkillClick: (skill: Skill) => void
  onDelete: (skill: Skill) => Promise<void>
  busy: Set<string>
}) {
  return (
    <div className="rounded-xl border border-amber-500/20 bg-slate-900/40 overflow-hidden">
      {/* Group header */}
      <div className="px-4 py-3 border-b border-slate-800/80 flex items-center justify-between gap-3 bg-amber-500/5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-amber-400 shrink-0">⚠</span>
          <span className="text-sm font-semibold text-slate-100 truncate">/{group.name}</span>
          <span className="text-[11px] text-slate-500 shrink-0">·</span>
          <span className="text-xs text-slate-400 shrink-0">{group.skills.length} 个安装位置</span>
        </div>
      </div>

      <div className="px-4 py-2 text-xs text-amber-400">
        {group.issues.join(' · ')}
        {group.changed.length > 0 && (
          <details className="mt-2 text-slate-400">
            <summary className="cursor-pointer">差异文件和目录（{group.changed.length}）</summary>
            <pre className="max-h-40 overflow-auto py-2">{group.changed.join('\n')}</pre>
          </details>
        )}
      </div>
      {/* Rows */}
      <div className="divide-y divide-slate-800/80">
        {group.skills.map((skill) => (
          <ConflictRow
            key={skill.id}
            skill={skill}
            onSkillClick={onSkillClick}
            onDelete={onDelete}
            isBusy={busy.has(skill.id)}
          />
        ))}
      </div>
    </div>
  )
}

function ConflictRow({
  skill,
  onSkillClick,
  onDelete,
  isBusy,
}: {
  skill: Skill
  onSkillClick: (skill: Skill) => void
  onDelete: (skill: Skill) => Promise<void>
  isBusy: boolean
}) {
  const scopeLabel = skill.scope === 'global' ? '全局' : skill.scope === 'plugin' ? '插件' : skill.projectName || '项目'
  const lastMod = formatRelative(skill.lastModified)

  return (
    <div className={`px-4 py-3 flex items-start justify-between gap-3 hover:bg-slate-800/30 transition-colors ${isBusy ? 'opacity-50 pointer-events-none' : ''}`}>
      <div className="flex-1 min-w-0">
        {/* Title row */}
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          <AgentBadge agent={skill.agent} />
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
            {scopeLabel}
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800/60 text-slate-400">
            来源: {skill.source}
          </span>
          {lastMod && (
            <span className="text-[10px] text-slate-500">修改于 {lastMod}</span>
          )}
        </div>
        {skill.description && (
          <p className="text-xs text-slate-400 line-clamp-1 mb-1">{skill.description}</p>
        )}
        <p className="text-[11px] text-slate-500 truncate font-mono" title={skill.path}>
          {skill.path}
        </p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          onClick={() => onSkillClick(skill)}
          className="px-2.5 py-1 rounded-md text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
        >
          详情
        </button>
        <button
          onClick={() => onDelete(skill)}
          disabled={isBusy || skill.readOnly || skill.linked}
          className="px-2.5 py-1 rounded-md text-[11px] bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-300 transition-colors disabled:opacity-40"
        >
          {skill.linked ? '共享中' : skill.readOnly ? '只读' : isBusy ? '处理中...' : '移到回收站'}
        </button>
      </div>
    </div>
  )
}

function formatRelative(iso: string): string {
  try {
    const d = new Date(iso).getTime()
    const now = Date.now()
    const min = Math.floor((now - d) / 60_000)
    if (min < 60) return `${min} 分钟前`
    const h = Math.floor(min / 60)
    if (h < 24) return `${h} 小时前`
    const days = Math.floor(h / 24)
    if (days < 30) return `${days} 天前`
    return new Date(iso).toISOString().slice(0, 10)
  } catch {
    return ''
  }
}
