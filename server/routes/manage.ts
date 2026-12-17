import type { FastifyInstance } from 'fastify'
import fs from 'fs/promises'
import path from 'path'
import os from 'os'
import { AGENTS } from '../scanner/agents.js'
import { currentScan, invalidateCache } from './skills.js'
import { createSnapshot } from '../versioning/store.js'
import { moveToTrash } from '../trash/store.js'

const homedir = os.homedir()
const settingsPath = path.join(homedir, '.claude', 'settings.json')

async function readSettings(): Promise<any> {
  try {
    const raw = await fs.readFile(settingsPath, 'utf-8')
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

async function writeSettings(settings: any): Promise<void> {
  await fs.writeFile(settingsPath, JSON.stringify(settings, null, 2), 'utf-8')
}

interface Transfer {
  sourcePath: string
  targetScope: 'global' | 'project'
  projectPath?: string
  skillName: string
}

async function resolveTransfer({ sourcePath, targetScope, projectPath, skillName }: Transfer) {
  // The display name comes from untrusted frontmatter. It must be a single
  // directory name on both Windows and POSIX.
  if (typeof skillName !== 'string' || !skillName.trim() || /^\.+$/.test(skillName)
    || /[\\/:\x00-\x1f]/.test(skillName)) return null
  const { projects, skills } = await currentScan()
  const skill = skills.find((s) => s.path === sourcePath)
  if (!skill || await fs.realpath(sourcePath) !== skill.realPath) return null
  if (skill.readOnly) return null
  const root = targetScope === 'global' ? homedir : projects.find((p) => p.path === projectPath)?.path
  if (!root) return null
  const agent = AGENTS.find((item) => item.id === skill.agent)
  const location = targetScope === 'global' ? agent?.globalPaths[0] : agent?.projectPaths[0]
  // Agents without their own project directory can share the universal path.
  const fallback = ['codex', 'github-copilot', 'gemini-cli'].includes(skill.agent) ? '.agents/skills' : '.claude/skills'
  return { realSource: skill.realPath, targetDir: path.join(root, location ?? fallback, skillName) }
}

export async function manageRoutes(app: FastifyInstance) {
  // Toggle skill enabled/disabled
  app.put<{
    Params: { id: string }
    Body: { enabled: boolean; skillName: string }
  }>('/api/skills/:id/toggle', async (req) => {
    const { enabled, skillName } = req.body
    const { skills } = await currentScan()
    if (!skills.some((s) => s.id === req.params.id && s.name === skillName && s.agent === 'claude-code')) {
      return { ok: false, error: '仅支持切换 Claude Code 技能的启用状态' }
    }
    const settings = await readSettings()

    if (!settings.permissions) settings.permissions = {}
    if (!settings.permissions.deny) settings.permissions.deny = []

    const rule = `Skill(${skillName})`
    const idx = settings.permissions.deny.indexOf(rule)

    if (enabled && idx >= 0) {
      // Remove from deny list to enable
      settings.permissions.deny.splice(idx, 1)
    } else if (!enabled && idx < 0) {
      // Add to deny list to disable
      settings.permissions.deny.push(rule)
    }

    await writeSettings(settings)
    invalidateCache()
    return { ok: true, enabled }
  })

  // Update SKILL.md content
  app.put<{
    Params: { id: string }
    Body: { realPath: string; content: string }
  }>('/api/skills/:id/content', async (req, reply) => {
    const { realPath, content } = req.body
    const { skills } = await currentScan()
    if (!skills.some((s) => s.id === req.params.id && s.realPath === realPath && !s.readOnly)) {
      return reply.code(400).send({ ok: false, error: 'Skill 路径已变更，请重新扫描' })
    }
    const skillMdPath = path.join(realPath, 'SKILL.md')

    // Verify the file exists
    try {
      if (await fs.realpath(skillMdPath) !== skillMdPath) {
        return { ok: false, error: '无法覆盖链接到其他位置的 SKILL.md' }
      }
    } catch {
      return { ok: false, error: 'SKILL.md not found' }
    }

    // Auto-snapshot before overwriting (save the old version)
    const skillName = path.basename(realPath)
    try {
      await createSnapshot(realPath, skillName, '编辑前自动备份', 'auto')
    } catch {}

    await fs.writeFile(skillMdPath, content, 'utf-8')

    // Snapshot the new version
    try {
      await createSnapshot(realPath, skillName, '通过编辑器保存', 'auto')
    } catch {}

    invalidateCache()
    return { ok: true }
  })

  // Copy skill to another location
  app.post<{ Body: Transfer }>('/api/skills/copy', async (req) => {
    const transfer = await resolveTransfer(req.body)
    if (!transfer) return { ok: false, error: 'Skill 名称或路径无效，请重新扫描' }
    const { realSource, targetDir } = transfer

    // Check if target already exists
    try {
      await fs.access(targetDir)
      return { ok: false, error: '目标位置已存在同名 Skill' }
    } catch {
      // Good — doesn't exist
    }

    // Copy directory recursively
    await copyDir(realSource, targetDir)
    invalidateCache()
    return { ok: true, targetDir }
  })

  // Move skill (copy + delete source)
  app.post<{ Body: Transfer }>('/api/skills/move', async (req) => {
    const { sourcePath } = req.body
    const transfer = await resolveTransfer(req.body)
    if (!transfer) return { ok: false, error: 'Skill 名称或路径无效，请重新扫描' }
    if ((await currentScan()).skills.some(s => s.path === sourcePath && s.linked)) return { ok: false, error: '请先解除共享' }
    const { realSource, targetDir } = transfer

    try {
      await fs.access(targetDir)
      return { ok: false, error: '目标位置已存在同名 Skill' }
    } catch {}

    await copyDir(realSource, targetDir)

    // Remove the source (if symlink, just remove the link; if dir, remove recursively)
    const stat = await fs.lstat(sourcePath)
    if (stat.isSymbolicLink()) {
      await fs.unlink(sourcePath)
    } else {
      await fs.rm(sourcePath, { recursive: true })
    }

    invalidateCache()
    return { ok: true, targetDir }
  })

  // Delete skill (soft delete → recycle bin; 7-day TTL)
  app.delete<{
    Params: { id: string }
    Body: { path: string; skillName?: string }
  }>('/api/skills/:id', async (req, reply) => {
    const skillPath = req.body.path
    const skillName = req.body.skillName
    const { skills } = await currentScan()
    if (!skills.some((s) => s.id === req.params.id && s.path === skillPath && !s.readOnly && !s.linked)) {
      return reply.code(400).send({ ok: false, error: 'Skill 路径已变更，请重新扫描' })
    }

    try {
      const meta = await moveToTrash(skillPath, skillName)
      invalidateCache()
      return { ok: true, trashId: meta.id, expiresAt: meta.expiresAt }
    } catch (err: any) {
      reply.status(500)
      return { ok: false, error: err?.message || '删除失败' }
    }
  })

  // Batch delete — move many skills to trash in one call
  app.post<{
    Body: { items: { id: string; path: string; skillName?: string }[] }
  }>('/api/skills/batch/delete', async (req, reply) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : []
    if (items.length === 0) {
      reply.status(400)
      return { ok: false, error: '未提供要删除的 skill' }
    }

    const results: {
      id: string
      skillName?: string
      ok: boolean
      trashId?: string
      error?: string
    }[] = []

    const { skills } = await currentScan()
    const paths = new Map(skills.filter((s) => !s.readOnly && !s.status).map((s) => [s.id, s.path]))
    for (const item of items) {
      if (!item || typeof item.path !== 'string' || paths.get(item.id) !== item.path) {
        results.push({ id: item?.id || '(unknown)', ok: false, error: 'Skill 路径无效，请重新扫描' })
        continue
      }
      try {
        const meta = await moveToTrash(item.path, item.skillName)
        results.push({
          id: item.id,
          skillName: item.skillName,
          ok: true,
          trashId: meta.id,
        })
      } catch (err: any) {
        results.push({
          id: item.id,
          skillName: item.skillName,
          ok: false,
          error: err?.message || '删除失败',
        })
      }
    }

    invalidateCache()

    const okCount = results.filter((r) => r.ok).length
    const failCount = results.length - okCount
    return { ok: failCount === 0, okCount, failCount, results }
  })
}

async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true })
  const entries = await fs.readdir(src, { withFileTypes: true })
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name)
    const destPath = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath)
    } else {
      await fs.copyFile(srcPath, destPath)
    }
  }
}
