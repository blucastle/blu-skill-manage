import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import os from 'node:os'
import path from 'node:path'
import { glob } from 'glob'
import { groupByCard } from './installations.js'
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
  session?: string
  task?: string
}
interface Count {
  uses: number
  calls: number
  reads: number
  last: number
}
type Json = Record<string, any>

function identifier(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value)
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : undefined
}

// A tool result can also have role=user. It continues the current turn.
function startsTurn(record: Json): boolean {
  const message = record.type === 'response_item' ? record.payload : record.message ?? record
  if ((message?.role ?? record.type) !== 'user' || record.isMeta || record.toolUseResult) return false
  return !Array.isArray(message?.content) || !message.content.some((part: Json) =>
    ['tool_result', 'toolResult', 'tool-result', 'function_call_output'].includes(part?.type))
}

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
  const turns = new Map<string, string>()
  let session = file
  let lineNumber = 0
  for await (const line of lines) {
    lineNumber++
    if (line.length > 2_000_000) continue
    const mayUseSkill = /skill/i.test(line)
    if (!mayUseSkill && !/"(?:user|task_started|turn_context|session_meta|session|turn_id|turnId|taskId|task_id)"/.test(line)) continue
    try {
      const record = JSON.parse(line)
      const payload = record.payload ?? {}
      const header = record.type === 'session_meta' ? payload.session_id ?? payload.id
        : record.type === 'session' ? record.id : undefined
      session = identifier(record.sessionId ?? record.session_id ?? header) ?? session
      const turn = identifier(record.turn_id ?? record.turnId ?? record.task_id ?? record.taskId ??
        payload.turn_id ?? payload.task_id ?? record.message?.turn_id ?? record.message?.turnId)
      if (turn) turns.set(session, 'turn:' + turn)
      else if (startsTurn(record)) {
        turns.set(session, 'user:' + (identifier(record.uuid ?? record.id) ?? lineNumber))
      }
      if (!mayUseSkill) continue
      for (const event of extract(record)) {
        events.push({ ...event, session, task: turns.get(session) })
      }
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
    const columns = (table: string) => new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name))
    const parts = columns('part')
    const messages = columns('message')
    const canJoin = parts.has('message_id') && messages.has('id') && messages.has('data')
    const session = parts.has('session_id') ? 'p.session_id' : "json_extract(p.data, '$.sessionID')"
    const task = canJoin ? "json_extract(m.data, '$.parentID')" : 'NULL'
    const rows = db.prepare(
      'SELECT ' + session + ' AS session, ' + task + ' AS task, ' +
      "p.time_created, json_extract(p.data, '$.callID') AS id, " +
      "json_extract(p.data, '$.tool') AS name, json_extract(p.data, '$.state.input') AS input " +
      'FROM part p ' + (canJoin ? 'LEFT JOIN message m ON m.id = p.message_id AND json_valid(m.data) ' : '') +
      "WHERE p.time_created >= ? AND json_valid(p.data) AND json_extract(p.data, '$.type') = 'tool' " +
      "AND lower(json_extract(p.data, '$.tool')) IN ('skill','use_skill','read','readfile','read_file')"
    ).all(cutoff)
    return rows.flatMap(row => extract({ type: 'function_call', timestamp: row.time_created, ...row })
      .map(event => ({ ...event, session: identifier(row.session), task: identifier(row.task) })))
  } finally {
    db.close()
  }
}

export async function recentUsage(skills: Skill[], days: number | 'all', home = os.homedir()) {
  const now = Date.now()
  const cutoff = days === 'all' ? 0 : now - days * day
  const observed = new Set<AgentId>()
  const ambiguous = new Set<string>()
  const usedPaths = new Set<string>()
  const byPath = new Map<string, Skill>()
  const byName = new Map<string, Skill | null>()
  const counts: Record<string, Count> = {}
  const byAgent: Record<string, Record<string, Count>> = {}
  const seen = new Set<string>()
  const tasks = new Set<string>()
  const fallback = new Map<string, { total: Count; times: number[] }>()
  const files = new Set<string>()
  const unavailable = new Set<AgentId>()
  function normalize(file: string) {
    const key = path.normalize(file.replace(/^~[\\/]/, () => home + path.sep))
    return process.platform === 'win32' ? key.toLowerCase() : key
  }
  for (const skill of skills) {
    for (const root of [skill.path, skill.realPath]) byPath.set(normalize(path.join(root, 'SKILL.md')), skill)
    const key = skill.agent + '/' + skill.name
    const existing = byName.get(key)
    byName.set(key, existing === undefined || (existing && existing.cardId && existing.cardId === skill.cardId) ? skill : null)
  }
  function count(agent: AgentId, events: Event[]) {
    for (const event of events) {
      if (event.time < cutoff || event.time > now) continue
      observed.add(agent)
      const nameKey = agent + '/' + event.skill
      const fileKey = event.file ? normalize(event.file) : undefined
      const skill = fileKey ? byPath.get(fileKey) : byName.get(nameKey)
      if (skill === null) ambiguous.add(nameKey)
      if (!skill) continue
      if (days === 'all') usedPaths.add(normalize(skill.realPath))
      const card = skill.cardId ?? skill.id
      const scope = JSON.stringify([agent, event.session, card])
      if (event.id) {
        const key = scope + (event.file ? ':read:' : ':call:') + event.id
        if (seen.has(key)) continue
        seen.add(key)
      }
      const perTool = byAgent[card] ??= {}
      const total = perTool[agent] ??= { uses: 0, calls: 0, reads: 0, last: 0 }
      if (event.file) total.reads++
      else total.calls++
      total.last = Math.max(event.time, total.last)
      if (event.task) {
        const key = scope + ':' + event.task
        if (!tasks.has(key)) total.uses++
        tasks.add(key)
      } else if (event.session) {
        const group = fallback.get(scope) ?? { total, times: [] }
        group.times.push(event.time)
        fallback.set(scope, group)
      } else {
        // Older databases may not identify sessions. Never merge unrelated sessions by time alone.
        total.uses++
      }
    }
  }

  for (const [agent, pattern] of histories) {
    const sources = days === 'all' && agent === 'codex' ? [pattern, '.codex/archived_sessions/**/*.jsonl'] : pattern
    const logs = await glob(sources, {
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
  // Fixed windows anchored at the first event prevent an endless chain of merged uses.
  for (const { total, times } of fallback.values()) {
    let start = -Infinity
    for (const time of times.sort((a, b) => a - b)) {
      if (time - start < 60_000) continue
      start = time
      total.uses++
    }
  }
  for (const [id, tools] of Object.entries(byAgent)) {
    const total = counts[id] = { uses: 0, calls: 0, reads: 0, last: 0 }
    for (const item of Object.values(tools)) {
      total.uses += item.uses
      total.calls += item.calls
      total.reads += item.reads
      total.last = Math.max(total.last, item.last)
    }
  }
  const groups = groupByCard(skills)
  // No history for the tool, unreadable logs or ambiguous matches are unknown,
  // not evidence that the skill was never used.
  const unusedIds = days === 'all' ? [...groups].filter(([id, members]) =>
    !counts[id] && members.every(skill => !skill.problem && observed.has(skill.agent) &&
      !unavailable.has(skill.agent) && !usedPaths.has(normalize(skill.realPath)) &&
      !ambiguous.has(skill.agent + '/' + skill.name))
  ).map(([id]) => id) : undefined
  const unknownCount = unusedIds ? groups.size - unusedIds.length - Object.keys(counts).length : undefined
  return { days, counts, byAgent, unavailable: [...unavailable], unusedIds, unknownCount }
}
