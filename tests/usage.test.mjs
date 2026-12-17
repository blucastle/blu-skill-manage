import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { recentUsage } from '../server/scanner/usage.ts'

test('refresh counts dated requests once and skips ambiguous names and conversation text', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'blu-usage-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const logs = path.join(home, '.workbuddy/projects/demo')
  await mkdir(logs, { recursive: true })
  const log = path.join(logs, 'session.jsonl')
  const makeSkill = (id, name) => ({
    agent: 'workbuddy', id, name, path: path.join(home, id), realPath: path.join(home, id),
  })
  const skills = [makeSkill('a', 'daily'), makeSkill('b', 'daily'), makeSkill('c', 'weekly')]
  const now = Date.now() - 1000
  const call = { id: 'one', type: 'function_call', name: 'Skill', input: { skill: 'weekly' }, timestamp: now }
  const read = { ...call, id: 'read', name: 'Read', input: { file_path: path.join(home, 'b', 'SKILL.md') } }
  const rows = [
    call, call, read,
    { ...call, id: 'ambiguous', input: { skill: 'daily' } },
    { ...call, id: 'older', timestamp: now - 10 * 86400000 },
    { ...call, id: 'no-time', timestamp: undefined },
    { ...call, id: 'result', type: 'function_call_result' },
    { role: 'user', timestamp: now, content: 'Use the weekly skill' },
  ]
  await writeFile(log, rows.map(row => JSON.stringify(row)).join('\n') + '\n{"type":')
  const first = await recentUsage(skills, 7, home)
  assert.deepEqual(first.counts, {
    b: { calls: 0, reads: 1, last: now },
    c: { calls: 1, reads: 0, last: now },
  })
  assert.equal((await recentUsage(skills, 14, home)).counts.c.calls, 2)
  await appendFile(log, '\n' + JSON.stringify({ ...call, id: 'new' }))
  assert.equal((await recentUsage(skills, 7, home)).counts.c.calls, 2)
  await writeFile(log, JSON.stringify(read))
  assert.equal((await recentUsage(skills, 7, home)).counts.c, undefined)
})
