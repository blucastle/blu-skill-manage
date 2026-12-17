export interface SkillFrontmatter {
  name?: string
  description?: string
  'allowed-tools'?: string
  model?: string
  effort?: string
  'user-invocable'?: boolean
  'disable-model-invocation'?: boolean
  context?: string
  agent?: string
  paths?: string[]
  shell?: string
  'argument-hint'?: string
}

import type { AgentId } from './scanner/agents.js'
import type { CategorySummary, MergeSuggestion } from './scanner/taxonomy.js'
import type { HealthReport } from './scanner/health.js'

export interface Skill {
  id: string
  name: string
  description: string
  scope: 'global' | 'project' | 'plugin'
  agent: AgentId
  source: 'local' | 'newmax' | 'agents' | 'symlink' | 'unknown'
  category: string
  path: string
  realPath: string
  symlinkTarget?: string
  projectName?: string
  projectPath?: string
  frontmatter: SkillFrontmatter
  content: string
  files: string[]
  readOnly?: boolean
  enabled: boolean
  cardId?: string
  agents?: AgentId[]
  installCount?: number
  linked?: boolean
  status?: string
  issues?: string[]
  problem?: string
  hasConflict: boolean
  lastModified: string
}

export interface Project {
  name: string
  path: string
  skillCount: number
}

export interface ConflictGroup {
  issues: string[]
  changed: string[]
  name: string
  skills: Skill[]
}

export interface ScanPathReport {
  label: string
  path: string
  exists: boolean
  count: number
  error?: string
}

export interface ScanResult {
  skills: Skill[]
  projects: Project[]
  conflicts: ConflictGroup[]
  categories: CategorySummary[]
  mergeSuggestions: MergeSuggestion[]
  health: HealthReport
  stats: {
    total: number
    global: number
    project: number
    bySource: Record<string, number>
    byAgent: Record<string, number>
    byCategory: Record<string, number>
  }
  scannedPaths: ScanPathReport[]
  durationMs: number
}
