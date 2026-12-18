import { Tasks } from '../dist/tasks.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { github } from '../dist/github.js'

test('private PR wake validates destination and batches fixed stdin', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'duet-gh-'))
  const path = process.env.PATH
  t.after(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true })
  })
  process.env.PATH = dir
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
case "$*" in
  'auth status --hostname github.com') exit 0 ;;
  'api repos/org/inbox/pulls/7 '*) /bin/cat pr ;;
  'pr comment 7 --repo org/inbox --body-file -') /bin/cat >> comments ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 })
  assert.throws(() => github(dir, 'org/inbox#0'))
  const notify = github(dir, 'org/inbox#7')
  for (const [state, privateRepo] of [['open',false],['closed',true],['open',true]]) {
    writeFileSync(join(dir, 'pr'), JSON.stringify({ state, private: privateRepo, name: 'org/inbox' }))
    if (state !== 'open' || !privateRepo) await assert.rejects(notify(), /open PR/)
  }
  const tasks = new Tasks(':memory:', notify)
  const job = await tasks.create(dir, true, 'review', 'private work')
  assert.equal(job.state, 'wake_requested')
  await notify()
  assert.equal(tasks.get(job.task_id).state, 'wake_delivered')
  const { task } = await tasks.claim()
  assert.equal(task.assistant, 'duet')
  assert.equal(task.instructions, 'private work')
  assert.equal(task.state, 'accepted')
  assert.equal(readFileSync(join(dir, 'comments'), 'utf8'),
    'scv-call: new work is waiting. Call get_assignment.\n')
})

test('shutdown interrupts a slow GitHub wake and records the outcome', { timeout: 5000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'duet-gh-'))
  const path = process.env.PATH
  t.after(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true })
  })
  process.env.PATH = dir
  writeFileSync(join(dir, 'gh'), '#!/bin/sh\nexec /bin/sleep 6\n', { mode: 0o700 })
  const tasks = new Tasks(':memory:', github(dir, 'org/inbox#7'))
  const job = await tasks.create(dir, true, 'review', 'wait')
  await tasks.drain()
  assert.equal(tasks.get(job.task_id).state, 'wake_failed')
})
