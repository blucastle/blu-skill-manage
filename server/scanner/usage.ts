import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import os from 'node:os'
import path from 'node:path'
import { glob } from 'glob'
import type { Skill } from '../types.js'
import type { AgentId } from './agents.js'

const day = 86_400_000
const histories: [AgentId, string][] = [
  ['claude-code', '.claude/projects/**/*.jsonl'],
  ['codebuddy', '.codebuddy/projects/**/*.jsonl'],
  ['workbuddy', '.workbuddy/projects/**/*.jsonl'],
  ['pi', '.pi/agent/sessions/**/*.jsonl'],
  ['cursor', '.cursor/projects/*/agent-transcripts/**/*.jsonl'],
  ['codex', '.codex/sessions/**/*.jsonl'],
]

interface Event {
  time: number
  id?: string
  skill?: string
  file?: string
}
interface Count {
  calls: number
  reads: number
  last: number
}
type Json = Record<string, any>

function parseInput(value: unknown): Json {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return {} }
  }
  return value && typeof value === 'object' ? value : {}
}

// Only inspect structured tool calls. Text, tool results and skill catalogues
// frequently contain the same names and paths as real calls.
function extract(record: Json): Event[] {
  const message = record.message ?? record
  const stamp = record.timestamp ?? message.timestamp
  const time = typeof stamp === 'string' ? Date.parse(stamp) : stamp
  if (!Number.isFinite(time)) return []
  const body = record.type === 'response_item' ? record.payload : record
  const events: Event[] = []
  function add(tool: Json) {
    const callId = tool.call_id ?? tool.toolCallId ?? tool.id
    const id = typeof callId === 'string' ? callId : undefined
    const input = parseInput(tool.arguments ?? tool.input ?? tool.args)
    const name = typeof tool.name === 'string' ? tool.name.toLowerCase() : ''
    if (name === 'skill' || name === 'use_skill') {
      const skill = input.skill ?? input.name ?? input.skill_name
      if (typeof skill === 'string' && skill.length <= 256) events.push({ id, time, skill })
      return
    }
    if (['read', 'read_file', 'readfile'].includes(name)) {
      const file = input.file_path ?? input.path ?? input.filePath ?? input.target_file
      if (typeof file === 'string' && /[\\/]SKILL\.md$/i.test(file)) events.push({ id, time, file })
      return
    }
    // Codex records file reads as shell calls, sometimes inside an exec wrapper.
    // Restrict matching to literal read commands. Never run recorded code.
    let commands: string[] = []
    if (name === 'exec' && tool.type === 'custom_tool_call' && typeof tool.input === 'string') {
      const literals = tool.input.matchAll(/(?:^|[(:,\[\s])["'\x60]((?:cat|head|sed)\s+[^\n;&|\x60]{1,1024}?SKILL\.md["']?)["'\x60]/g)
      commands = Array.from(literals, match => match[1])
    } else if (['bash', 'exec_command', 'shell_command'].includes(name)) {
      commands = [input.cmd ?? input.command]
    }
    for (const cmd of commands) {
      if (typeof cmd !== 'string' || cmd.length > 4096) continue
      const match = /^(?:cat|head|sed)\s+(?:[^\n;&|<>]*?\s+)?["']?((?:\/|~\/|[a-z]:[\\/])[^"';&|<>\n]*?[\\/]SKILL\.md)["']?\s*$/i.exec(cmd)
      if (match) events.push({ id, time, file: match[1] })
    }
  }
  if (body?.type === 'function_call' || body?.type === 'custom_tool_call') add(body)
  else if ((message.role ?? record.role ?? record.type) === 'assistant' && Array.isArray(message.content)) {
    for (const part of message.content) {
      if (['tool_use', 'toolCall', 'tool-call', 'function_call'].includes(part?.type)) add(part)
    }
  }
  return events
}

// Cache only minimal event metadata. Reparse changed logs, including files
// truncated or replaced between scans. Never persist conversation data.
const cache = new Map<string, { size: number; modified: number; events: Event[] }>()
async function readHistory(file: string, cutoff: number): Promise<Event[]> {
  const info = await lstat(file)
  if (!info.isFile() || info.mtimeMs < cutoff) return []
  const cached = cache.get(file)
  if (cached?.size === info.size && cached.modified === info.mtimeMs) return cached.events
  const events: Event[] = []
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
  for await (const line of lines) {
    if (line.length > 2_000_000 || !/skill/i.test(line)) continue
    try {
      events.push(...extract(JSON.parse(line)))
    } catch {
      // A live session can have an unfinished last line.
    }
  }
  cache.set(file, { size: info.size, modified: info.mtimeMs, events })
  return events
}

async function zcodeHistory(home: string, cutoff: number): Promise<Event[]> {
  const file = path.join(home, '.zcode', 'cli', 'db', 'db.sqlite')
  if (!(await lstat(file).catch(() => null))?.isFile()) return []
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const rows = db.prepare(
      "SELECT time_created, json_extract(data, '$.callID') AS id, " +
      "json_extract(data, '$.tool') AS name, json_extract(data, '$.state.input') AS input " +
      "FROM part WHERE time_created >= ? AND json_valid(data) AND json_extract(data, '$.type') = 'tool' " +
      "AND lower(json_extract(data, '$.tool')) IN ('skill','use_skill','read','readfile','read_file')"
    ).all(cutoff)
    return rows.flatMap(row => extract({ type: 'function_call', timestamp: row.time_created, ...row }))
  } finally {
    db.close()
  }
}

export async function recentUsage(skills: Skill[], days: number, home = os.homedir()) {
  const now = Date.now()
  const cutoff = now - days * day
  const byPath = new Map<string, Skill>()
  const byName = new Map<string, Skill | null>()
  const counts: Record<string, Count> = {}
  const seen = new Set<string>()
  const files = new Set<string>()
  const unavailable = new Set<AgentId>()
  function normalize(file: string) {
    const key = path.normalize(file.replace(/^~[\\/]/, () => home + path.sep))
    return process.platform === 'win32' ? key.toLowerCase() : key
  }
  for (const skill of skills) {
    for (const root of [skill.path, skill.realPath]) byPath.set(normalize(path.join(root, 'SKILL.md')), skill)
    const key = skill.agent + '/' + skill.name
    byName.set(key, byName.has(key) ? null : skill)
  }
  function count(agent: AgentId, events: Event[]) {
    for (const event of events) {
      if (event.time < cutoff || event.time > now) continue
      const skill = event.file ? byPath.get(normalize(event.file)) : byName.get(agent + '/' + event.skill)
      if (!skill) continue
      if (event.id) {
        const key = [agent, skill.id, event.id].join(':')
        if (seen.has(key)) continue
        seen.add(key)
      }
      const total = counts[skill.id] ??= { calls: 0, reads: 0, last: 0 }
      if (event.file) total.reads++
      else total.calls++
      total.last = Math.max(event.time, total.last)
    }
  }

  for (const [agent, pattern] of histories) {
    const logs = await glob(pattern, {
      cwd: home, absolute: true, dot: true, nodir: true,
      ignore: ['**/tool-results/**', '**/*rollback*.jsonl'],
    }).catch(() => { unavailable.add(agent); return [] })
    for (const file of logs) {
      files.add(file)
      try { count(agent, await readHistory(file, cutoff)) } catch { unavailable.add(agent) }
    }
  }
  for (const file of cache.keys()) if (!files.has(file)) cache.delete(file)
  try { count('zcode', await zcodeHistory(home, cutoff)) } catch { unavailable.add('zcode') }
  return { days, counts, unavailable: [...unavailable] }
}
