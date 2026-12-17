import type { FastifyInstance } from 'fastify'
import os from 'os'
import { recentUsage } from '../scanner/usage.js'
import { fullScan } from '../scanner/discovery.js'
import { watchDiscoveredRoots } from '../scanner/watcher.js'
import metadata from '#package' with { type: 'json' }
import { AGENTS } from '../scanner/agents.js'
import type { ScanResult } from '../types.js'

let cachedResult: ScanResult | null = null

export function getCachedResult(): ScanResult | null {
  return cachedResult
}

export async function currentScan(): Promise<ScanResult> {
  if (!cachedResult) cachedResult = await fullScan()
  return cachedResult
}

export async function skillRoutes(app: FastifyInstance) {
  // Trigger full scan
  app.get('/api/scan', async () => {
    cachedResult = await fullScan()
    watchDiscoveredRoots(cachedResult.scannedPaths.filter((root) => root.exists).map((root) => root.path))
    return cachedResult
  })

  // History parsing runs separately so a cold log scan never delays the list.
  app.get<{ Querystring: { days?: string } }>('/api/usage', async (request, reply) => {
    const days = request.query.days === 'all' ? 'all' : Number(request.query.days ?? 7)
    if (days !== 'all' && (!Number.isSafeInteger(days) || days < 1)) {
      return reply.code(400).send({ error: '统计天数必须为正整数' })
    }
    const site = request.headers['sec-fetch-site']
    if (site && site !== 'same-origin' && site !== 'none') {
      return reply.code(403).send({ error: 'Forbidden' })
    }
    reply.header('Cache-Control', 'no-store')
    return recentUsage((await currentScan()).skills, days)
  })

  // Get all skills (with optional filters)
  app.get<{
    Querystring: { scope?: string; source?: string; agent?: string; category?: string; search?: string }
  }>('/api/skills', async (req) => {
    if (!cachedResult) {
      cachedResult = await fullScan()
    }

    let skills = [...cachedResult.skills]
    const { scope, source, agent, category, search } = req.query

    if (scope && scope !== 'all') {
      skills = skills.filter((s) => s.scope === scope)
    }
    if (source && source !== 'all') {
      skills = skills.filter((s) => s.source === source)
    }
    if (agent && agent !== 'all') {
      skills = skills.filter((s) => s.agent === agent)
    }
    if (category && category !== 'all') {
      skills = skills.filter((s) => s.category === category)
    }
    if (search) {
      const q = search.toLowerCase()
      skills = skills.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q),
      )
    }

    return { skills, stats: cachedResult.stats }
  })

  // Get single skill detail
  app.get<{ Params: { id: string } }>('/api/skills/:id', async (req, reply) => {
    if (!cachedResult) {
      cachedResult = await fullScan()
    }
    const skill = cachedResult.skills.find((s) => s.id === req.params.id)
    if (!skill) {
      return reply.status(404).send({ error: 'Skill not found' })
    }
    return skill
  })

  // Get the agent registry (id/name/icon) — used by the frontend filter UI
  app.get('/api/agents', async () => {
    return AGENTS.map((a) => ({ id: a.id, name: a.name, icon: a.icon }))
  })

  // Get discovered projects
  app.get('/api/projects', async () => {
    if (!cachedResult) {
      cachedResult = await fullScan()
    }
    return cachedResult.projects
  })

  // Get conflicts
  app.get('/api/conflicts', async () => {
    if (!cachedResult) {
      cachedResult = await fullScan()
    }
    return cachedResult.conflicts
  })

  // Get stats
  app.get('/api/stats', async () => {
    if (!cachedResult) {
      cachedResult = await fullScan()
    }
    return cachedResult.stats
  })

  // Diagnostic endpoint — useful for debugging "only found 1 skill" reports
  app.get('/api/debug', async () => {
    if (!cachedResult) {
      cachedResult = await fullScan()
    }
    return {
      version: metadata.version,
      node: process.version,
      platform: process.platform,
      cwd: process.cwd(),
      homedir: os.homedir(),
      env: {
        BLU_SKILL_MANAGE_EXTRA_PATHS: process.env.BLU_SKILL_MANAGE_EXTRA_PATHS || null,
        PORT: process.env.PORT || null,
      },
      scan: {
        durationMs: cachedResult.durationMs,
        totalSkills: cachedResult.stats.total,
        scannedPaths: cachedResult.scannedPaths,
      },
      stats: cachedResult.stats,
      health: cachedResult.health,
      categories: cachedResult.categories,
    }
  })
}

export function invalidateCache() {
  cachedResult = null
}
