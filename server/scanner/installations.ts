import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import type { Skill, ConflictGroup } from '../types.js'

export async function inspectTree(root: string) {
  const entries = new Map<string, string>()
  let portable = true
  async function visit(relative: string) {
    const dir = path.join(root, relative)
    const names = (await fs.readdir(dir)).sort()
    for (const name of names) {
      const key = relative ? relative + '/' + name : name
      const file = path.join(dir, name)
      const stat = await fs.lstat(file)
      if (stat.isDirectory()) {
        entries.set(key, 'dir')
        await visit(key)
      } else if (stat.isFile()) {
        const hash = createHash('sha256')
        for await (const bytes of createReadStream(file)) hash.update(bytes)
        entries.set(key, (stat.mode & 0o111) + ':' + hash.digest('hex'))
      } else if (stat.isSymbolicLink()) {
        portable = false
        entries.set(key, 'link:' + await fs.readlink(file))
      } else throw new Error('目录含特殊文件，无法安全比较')
    }
  }
  await visit('')
  const digest = createHash('sha256').update(JSON.stringify([...entries])).digest('hex')
  return { entries, digest, portable }
}

export function groupByCard(skills: Skill[]) {
  const groups = new Map<string, Skill[]>()
  for (const skill of skills) {
    const id = skill.cardId ?? skill.id
    const group = groups.get(id) ?? []
    group.push(skill)
    groups.set(id, group)
  }
  return groups
}

export async function classifyInstallations(skills: Skill[]) {
  const names = new Map<string, Skill[]>()
  for (const skill of skills) {
    const group = names.get(skill.name) ?? []
    group.push(skill)
    names.set(skill.name, group)
  }
  const conflicts: ConflictGroup[] = []
  for (const [name, group] of names) {
    const trees = new Map<string, Awaited<ReturnType<typeof inspectTree>>>()
    const versions = new Map<string, Skill[]>()
    for (const s of group) {
      if (group.length > 1 && !s.problem && !trees.has(s.realPath)) {
        try { trees.set(s.realPath, await inspectTree(s.realPath)) }
        catch { s.problem = '目录无法完整读取' }
      }
      const tree = trees.get(s.realPath)
      // Internal links may have the same text but different destinations.
      const key = tree?.portable && !s.problem ? tree.digest : s.realPath
      const members = versions.get(key) ?? []
      members.push(s)
      versions.set(key, members)
    }
    const changed = new Set<string>()
    if (versions.size > 1) {
      const manifests = [...trees.values()].map(tree => tree.entries)
      for (const manifest of manifests) {
        for (const file of manifest.keys()) {
          if (manifests.some(m => m.get(file) !== manifest.get(file))) changed.add(file)
        }
      }
    }
    const issues = new Set<string>()
    for (const members of versions.values()) {
      const agents = [...new Set(members.map(s => s.agent))]
      for (const s of members) {
        s.cardId = members[0].id
        s.agents = agents
        s.installCount = members.length
        s.linked = members.some(other => other.id !== s.id && other.realPath === s.realPath)
        s.status = s.problem ? undefined : new Set(members.map(m => m.realPath)).size > 1 ? '多端安装'
          : members.length > 1 || s.symlinkTarget ? '已共享' : undefined
        s.issues = []
        if (s.problem) s.issues.push(s.problem)
        if (changed.size) s.issues.push('版本差异')
        if (group.some(other => other.agent === s.agent && other.realPath !== s.realPath &&
          other.scope !== 'plugin' && s.scope !== 'plugin' &&
          (other.scope === 'global' || s.scope === 'global' || other.projectPath === s.projectPath))) {
          s.issues.push('潜在覆盖')
        }
        s.hasConflict = s.issues.length > 0
        for (const reason of s.issues) issues.add(reason)
      }
      const labels = [...new Set(members.flatMap(s => s.issues ?? []))]
      for (const s of members) {
        s.issues = labels
        s.hasConflict = labels.length > 0
      }
    }
    if (issues.size) conflicts.push({ name, skills: group, issues: [...issues], changed: [...changed].sort() })
  }
  return conflicts
}
