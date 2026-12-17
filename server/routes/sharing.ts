import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { AGENTS } from '../scanner/agents.js'
import { inspectTree } from '../scanner/installations.js'
import { fullScan } from '../scanner/discovery.js'
import type { Skill } from '../types.js'
import { currentScan, invalidateCache } from './skills.js'

const tools = ['codex', 'claude-code', 'codebuddy', 'workbuddy', 'cursor', 'pi', 'zcode']
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
type Action = 'link' | 'copy' | 'detach' | 'restore'
type Change = { action: Action; agents?: string[]; backup?: string; revision: string }
type Tree = Awaited<ReturnType<typeof inspectTree>>
type Target = { agent: string; path: string; state: string; changes: string[]; digest?: string }

function root(agent: string) {
  const rel = AGENTS.find(a => a.id === agent)?.globalPaths[0]
  if (!rel || (!tools.includes(agent) && agent !== 'universal')) throw new Error('不支持该工具')
  return path.join(os.homedir(), rel)
}

async function stat(file: string) {
  try { return await fs.lstat(file) }
  catch (e: any) { if (e.code !== 'ENOENT') throw e }
}

// Never traverse redirected tool roots or backup directories when writing.
async function verifyParent(dir: string, create = false) {
  const home = os.homedir()
  let current = home
  for (const part of path.relative(home, dir).split(path.sep)) {
    if (!part || part === '..') throw new Error('目录越界')
    current = path.join(current, part)
    if (create) await fs.mkdir(current, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e })
    const info = await stat(current)
    if (info && !info.isDirectory()) throw new Error('目录包含链接或非目录项，请手动检查')
  }
}

function backupRoot(dest: string) {
  return path.join(os.homedir(), '.blu-skill-manage', 'backups', hash(dest))
}

function differences(a: Tree, b: Tree) {
  return [...new Set([...a.entries.keys(), ...b.entries.keys()])]
    .filter(key => a.entries.get(key) !== b.entries.get(key)).sort()
}

async function describeTarget(agent: string, source: Skill, tree: Tree, skills: Skill[]): Promise<Target> {
  const dir = root(agent)
  const local = skills.filter(s => path.dirname(s.path) === dir && s.name === source.name)
  const dest = local[0]?.path ?? path.join(dir, path.basename(source.path))
  const item = { agent, path: dest, changes: [] as string[] }
  try {
    await verifyParent(dir)
    if (local.length > 1) return { ...item, state: '同名目录不唯一' }
    const info = await stat(dest)
    if (!info) return { ...item, state: '未安装' }
    if (info.isSymbolicLink()) {
      const link = await fs.readlink(dest)
      const actual = await fs.realpath(dest).catch(() => null)
      return { ...item, digest: hash(link), state: actual === source.realPath ? '已共享' : actual ? '其他链接' : '链接失效' }
    }
    if (!info.isDirectory() || !local[0] || local[0].problem || local[0].linked) {
      return { ...item, state: '目录已占用' }
    }
    const other = await inspectTree(dest)
    if (!other.portable) return { ...item, state: '含内部链接' }
    return { ...item, digest: other.digest, changes: differences(tree, other),
      state: other.digest === tree.digest ? '独立副本' : '版本差异' }
  } catch { return { ...item, state: '无法安全写入' } }
}

export async function sharingPlan(source: Skill, skills: Skill[]) {
  const dest = source.path
  if (source.scope !== 'global' || path.dirname(dest) !== root(source.agent) || path.basename(dest).startsWith('.')) {
    throw new Error('请选择工具的全局技能目录')
  }
  await verifyParent(path.dirname(dest))
  const link = (await fs.lstat(dest)).isSymbolicLink()
  const actual = await fs.realpath(dest).catch(() => null)
  if (actual && actual !== source.realPath) throw new Error('目录已更改，请重新扫描')
  const dir = backupRoot(dest)
  await verifyParent(dir)
  const backups: string[] = []
  if (await stat(dir)) {
    for (const id of (await fs.readdir(dir)).sort().reverse()) {
      if (/^\d{13}-[a-f0-9-]{36}$/.test(id) && (await stat(path.join(dir, id)))?.isDirectory()) backups.push(id)
    }
  }
  const tree = actual && !source.problem ? await inspectTree(actual) : null
  const portable = !!tree?.portable && tree.entries.has('SKILL.md')
  const targets: Target[] = []
  if (!link && portable && tree && !source.readOnly) {
    for (const agent of tools) {
      if (agent !== source.agent) targets.push(await describeTarget(agent, source, tree, skills))
    }
  }
  const revision = hash([source.id, source.name, actual, link && await fs.readlink(dest), tree?.digest, targets, backups])
  return { targets, link, portable, backups, revision, digest: tree?.digest }
}

const eligible = ['未安装', '独立副本', '版本差异', '链接失效']
export async function applySharing(source: Skill, skills: Skill[], change: Change) {
  const plan = await sharingPlan(source, skills)
  if (plan.revision !== change.revision) throw new Error('文件已变化，请刷新后重新确认')
  const targets: Target[] = []
  let from = source.realPath
  let expected = plan.digest
  if (change.action === 'restore' || change.action === 'detach') {
    if (change.action === 'restore') {
      if (!change.backup || !plan.backups.includes(change.backup) || (!plan.link && source.linked)) {
        throw new Error('请先解除关联或选择有效备份')
      }
      from = path.join(backupRoot(source.path), change.backup)
      const tree = await inspectTree(from)
      if (!tree.portable || !tree.entries.has('SKILL.md')) throw new Error('备份无法安全恢复')
      expected = tree.digest
    } else if (!plan.link || !plan.portable) throw new Error('此链接无法转换为独立副本')
    targets.push({ agent: source.agent, path: source.path, state: '当前安装', changes: [] })
  } else {
    if (!['link', 'copy'].includes(change.action) || !Array.isArray(change.agents) || !change.agents.length) throw new Error('请选择目标工具')
    for (const agent of new Set(change.agents)) {
      const item = plan.targets.find(t => t.agent === agent)
      if (!item || !eligible.includes(item.state)) throw new Error('目标不可替换，请核对安装位置')
      targets.push(item)
    }
  }

  // Stage and verify every target before displacing anything. Renames preserve
  // the complete original directory, including its modes and untracked files.
  const stages: { target: Target; dir: string; mode: 'link' | 'copy'; backup?: string; installed?: boolean }[] = []
  const warnings: string[] = []
  try {
    for (const target of targets) {
      const parent = path.dirname(target.path)
      await verifyParent(parent, true)
      const dir = await fs.mkdtemp(path.join(parent, '.blu-tmp-'))
      const stage: typeof stages[number] = { target, dir, mode: 'copy' }
      stages.push(stage)
      const temp = path.join(dir, 'new')
      if (change.action === 'link') {
        try {
          await fs.symlink(from, temp, process.platform === 'win32' ? 'junction' : 'dir')
          stage.mode = 'link'
        } catch (e: any) {
          if (!['EPERM','EACCES','ENOSYS','ENOTSUP','EINVAL'].includes(e.code)) throw e
        }
      }
      if (stage.mode === 'copy') await fs.cp(from, temp, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false })
      const check = await inspectTree(temp)
      if (!check.portable || check.digest !== expected) throw new Error('内容校验失败，已取消')
    }
    if ((await sharingPlan(source, skills)).revision !== plan.revision) throw new Error('文件已变化，已取消')
    for (const stage of stages) {
      const dest = stage.target.path
      await verifyParent(path.dirname(dest))
      const existing = await stat(dest)
      if (stage.target.state === '未安装' && existing) throw new Error('目标目录已被占用')
      if (existing) {
        const isLink = existing.isSymbolicLink()
        const dir = isLink ? stage.dir : backupRoot(dest)
        await verifyParent(dir, true)
        const backup = path.join(dir, Date.now() + '-' + randomUUID())
        await fs.rename(dest, backup)
        stage.backup = backup
      }
      await fs.rename(path.join(stage.dir, 'new'), dest)
      stage.installed = true
    }
    return stages.map(s => ({ agent: s.target.agent, mode: s.mode, backup: !!s.backup && path.dirname(s.backup) !== s.dir }))
  } catch (e) {
    for (const stage of stages.slice().reverse()) {
      try {
        if (stage.installed) await fs.rename(stage.target.path, path.join(stage.dir, 'new'))
        if (stage.backup) await fs.rename(stage.backup, stage.target.path)
      } catch { warnings.push(stage.backup ?? stage.target.path) }
    }
    if (warnings.length) throw new Error('部分位置需手动恢复，请检查 ' + warnings.join('、'))
    throw e
  } finally {
    for (const { dir, backup } of stages) {
      if (backup && warnings.includes(backup)) continue
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export async function sharingRoutes(app: FastifyInstance) {
  let busy = false
  app.addHook('onRequest', async (req, reply) => {
    const site = req.headers['sec-fetch-site']
    const origin = req.headers.origin
    if ((site && site !== 'same-origin' && site !== 'none') ||
        (origin && origin !== 'http://' + req.headers.host) ||
        !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? '')) {
      return reply.code(403).send({ error: 'Forbidden' })
    }
  })
  app.get<{ Params: { id: string } }>('/api/sharing/:id', async (req, reply) => {
    const { skills } = await currentScan()
    const source = skills.find(s => s.id === req.params.id)
    if (!source) return reply.code(404).send({ error: '请重新扫描' })
    reply.header('Cache-Control', 'no-store')
    try { return await sharingPlan(source, skills) }
    catch (e: any) { return reply.code(400).send({ error: e.message }) }
  })
  app.post<{ Params: { id: string }; Body: Change }>('/api/sharing/:id', async (req, reply) => {
    if (busy) return reply.code(409).send({ error: '正在更新其他安装，请稍后重试' })
    busy = true
    try {
      const { skills } = await fullScan()
      const source = skills.find(s => s.id === req.params.id)
      if (!source || !req.body) throw new Error('请重新扫描')
      const results = await applySharing(source, skills, req.body)
      return { ok: true, results }
    } catch (e: any) { return reply.code(400).send({ error: e.message }) }
    finally { invalidateCache(); busy = false }
  })
}
