import { UsageProvider, UsageToolbar, useSortedSkills } from './components/Usage'
import { useEffect, useState, useCallback } from 'react'
import { FolderSearch, Layers3 } from 'lucide-react'
import { Diagnostics } from './components/Diagnostics'
import { useSkills } from './hooks/useSkills'
import { useWebSocket } from './hooks/useWebSocket'
import { useTheme } from './hooks/useTheme'
import { StatsBar } from './components/StatsBar'
import { Sidebar } from './components/Sidebar'
import { SkillGrid } from './components/SkillGrid'
import { SkillDetail } from './components/SkillDetail'
import { Dashboard } from './components/Dashboard'
import { SimilarView } from './components/SimilarView'
import { TrashView } from './components/TrashView'
import { SyncView } from './components/SyncView'
import { ConflictsView } from './components/ConflictsView'
import { AboutModal } from './components/AboutModal'
import { Footer } from './components/Footer'
import type { Skill } from './hooks/useSkills'

type GroupBy = 'none' | 'scope' | 'source' | 'project' | 'category'
type View = 'skills' | 'similar' | 'dashboard' | 'trash' | 'sync' | 'conflicts'

function App() {
  const model = useSkills()
  return (
    <UsageProvider skills={model.allSkills}>
      <Workspace model={model} />
    </UsageProvider>
  )
}

function Workspace({ model }: { model: ReturnType<typeof useSkills> }) {
  const { allSkills, stats, projects, conflicts, categories, health, mergeSuggestions, loading, error, scan, filterSkills } = model
  const { skills, emptyMessage, never } = useSortedSkills(model.skills)
  const { theme, toggle: toggleTheme } = useTheme()

  const [view, setView] = useState<View>('skills')
  const [scopeFilter, setScopeFilter] = useState('all')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [agentFilter, setAgentFilter] = useState('all')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [projectFilter, setProjectFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [groupBy, setGroupBy] = useState<GroupBy>('scope')
  const [selectedSkill, setSelectedSkill] = useState<Skill | null>(null)
  const [lastUpdate, setLastUpdate] = useState<string | null>(null)
  const [trashCount, setTrashCount] = useState<number>(0)
  const [selectMode, setSelectMode] = useState<boolean>(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState<boolean>(false)
  const [bulkDeleting, setBulkDeleting] = useState<boolean>(false)
  const [bulkDeleteResult, setBulkDeleteResult] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [conflictRowBusy, setConflictRowBusy] = useState<Set<string>>(new Set())
  const [aboutOpen, setAboutOpen] = useState<boolean>(false)
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('blu-skill-manage:sidebar') !== 'closed'
    } catch {
      return true
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem('blu-skill-manage:sidebar', sidebarOpen ? 'open' : 'closed')
      window.dispatchEvent(new Event('blu-skill-manage:preferences'))
    } catch {}
  }, [sidebarOpen])

  useEffect(() => {
    scan()
  }, [scan])

  // Fetch trash count for the badge
  const refreshTrashCount = useCallback(async () => {
    try {
      const res = await fetch('/api/trash')
      const data = await res.json()
      if (data.ok) setTrashCount((data.items || []).length)
    } catch {}
  }, [])

  useEffect(() => {
    refreshTrashCount()
  }, [refreshTrashCount])

  // WebSocket: auto-refresh on file changes
  useWebSocket(
    useCallback(
      (data: any) => {
        if (data.type === 'change') {
          setLastUpdate(new Date().toLocaleTimeString('zh-CN'))
          scan()
        }
      },
      [scan],
    ),
  )

  useEffect(() => {
    filterSkills({
      scope: scopeFilter, source: sourceFilter, agent: agentFilter,
      category: categoryFilter, project: projectFilter, search,
    })
  }, [filterSkills, scopeFilter, sourceFilter, agentFilter, categoryFilter, projectFilter, search])

  const handleScopeChange = (scope: string) => {
    setScopeFilter(scope)
    setProjectFilter('all')
  }

  const handleProjectChange = (project: string) => {
    setProjectFilter(project)
    if (project !== 'all') setScopeFilter('all')
  }

  // A history filter must never leave hidden cards selected for a bulk action.
  useEffect(() => {
    setSelectedIds(new Set())
    setBulkDeleteConfirm(false)
  }, [never])

  useEffect(() => {
    if (!never || !selectedIds.size) return
    const visible = new Set(skills.filter(skill => !skill.readOnly && !skill.status).map(skill => skill.id))
    const remaining = new Set([...selectedIds].filter(id => visible.has(id)))
    if (remaining.size !== selectedIds.size) {
      setSelectedIds(remaining)
      setBulkDeleteConfirm(false)
    }
  }, [never, skills, selectedIds])

  // Batch selection handlers
  const toggleSelectMode = () => {
    setSelectMode((prev) => {
      if (prev) setSelectedIds(new Set())
      return !prev
    })
    setBulkDeleteResult(null)
  }

  const handleSelectToggle = useCallback((skill: Skill) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(skill.id)) next.delete(skill.id)
      else next.add(skill.id)
      return next
    })
  }, [])

  const selectAllVisible = () => {
    setSelectedIds(new Set(skills.filter((s) => !s.readOnly && !s.status).map((s) => s.id)))
  }

  const clearSelection = () => {
    setSelectedIds(new Set())
  }

  const performBulkDelete = async () => {
    setBulkDeleting(true)
    setBulkDeleteResult(null)
    try {
      const items = Array.from(selectedIds)
        .map((id) => allSkills.find((s) => s.id === id))
        .filter((s): s is Skill => !!s)
        .map((s) => ({ id: s.id, path: s.path, skillName: s.name }))

      const res = await fetch('/api/skills/batch/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      })
      const data = await res.json()
      if (!data.ok && !data.results) {
        setBulkDeleteResult({ kind: 'err', text: data.error || '批量删除失败' })
        return
      }
      const okCount: number = data.okCount ?? 0
      const failCount: number = data.failCount ?? 0
      if (failCount === 0) {
        setBulkDeleteResult({ kind: 'ok', text: `已删除 ${okCount} 个 Skill,可在回收站恢复` })
      } else {
        setBulkDeleteResult({ kind: 'err', text: `成功 ${okCount},失败 ${failCount}` })
      }
      setBulkDeleteConfirm(false)
      setSelectedIds(new Set())
      setSelectMode(false)
      await scan()
      await refreshTrashCount()
    } catch (e: any) {
      setBulkDeleteResult({ kind: 'err', text: e?.message || '请求失败' })
    } finally {
      setBulkDeleting(false)
    }
  }

  // Conflict row actions — reuse existing endpoints, track per-row busy state
  const withConflictBusy = async (skill: Skill, fn: () => Promise<void>) => {
    setConflictRowBusy((prev) => new Set(prev).add(skill.id))
    try {
      await fn()
      await scan()
      await refreshTrashCount()
    } finally {
      setConflictRowBusy((prev) => {
        const next = new Set(prev)
        next.delete(skill.id)
        return next
      })
    }
  }

  const handleConflictDelete = (skill: Skill) =>
    withConflictBusy(skill, async () => {
      if (!confirm(`把 "${skill.name}" (${skill.scope}) 移到回收站?\n\n路径: ${skill.path}\n\n7 天内可在回收站恢复。`)) return
      const res = await fetch(`/api/skills/${skill.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: skill.path, skillName: skill.name }),
      })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error)
    })


  // Keyboard shortcut
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedSkill(null)
        if (bulkDeleteConfirm) setBulkDeleteConfirm(false)
        else if (selectMode) {
          setSelectMode(false)
          setSelectedIds(new Set())
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [selectMode, bulkDeleteConfirm])

  return (
    <>
      {/* Header */}
      <header className="border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md sticky top-0 z-40">
        <div className="max-w-[1400px] mx-auto px-6 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setAboutOpen(true)}
              title="关于 blu-skill-manage"
              className="flex items-center gap-3 group"
            >
              <div className="w-9 h-9 rounded-xl bg-indigo-600 flex items-center justify-center text-white shadow-lg shadow-indigo-600/20 group-hover:bg-indigo-500 transition-colors">
                <Layers3 size={22} aria-hidden="true" />
              </div>
              <div className="text-left">
                <h1 className="whitespace-nowrap text-base font-bold text-slate-100 leading-tight group-hover:text-indigo-400 transition-colors">
                  blu-skill-manage
                </h1>
                {lastUpdate && (
                  <p className="text-[11px] text-green-500/60">最近更新 {lastUpdate}</p>
                )}
              </div>
            </button>

            {/* View switcher */}
            <div className="flex items-center gap-0.5 bg-slate-900 rounded-lg border border-slate-800 p-0.5 ml-4">
              <button
                onClick={() => setView('skills')}
                className={`px-3 py-1 rounded-md text-xs transition-all ${
                  view === 'skills' ? 'bg-slate-700 text-slate-200 shadow-sm' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                Skills
              </button>
              <button
                onClick={() => setView('similar')}
                className={`px-3 py-1 rounded-md text-xs transition-all ${
                  view === 'similar' ? 'bg-slate-700 text-slate-200 shadow-sm' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                相似检测
              </button>
              <button
                onClick={() => setView('dashboard')}
                className={`px-3 py-1 rounded-md text-xs transition-all ${
                  view === 'dashboard' ? 'bg-slate-700 text-slate-200 shadow-sm' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                仪表盘
              </button>
              <button
                onClick={() => setView('sync')}
                className={`px-3 py-1 rounded-md text-xs transition-all ${
                  view === 'sync' ? 'bg-slate-700 text-slate-200 shadow-sm' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                同步
              </button>
              <button
                onClick={() => setView('trash')}
                className={`px-3 py-1 rounded-md text-xs transition-all flex items-center gap-1.5 ${
                  view === 'trash' ? 'bg-slate-700 text-slate-200 shadow-sm' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                <span>回收站</span>
                {trashCount > 0 && (
                  <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-semibold">
                    {trashCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {view === 'skills' && (
              <div className="relative hidden md:block">
                <svg
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                  width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <input
                  type="text"
                  placeholder="搜索 Skills... (名称/描述)"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-48 lg:w-64 xl:w-72 pl-9 pr-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm text-slate-200
                             placeholder:text-slate-600 focus:outline-none focus:border-indigo-500/50 focus:ring-1 focus:ring-indigo-500/20 transition-all"
                />
              </div>
            )}

            {/* Theme toggle */}
            <button
              onClick={toggleTheme}
              className="p-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-all"
              title={theme === 'dark' ? '切换到日间模式' : '切换到夜间模式'}
            >
              {theme === 'dark' ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="5" /><path d="M12 1v2m0 18v2M4.22 4.22l1.42 1.42m12.72 12.72 1.42 1.42M1 12h2m18 0h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                </svg>
              )}
            </button>

            <button
              onClick={scan}
              disabled={loading}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 disabled:opacity-50
                         rounded-lg text-sm font-medium text-white transition-all shadow-lg shadow-indigo-600/20
                         flex items-center gap-2"
            >
              {loading ? (
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 12a9 9 0 1 1-6.219-8.56" />
                </svg>
              )}
              <span>{loading ? '扫描中...' : '一键扫描'}</span>
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-[1400px] mx-auto px-6 py-6">
        {/* Stats */}
        {stats.total > 0 && (
          <StatsBar stats={stats} projects={projects} conflicts={conflicts.length} health={health} />
        )}

        {error && (
          <div className="mb-4 p-4 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-sm">
            <div className="font-semibold mb-2">扫描失败：{error}</div>
            <p className="text-sm text-slate-300">请确认应用可以读取技能文件夹，然后重试。若仍然失败，请重新打开应用。</p>
            <Diagnostics />
            <button
              onClick={scan}
              className="mt-3 px-3 py-1.5 bg-red-500/20 hover:bg-red-500/30 rounded text-red-200 text-xs"
            >
              重试扫描
            </button>
          </div>
        )}

        {/* Dashboard view */}
        {view === 'sync' ? (
          <SyncView />
        ) : view === 'conflicts' ? (
          <ConflictsView
            conflicts={conflicts}
            onSkillClick={setSelectedSkill}
            onDelete={handleConflictDelete}
            busy={conflictRowBusy}
          />
        ) : view === 'dashboard' ? (
          <Dashboard stats={stats} projects={projects} conflicts={conflicts} skills={allSkills.filter(s => s.id === s.cardId)} health={health} categories={categories} mergeSuggestions={mergeSuggestions} onSkillClick={setSelectedSkill} />
        ) : view === 'similar' ? (
          <SimilarView onSkillClick={setSelectedSkill} />
        ) : view === 'trash' ? (
          <TrashView
            onCountChange={setTrashCount}
            onRestored={() => {
              scan()
            }}
          />
        ) : (
          <>
            {/* Mobile search */}
            <div className="md:hidden mb-4">
              <input
                type="text"
                placeholder="搜索 Skills..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-sm text-slate-200
                           placeholder:text-slate-600 focus:outline-none focus:border-indigo-500/50 transition-colors"
              />
            </div>

            <div className="flex flex-col lg:flex-row gap-6">
              {/* Sidebar */}
              {sidebarOpen && (
                <Sidebar
                  stats={stats}
                  projects={projects}
                  scopeFilter={scopeFilter}
                  sourceFilter={sourceFilter}
                  agentFilter={agentFilter}
                  categoryFilter={categoryFilter}
                  projectFilter={projectFilter}
                  onScopeChange={handleScopeChange}
                  onSourceChange={setSourceFilter}
                  onAgentChange={setAgentFilter}
                  onCategoryChange={setCategoryFilter}
                  onProjectChange={handleProjectChange}
                />
              )}

              {/* Main */}
              <main className="flex-1 min-w-0">
                {stats.total > 0 && <UsageToolbar onRank={() => setGroupBy('none')} />}
                {/* Toolbar */}
                <div className="flex flex-wrap items-center gap-2 justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setSidebarOpen((v) => !v)}
                      title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
                      aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
                      className="p-1.5 rounded-md border border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-all"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        {sidebarOpen ? (
                          <>
                            <rect x="3" y="3" width="18" height="18" rx="2" />
                            <line x1="9" y1="3" x2="9" y2="21" />
                          </>
                        ) : (
                          <>
                            <line x1="3" y1="12" x2="21" y2="12" />
                            <line x1="3" y1="6" x2="21" y2="6" />
                            <line x1="3" y1="18" x2="21" y2="18" />
                          </>
                        )}
                      </svg>
                    </button>
                    <span className="text-sm text-slate-500">
                      共 <span className="text-slate-300 font-medium">{skills.length}</span> 个 Skill
                    </span>
                    {conflicts.length > 0 && (
                      <button
                        onClick={() => setView('conflicts')}
                        title="查看版本差异、潜在覆盖和异常目录"
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-all bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                        <span>{conflicts.length} 组待检查 →</span>
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={toggleSelectMode}
                      title={selectMode ? '退出批量选择' : '进入批量选择'}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-all ${
                        selectMode
                          ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-300'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                      <span>{selectMode ? '完成' : '批量选择'}</span>
                    </button>
                    <div className="flex items-center gap-1 bg-slate-900 rounded-lg border border-slate-800 p-0.5">
                      {([
                        { value: 'scope', label: '按层级' },
                        { value: 'category', label: '按分类' },
                        { value: 'source', label: '按来源' },
                        { value: 'none', label: '平铺' },
                      ] as { value: GroupBy; label: string }[]).map((opt) => (
                        <button
                          key={opt.value}
                          onClick={() => setGroupBy(opt.value)}
                          className={`px-3 py-1 rounded-md text-xs transition-all
                            ${groupBy === opt.value
                              ? 'bg-slate-700 text-slate-200 shadow-sm'
                              : 'text-slate-500 hover:text-slate-300'
                            }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Batch action bar (shown only in select mode) */}
                {selectMode && (
                  <div className="mb-4 p-3 rounded-lg bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-3 text-sm">
                      <span className="text-indigo-300 font-medium">
                        已选 {selectedIds.size} / {skills.length} 个
                      </span>
                      <button
                        onClick={selectAllVisible}
                        disabled={skills.length === 0}
                        className="text-xs text-slate-400 hover:text-slate-200 disabled:opacity-40"
                      >
                        全选当前视图
                      </button>
                      {skills.some(s => s.status) && <span className="text-xs text-slate-400">多端与共享技能请在详情中管理</span>}
                      {selectedIds.size > 0 && (
                        <button
                          onClick={clearSelection}
                          className="text-xs text-slate-400 hover:text-slate-200"
                        >
                          取消选择
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setBulkDeleteConfirm(true)}
                        disabled={selectedIds.size === 0}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-red-500/15 hover:bg-red-500/25 disabled:opacity-40 disabled:cursor-not-allowed border border-red-500/30 rounded-md text-xs font-medium text-red-300 transition-all"
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                        <span>删除所选 ({selectedIds.size})</span>
                      </button>
                    </div>
                  </div>
                )}

                {bulkDeleteResult && (
                  <div
                    className={`mb-4 p-3 rounded-lg text-sm border flex items-center justify-between ${
                      bulkDeleteResult.kind === 'ok'
                        ? 'bg-green-500/10 border-green-500/20 text-green-400'
                        : 'bg-red-500/10 border-red-500/20 text-red-400'
                    }`}
                  >
                    <span>{bulkDeleteResult.kind === 'ok' ? '✓ ' : '✗ '}{bulkDeleteResult.text}</span>
                    <button
                      onClick={() => setBulkDeleteResult(null)}
                      className="text-xs opacity-60 hover:opacity-100"
                    >
                      关闭
                    </button>
                  </div>
                )}

                {/* Content */}
                {loading && skills.length === 0 ? (
                  <div className="flex items-center justify-center h-64">
                    <div className="text-slate-400 flex flex-col items-center gap-3">
                      <div className="w-10 h-10 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
                      <span className="text-sm">正在扫描 Skills...</span>
                      <span className="text-xs text-slate-600">扫描全局和项目目录中</span>
                    </div>
                  </div>
                ) : stats.total === 0 ? (
                  !error && (
                    <section className="flex flex-col items-center text-center py-16 px-4" aria-live="polite">
                      <FolderSearch size={36} className="text-indigo-400 mb-4" aria-hidden="true" />
                      <h2 className="text-lg font-semibold text-slate-100">还没找到本地技能</h2>
                      <p className="text-sm text-slate-400 mt-2">
                        把包含 SKILL.md 的技能文件夹放进对应工具的 skills 目录，再重新扫描。
                      </p>
                      <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-2 my-5 text-left text-sm text-slate-400">
                        <dt>Claude Code</dt>
                        <dd className="font-mono text-slate-300">~/.claude/skills/</dd>
                        <dt>Codex</dt>
                        <dd className="font-mono text-slate-300">~/.codex/skills/</dd>
                      </dl>
                      <button
                        onClick={scan}
                        className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-sm font-medium text-white"
                      >
                        重新扫描
                      </button>
                    </section>
                  )
                ) : (
                  <SkillGrid
                    skills={skills}
                    emptyMessage={emptyMessage}
                    groupBy={groupBy}
                    onSkillClick={setSelectedSkill}
                    selectMode={selectMode}
                    selectedIds={selectedIds}
                    onSelectToggle={handleSelectToggle}
                  />
                )}
              </main>
            </div>
          </>
        )}

        <Footer onAboutClick={() => setAboutOpen(true)} />
      </div>

      {/* About modal */}
      <AboutModal
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        stats={stats}
        conflictCount={conflicts.length}
      />

      {/* Bulk delete confirm */}
      {bulkDeleteConfirm && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-100">批量删除确认</h3>
            <p className="text-sm text-slate-400">
              即将把 <span className="text-slate-200 font-semibold">{selectedIds.size}</span> 个 Skill 移到回收站。
              回收站保留 7 天,期间可恢复。
            </p>
            <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-800 divide-y divide-slate-800/60">
              {Array.from(selectedIds)
                .map((id) => allSkills.find((s) => s.id === id))
                .filter((s): s is Skill => !!s)
                .slice(0, 50)
                .map((s) => (
                  <div key={s.id} className="px-3 py-1.5 text-xs flex items-center gap-2">
                    <span className="text-slate-300 truncate flex-1">/{s.name}</span>
                    <span className="text-[10px] text-slate-600 shrink-0">{s.scope}</span>
                  </div>
                ))}
              {selectedIds.size > 50 && (
                <div className="px-3 py-1.5 text-[11px] text-slate-500 text-center">
                  ...还有 {selectedIds.size - 50} 个
                </div>
              )}
            </div>
            <div className="flex items-center gap-3 pt-1">
              <button
                onClick={performBulkDelete}
                disabled={bulkDeleting}
                className="px-4 py-2 bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 disabled:opacity-40 rounded-lg text-sm font-medium text-red-300 transition-all"
              >
                {bulkDeleting ? '删除中...' : `确认删除 ${selectedIds.size} 个`}
              </button>
              <button
                onClick={() => setBulkDeleteConfirm(false)}
                disabled={bulkDeleting}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 rounded-lg text-sm text-slate-300"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Detail modal */}
      {selectedSkill && (
        <SkillDetail
          key={selectedSkill.id}
          installations={allSkills.filter(s => s.name === (allSkills.find(item => item.id === selectedSkill.id) ?? selectedSkill).name)}
          onSelect={setSelectedSkill}
          skill={allSkills.find((skill) => skill.id === selectedSkill.id) ?? selectedSkill}
          projects={projects}
          onClose={() => setSelectedSkill(null)}
          onToggle={async (skill, enabled) => {
            const res = await fetch(`/api/skills/${skill.id}/toggle`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ enabled, skillName: skill.name }),
            })
            const data = await res.json()
            if (!res.ok || !data.ok) throw new Error(data.message || data.error || '操作失败')
            await scan()
          }}
          onSaveContent={async (skill, content) => {
            const res = await fetch(`/api/skills/${skill.id}/content`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ realPath: skill.realPath, content }),
            })
            const data = await res.json()
            if (!res.ok || !data.ok) throw new Error(data.message || data.error || '保存失败')
            await scan()
          }}
          onCopy={async (skill, targetScope, projectPath) => {
            const res = await fetch('/api/skills/copy', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sourcePath: skill.path, targetScope, projectPath, skillName: skill.name }),
            })
            const data = await res.json()
            if (!data.ok) throw new Error(data.error)
            await scan()
          }}
          onMove={async (skill, targetScope, projectPath) => {
            const res = await fetch('/api/skills/move', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sourcePath: skill.path, targetScope, projectPath, skillName: skill.name }),
            })
            const data = await res.json()
            if (!data.ok) throw new Error(data.error)
            setSelectedSkill(null)
            await scan()
          }}
          onDelete={async (skill) => {
            const res = await fetch(`/api/skills/${skill.id}`, {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ path: skill.path, skillName: skill.name }),
            })
            const data = await res.json()
            if (!data.ok) throw new Error(data.error)
            await scan()
            await refreshTrashCount()
          }}
        />
      )}
    </>
  )
}

export default App
