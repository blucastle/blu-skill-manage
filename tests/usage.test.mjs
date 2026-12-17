import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { recentUsage } from '../server/scanner/usage.ts'
import { sortByUsage } from '../web/src/usageSort.ts'

test('rank by merged uses and latest timestamp, preserving ties and missing records', () => {
  const skills = Object.freeze(['none', 'read', 'a', 'b', 'c'].map(id => ({ id })))
  const counts = {
    read: { uses: 3, reads: 3, calls: 0, last: 1 },
    a: { uses: 1, reads: 0, calls: 2, last: 4 },
    b: { uses: 2, reads: 1, calls: 4, last: 2 },
    c: { uses: 1, reads: 0, calls: 2, last: 3 },
  }
  const order = sort => sortByUsage(skills, counts, sort).map(skill => skill.id)
  assert.deepEqual(order('uses-desc'), ['read', 'b', 'a', 'c', 'none'])
  assert.deepEqual(order('uses-asc'), ['a', 'c', 'b', 'read', 'none'])
  assert.deepEqual(order('last-desc'), ['a', 'c', 'b', 'read', 'none'])
  assert.deepEqual(order('last-asc'), ['read', 'b', 'c', 'a', 'none'])
  assert.equal(sortByUsage(skills, counts, 'default'), skills)
  assert.equal(sortByUsage(skills, undefined, 'uses-desc'), skills)
})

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
    b: { uses: 1, calls: 0, reads: 1, last: now },
    c: { uses: 1, calls: 1, reads: 0, last: now },
  })
  assert.equal((await recentUsage(skills, 14, home)).counts.c.calls, 2)
  assert.equal((await recentUsage(skills, 10, home)).counts.c.calls, 1)
  assert.equal((await recentUsage(skills, 11, home)).counts.c.calls, 2)
  await appendFile(log, '\n' + JSON.stringify({ ...call, id: 'new' }))
  assert.equal((await recentUsage(skills, 7, home)).counts.c.calls, 2)
  await writeFile(log, JSON.stringify(read))
  assert.equal((await recentUsage(skills, 7, home)).counts.c, undefined)
})

async function fixture(t, agent, dir) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'blu-turns-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const logs = path.join(home, dir)
  await mkdir(logs, { recursive: true })
  const skill = { agent, id: 's', name: 'test', path: home, realPath: home }
  const input = { file_path: path.join(home, 'SKILL.md') }
  const now = Date.now() - 1000
  const call = { type: 'function_call', name: 'Skill', input: { skill: 'test' }, timestamp: now }
  const read = { ...call, name: 'Read', input }
  const write = (rows, file = 'session.jsonl') =>
    writeFile(path.join(logs, file), rows.map(row => JSON.stringify(row)).join('\n'))
  const count = async () => {
    const result = await recentUsage([skill], 7, home)
    assert.deepEqual(result.unavailable, [])
    return result.counts.s
  }
  return { logs, now, call, read, write, count }
}

test('one use per user turn, including a read-only turn and excluding tool results as boundaries', async t => {
  const { now, call, read, write, count } = await fixture(t, 'claude-code', '.claude/projects')
  const user = { type: 'user', message: { role: 'user', content: 'hello' } }
  await write([
    user, { ...call, id: 'a', timestamp: now - 120000 },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result' }] } },
    { ...read, id: 'b', timestamp: now - 500 }, { ...read, id: 'b', timestamp: now - 500 },
    { ...read, id: 'c' },
    user, { ...read, id: 'd' },
  ])
  assert.deepEqual(await count(), { uses: 2, calls: 1, reads: 3, last: now })
})

test('explicit turn IDs merge across time and remain separate across sessions and turns', async t => {
  const { now, call, read, write, count } = await fixture(t, 'codex', '.codex/sessions')
  const turn = turn_id => ({ type: 'turn_context', payload: { turn_id } })
  const item = (payload, timestamp = now) => ({ type: 'response_item', timestamp, payload })
  await write([turn('a'), item(call, now - 90000), item(read), turn('b'), item(read)])
  await write([turn('a'), item(call)], 'other.jsonl')
  assert.deepEqual(await count(), { uses: 3, calls: 2, reads: 2, last: now })
})

test('fallback windows are sorted, fixed at 60 seconds and isolated by session', async t => {
  const { now, call, read, write, count } = await fixture(t, 'workbuddy', '.workbuddy/projects')
  await write([
    { ...read, sessionId: 'a', id: 'x' },
    { ...call, sessionId: 'a', timestamp: now - 60000 },
    { ...read, sessionId: 'a', timestamp: now - 1000 },
    { ...read, sessionId: 'b', id: 'x' },
  ])
  assert.deepEqual(await count(), { uses: 3, calls: 1, reads: 3, last: now })
})

test('ZCode groups assistant messages by parent request without losing call/read details', async t => {
  const { logs, now, read, count } = await fixture(t, 'zcode', '.zcode/cli/db')
  const db = new DatabaseSync(path.join(logs, 'db.sqlite'))
  try {
    db.exec('CREATE TABLE message(id TEXT PRIMARY KEY, data TEXT); CREATE TABLE part(session_id TEXT, message_id TEXT, time_created INTEGER, data TEXT)')
    for (const [id, parentID, tool, time] of [['a', 'u1', 'Skill', now - 90000], ['b', 'u1', 'Read', now], ['c', 'u2', 'Read', now]]) {
      db.prepare('INSERT INTO message VALUES (?, ?)').run(id, JSON.stringify({ parentID }))
      const input = tool === 'Skill' ? { skill: 'test' } : read.input
      db.prepare('INSERT INTO part VALUES (?, ?, ?, ?)').run('s', id, time, JSON.stringify({ type: 'tool', tool, callID: id, state: { input } }))
    }
  } finally {
    db.close()
  }
  assert.deepEqual(await count(), { uses: 2, calls: 1, reads: 2, last: now })
})

test('never used looks beyond the selected range, covers archives and excludes uncertain matches', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'blu-unused-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const sessions = path.join(home, '.codex/sessions')
  const archive = path.join(home, '.codex/archived_sessions')
  await Promise.all([sessions, archive].map(dir => mkdir(dir, { recursive: true })))
  const skill = (id, name = id, agent = 'codex') => ({
    id, name, agent, path: path.join(home, id), realPath: path.join(home, id),
  })
  const skills = [
    skill('unused'), skill('old'), skill('archived'), skill('a', 'same'), skill('b', 'same'),
    skill('no-history', 'other', 'workbuddy'), { ...skill('alias'), realPath: path.join(home, 'old') },
  ]
  const call = name => JSON.stringify({
    type: 'function_call', name: 'Skill', input: { skill: name }, timestamp: Date.now() - 90 * 86400000,
  })
  const run = path.join(sessions, 'run.jsonl')
  await writeFile(run, [call('old'), call('same')].join('\n'))
  await writeFile(path.join(archive, 'older.jsonl'), call('archived'))
  const month = await recentUsage(skills, 30, home)
  assert.deepEqual(month.counts, {})
  assert.deepEqual(sortByUsage(skills, undefined, 'never'), [])
  const all = await recentUsage(skills, 'all', home)
  assert.deepEqual(all.unusedIds, ['unused'])
  assert.equal(all.unknownCount, 4)
  assert.deepEqual(sortByUsage(skills, all.counts, 'never', all.unusedIds), [skills[0]])
  assert.deepEqual(sortByUsage(skills.slice(1), all.counts, 'never', all.unusedIds), [])
  await appendFile(run, '\n' + call('unused'))
  assert.deepEqual((await recentUsage(skills, 'all', home)).unusedIds, [])
  await writeFile(run, '')
  await writeFile(path.join(archive, 'older.jsonl'), '')
  const empty = await recentUsage(skills, 'all', home)
  assert.deepEqual(empty.unusedIds, [])
  assert.equal(empty.unknownCount, skills.length)
})

test('identical installs share a card and retain per-tool counts, different scripts split versions', async t => {
  const { classifyInstallations } = await import('../server/scanner/installations.ts')
  const home = await mkdtemp(path.join(os.tmpdir(), 'blu-cards-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const skills = []
  for (const agent of ['workbuddy', 'codebuddy']) {
    const root = path.join(home, '.' + agent)
    const dir = path.join(root, 'skills', 'test')
    await mkdir(path.join(dir, 'scripts'), { recursive: true })
    await writeFile(path.join(dir, 'SKILL.md'), 'same')
    await writeFile(path.join(dir, 'scripts/run'), 'v1')
    await mkdir(path.join(root, 'projects'))
    await writeFile(path.join(root, 'projects/s.jsonl'), JSON.stringify({
      type: 'function_call', name: 'Skill', input: { skill: 'test' }, timestamp: Date.now() - 500,
    }))
    skills.push({ id: agent, agent, name: 'test', scope: 'global', realPath: dir, path: dir })
  }
  assert.deepEqual(await classifyInstallations(skills), [])
  assert.equal(skills[1].status, '多端安装')
  const report = await recentUsage(skills, 7, home)
  assert.equal(report.counts.workbuddy.uses, 2)
  assert.equal(report.byAgent.workbuddy.codebuddy.uses, 1)
  await writeFile(path.join(skills[1].path, 'scripts/run'), 'v2')
  const [issue] = await classifyInstallations(skills)
  assert.deepEqual(issue.changed, ['scripts/run'])
  assert.deepEqual(issue.issues, ['版本差异'])
  skills[1].agent = 'workbuddy'
  skills[1].scope = 'project'
  assert.ok((await classifyInstallations(skills))[0].issues.includes('潜在覆盖'))
  skills[1].realPath = skills[0].realPath
  assert.deepEqual(await classifyInstallations(skills), [])
  assert.equal(skills[1].status, '已共享')
})
