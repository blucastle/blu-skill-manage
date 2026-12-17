import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'

test('share and restore in an isolated home', async t => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'blu-share-')))
  const env = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const oldHome = process.env[env]
  process.env[env] = home
  assert.equal(os.homedir(), home)
  t.after(async () => {
    process.env[env] = oldHome
    await fs.rm(home, { recursive: true, force: true })
  })
  const { fullScan } = await import('../server/scanner/discovery.ts')
  const { sharingPlan, applySharing, sharingRoutes } = await import('../server/routes/sharing.ts')
  const dir = agent => path.join(home, '.' + agent, 'skills', 'demo')
  const main = dir('codex')
  const target = dir('codebuddy')
  const file = root => path.join(root, 'scripts/run')
  for (const root of [main, target]) {
    await fs.mkdir(path.dirname(file(root)), { recursive: true })
    await fs.writeFile(path.join(root, 'SKILL.md'), '---\nname: demo\ndescription: demo\n---\n')
    await fs.writeFile(file(root), root === main ? 'main' : 'original')
  }
  const scan = async root => {
    const { skills } = await fullScan()
    const skill = skills.find(s => s.path === root)
    assert.ok(skill)
    const plan = await sharingPlan(skill, skills)
    return { skill, plan, apply: (action, agents = [], backup) =>
      applySharing(skill, skills, { action, agents, backup, revision: plan.revision }) }
  }
  const initial = await scan(main)
  const app = Fastify()
  t.after(() => app.close())
  await app.register(sharingRoutes)
  const url = '/api/sharing/' + initial.skill.id
  const forbidden = await app.inject({ method: 'POST', url, headers: { origin: 'https://other.example' }, payload: {} })
  assert.equal(forbidden.statusCode, 403)
  assert.deepEqual(initial.plan.targets.find(s => s.agent === 'codebuddy').changes, ['scripts/run'])
  await assert.rejects(initial.apply('link', ['../bad']), /目标不可替换/)
  await fs.writeFile(file(target), 'edited')
  await assert.rejects(initial.apply('link', ['codebuddy']), /文件已变化/)
  assert.equal(await fs.readFile(file(target), 'utf8'), 'edited')
  const ready = await scan(main)
  const rename = fs.rename
  t.mock.method(fs, 'rename', async (src, dest) => {
    if (dest === dir('cursor')) throw new Error('forced rollback')
    return rename(src, dest)
  })
  await assert.rejects(ready.apply('copy', ['codebuddy', 'cursor']), /forced rollback/)
  t.mock.restoreAll()
  assert.equal(await fs.readFile(file(target), 'utf8'), 'edited')
  const result = await (await scan(main)).apply('link', ['codebuddy', 'cursor'])
  assert.equal(result.length, 2)
  assert.equal(await fs.realpath(target), main)
  assert.equal(await fs.realpath(dir('cursor')), main)
  await fs.writeFile(file(main), 'v2')
  assert.equal(await fs.readFile(file(target), 'utf8'), 'v2')
  const shared = await scan(target)
  assert.equal(shared.skill.status, '已共享')
  assert.equal(shared.plan.backups.length, 1)
  await assert.rejects(shared.apply('restore', [], '../../bad'), /备份/)
  await shared.apply('restore', [], shared.plan.backups[0])
  assert.equal(await fs.readFile(file(target), 'utf8'), 'edited')
  assert.equal(await fs.readFile(file(main), 'utf8'), 'v2')
  await (await scan(dir('cursor'))).apply('detach')
  await fs.writeFile(file(main), 'v3')
  assert.equal(await fs.readFile(file(dir('cursor')), 'utf8'), 'v2')
  await (await scan(main)).apply('copy', ['cursor'])
  assert.equal(await fs.readFile(file(dir('cursor')), 'utf8'), 'v3')
  assert.equal((await scan(dir('cursor'))).plan.backups.length, 1)
  await fs.mkdir(path.dirname(dir('workbuddy')), { recursive: true })
  await fs.symlink(path.join(home, 'missing'), dir('workbuddy'), 'dir')
  assert.equal((await scan(dir('workbuddy'))).skill.problem, '链接失效')
  await (await scan(main)).apply('link', ['workbuddy'])
  assert.equal(await fs.realpath(dir('workbuddy')), main)
  t.mock.method(fs, 'symlink', async () => { throw Object.assign(new Error('unsupported'), { code: 'EPERM' }) })
  const [fallback] = await (await scan(main)).apply('link', ['pi'])
  t.mock.restoreAll()
  assert.equal(fallback.mode, 'copy')
  assert.equal(await fs.readFile(file(path.join(home, '.pi/agent/skills/demo')), 'utf8'), 'v3')
  await fs.symlink(main, path.join(home, '.zcode'), 'dir')
  await assert.rejects((await scan(main)).apply('copy', ['zcode']), /目标不可替换/)
  await fs.symlink(file(target), path.join(main, 'external'))
  assert.equal((await scan(main)).plan.portable, false)
})
