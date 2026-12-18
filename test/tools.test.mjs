import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  existsSync,
  readdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { once } from 'node:events'
import { Tasks } from '../dist/tasks.js'
import { application } from '../dist/http.js'
import { developer, remote } from '../dist/mcp.js'

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'duet-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function connect(t, server) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  await server.connect(b)
  await client.connect(a)
  t.after(() => client.close())
  return {
    client,
    call: async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args })
      if (r.isError) throw Error(r.content[0].text)
      return r.structuredContent
    },
  }
}

test('glob_files, search_files, git, run_check, rules, and opt-in run_command', async (t) => {
  const dir = scratch(t)
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
  git('init', '-b', 'feature')
  mkdirSync(join(dir, 'src'))
  mkdirSync(join(dir, 'node_modules/pkg'), { recursive: true })
  writeFileSync(join(dir, 'src/app.ts'), 'export const hello = "world"\n')
  writeFileSync(join(dir, 'README.md'), '# Demo\nhello world\n')
  writeFileSync(join(dir, '.env'), 'SECRET=123\n')
  writeFileSync(join(dir, 'cert.pem'), 'PRIVATE KEY\n')
  writeFileSync(join(dir, 'id_rsa'), 'SSH KEY\n')
  writeFileSync(join(dir, 'client_secret_1.json'), '{"secret":"x"}\n')
  mkdirSync(join(dir, '.scv-codegraph'))
  writeFileSync(join(dir, '.scv-codegraph/index.db'), 'hello\n')
  writeFileSync(join(dir, 'node_modules/pkg/index.js'), 'hello\n')
  symlinkSync('/tmp', join(dir, 'link'))
  git('add', 'src/app.ts', 'README.md')
  git(
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-m',
    'init',
  )
  writeFileSync(join(dir, 'src/app.ts'), 'export const hello = "updated"\n')

  const db = join(dir, 'tasks.sqlite')
  const tasks = new Tasks(db)
  tasks.setRules({ text: 'Always summarize in Korean.', branch: 'main' })
  tasks.setCheck(dir, 'ok', [process.execPath, '-e', 'console.log("check-ok")'])

  const dev = await connect(t, developer(tasks))
  const agentDefault = await connect(t, remote(tasks))
  const agentChecks = await connect(t, remote(tasks, { allowChecks: true }))
  const agentShell = await connect(
    t,
    remote(tasks, { allowShell: true, allowChecks: true }),
  )

  const defaultTools = (await agentDefault.client.listTools()).tools.map(
    (x) => x.name,
  )
  assert.ok(defaultTools.includes('glob_files'))
  assert.ok(defaultTools.includes('search_files'))
  assert.ok(defaultTools.includes('git'))
  assert.ok(!defaultTools.includes('run_check'))
  assert.ok(!defaultTools.includes('run_command'))

  const checkTools = (await agentChecks.client.listTools()).tools.map(
    (x) => x.name,
  )
  assert.ok(checkTools.includes('run_check'))
  assert.ok(!checkTools.includes('run_command'))

  const shellTools = (await agentShell.client.listTools()).tools.map(
    (x) => x.name,
  )
  assert.ok(shellTools.includes('run_command'))
  assert.ok(shellTools.includes('run_check'))

  // Review task: read-only tools work, run_check rejected
  const rev = await dev.call('task_create', {
    assistant: 'duet',
    kind: 'review',
    workspace: dir,
    workspace_exact: true,
    instructions: 'inspect repo',
  })
  const claimed = await agentDefault.call('get_assignment')
  assert.equal(claimed.task.id, rev.task_id)
  assert.equal(claimed.rules.text, 'Always summarize in Korean.')
  assert.equal(claimed.rules.branch, 'main')
  assert.deepEqual(claimed.checks, ['ok'])

  const globbed = await agentDefault.call('glob_files', {
    task_id: rev.task_id,
    pattern: '**/*.ts',
  })
  assert.deepEqual(globbed.files, ['src/app.ts'])

  const searched = await agentDefault.call('search_files', {
    task_id: rev.task_id,
    query: 'hello',
  })
  assert.ok(searched.matches.some((m) => m.path === 'src/app.ts'))
  assert.ok(!searched.matches.some((m) => m.path.includes('node_modules')))
  assert.ok(!searched.matches.some((m) => m.path === '.env'))
  assert.ok(!searched.matches.some((m) => m.path.includes('.scv-codegraph')))
  for (const sensitive of ['cert.pem', 'id_rsa', 'client_secret_1.json']) {
    await assert.rejects(
      agentDefault.call('read_files', {
        task_id: rev.task_id,
        paths: [sensitive],
      }),
      /Restricted/,
    )
  }

  const status = await agentDefault.call('git', {
    task_id: rev.task_id,
    action: 'status',
  })
  assert.match(status.output, /src\/app\.ts/)

  const diff = await agentDefault.call('git', {
    task_id: rev.task_id,
    action: 'diff',
  })
  assert.match(diff.output, /updated/)

  const log = await agentDefault.call('git', {
    task_id: rev.task_id,
    action: 'log',
    limit: 5,
  })
  assert.match(log.output, /init/)

  await assert.rejects(
    agentChecks.call('run_check', { task_id: rev.task_id, name: 'ok' }),
    /Read only/,
  )

  const submitted = await agentDefault.call('submit_result', {
    task_id: rev.task_id,
    summary: 'reviewed',
  })
  assert.match(submitted.branch_warning, /expected main, got feature/)

  // Edit task: run_check and opt-in run_command work
  const ed = await dev.call('task_create', {
    assistant: 'duet',
    kind: 'edit',
    workspace: dir,
    workspace_exact: true,
    instructions: 'run checks',
  })
  await agentShell.call('get_assignment')

  const checkOut = await agentShell.call('run_check', {
    task_id: ed.task_id,
    name: 'ok',
  })
  assert.equal(checkOut.exit_code, 0)
  assert.match(checkOut.stdout, /check-ok/)

  const cmdOut = await agentShell.call('run_command', {
    task_id: ed.task_id,
    command: 'echo shell-ok',
  })
  assert.equal(cmdOut.exit_code, 0)
  assert.match(cmdOut.stdout, /shell-ok/)
})

test('CLI subcommands for rules, check, and task', async (t) => {
  const home = scratch(t)
  const ws = join(home, 'repo')
  mkdirSync(ws)
  const run = (...args) =>
    execFileSync(process.execPath, ['dist/index.js', ...args], {
      env: { ...process.env, HOME: home },
      encoding: 'utf8',
    })

  const setRules = JSON.parse(
    run('rules', 'set', '--text', 'be concise', '--branch', 'main'),
  )
  assert.equal(setRules.text, 'be concise')
  assert.equal(setRules.branch, 'main')

  const showRules = JSON.parse(run('rules', 'show'))
  assert.equal(showRules.text, 'be concise')

  const setCheck = JSON.parse(
    run('check', 'set', '--workspace', ws, '--name', 'unit', '--', 'echo', 'hi'),
  )
  assert.equal(setCheck.name, 'unit')
  assert.deepEqual(setCheck.argv, ['echo', 'hi'])

  const listChecks = JSON.parse(run('check', 'list', '--workspace', ws))
  assert.equal(listChecks.length, 1)

  const removed = JSON.parse(
    run('check', 'remove', '--workspace', ws, '--name', 'unit'),
  )
  assert.equal(removed.removed, true)

  assert.match(run('task', 'list'), /No tasks/)
})

test('offline help and setup work before configuration without creating state', t => {
  const dir = scratch(t)
  const read = command => execFileSync(process.execPath, ['dist/index.js', command], {
    encoding: 'utf8',
    env: { HOME: dir, PATH: dir, DUET_WAKE_PR: 'invalid-target' },
  })
  const help = read('--help')
  assert.match(help, /scv-withduet setup/)
  assert.equal(read('-h'), help)
  assert.ok(help.includes('github:scv-kr/scv-withduet setup'))
  assert.equal(read('help'), help)
  const guide = read('setup')
  for (const term of ['DUET_WAKE_PR', 'DUET_PUBLIC_ORIGIN', 'connection.json',
    'approvalKey', 'get_assignment', 'task_create', 'wake_failed', 'DUET_ALLOW_CHECKS', 'DUET_LOCK_REGISTRATION', 'command = npx']) {
    assert.ok(guide.includes(term), term)
  }
  assert.equal(existsSync(join(dir, '.scv-withduet')), false)
})

test('HTTP security: lockRegistration, approve rate limit, and audit logs', async (t) => {
  const logs = []
  const app = application(
    'https://demo.trycloudflare.com',
    'secret-key',
    new Tasks(':memory:'),
    undefined,
    { lockRegistration: true, onAudit: (line) => logs.push(line) },
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port

  const reg = await fetch(base + '/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: ['https://example.invalid/cb'],
      token_endpoint_auth_method: 'none',
    }),
  })
  assert.equal(reg.status, 400)
  assert.ok(logs.some((l) => l.includes('register.blocked locked')))

  for (let i = 0; i < 10; i++) {
    const res = await fetch(base + '/approve', {
      method: 'POST',
      body: new URLSearchParams({ id: 'missing', key: 'wrong' }),
    })
    assert.equal(res.status, 403)
  }
  const limited = await fetch(base + '/approve', {
    method: 'POST',
    body: new URLSearchParams({ id: 'missing', key: 'wrong' }),
  })
  assert.equal(limited.status, 429)
  assert.ok(logs.some((l) => l.includes('approve.rate_limited')))

  const unauth = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(unauth.status, 401)
  assert.ok(logs.some((l) => l.includes('mcp.auth_failed status=401')))
  assert.ok(!logs.some((l) => l.includes('secret-key')))
})

test('git fetch refreshes origin refs in the managed project clone', async (t) => {
  const root = scratch(t)
  const run = (cwd, ...args) =>
    execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' }).trim()
  const id = ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid']
  const origin = join(root, 'origin.git')
  const project = join(root, 'project')
  run(root, 'init', '-q', '--bare', '-b', 'main', origin)
  run(root, 'clone', '-q', origin, project)
  writeFileSync(join(project, 'README.md'), 'v1\n')
  run(project, 'add', 'README.md')
  run(project, ...id, 'commit', '-qm', 'v1')
  run(project, 'push', '-q', 'origin', 'main')

  const tasks = new Tasks(join(root, 'tasks.sqlite'))
  const dev = await connect(t, developer(tasks))
  const agent = await connect(t, remote(tasks))
  const created = await dev.call('task_create', {
    assistant: 'duet',
    kind: 'review',
    workspace: project,
    instructions: 'review latest',
  })
  const clone = join(project, '.scv-withduet', 'duet')
  assert.equal(created.task.workspace, clone)
  assert.equal((await agent.call('get_assignment')).task.id, created.task_id)

  writeFileSync(join(project, 'README.md'), 'v2\n')
  run(project, ...id, 'commit', '-qam', 'v2')
  run(project, 'push', '-q', 'origin', 'main')
  const v2 = run(project, 'rev-parse', 'HEAD')

  await agent.call('git', { task_id: created.task_id, action: 'fetch' })
  assert.equal(run(clone, 'rev-parse', 'refs/remotes/origin/main'), v2)
  assert.notEqual(run(clone, 'rev-parse', 'HEAD'), v2)
  const status = await agent.call('git', {
    task_id: created.task_id,
    action: 'status',
  })
  assert.match(status.output, /behind 1/)

  const elsewhere = join(root, 'elsewhere.git')
  run(root, 'init', '-q', '--bare', '-b', 'main', elsewhere)
  run(clone, 'config', '--local', `url.${elsewhere}.insteadOf`, origin)
  await assert.rejects(
    agent.call('git', { task_id: created.task_id, action: 'fetch' }),
    /Untrusted clone config: url\./,
  )
  run(clone, 'config', '--local', '--unset', `url.${elsewhere}.insteadOf`)
  run(clone, 'config', '--local', 'core.sshCommand', 'touch pwned')
  await assert.rejects(
    agent.call('git', { task_id: created.task_id, action: 'fetch' }),
    /Untrusted clone config: core\.sshcommand/,
  )
  await assert.rejects(
    agent.call('git', { task_id: created.task_id, action: 'status' }),
    /Untrusted clone config: core\.sshcommand/,
  )
  run(clone, 'config', '--local', '--unset', 'core.sshCommand')
  // The persistent mirror already holds main, so a repeat fetch is incremental.
  const again = await agent.call('git', {
    task_id: created.task_id,
    action: 'fetch',
  })
  assert.doesNotMatch(again.output, /new branch/)
  assert.deepEqual(
    readdirSync(join(project, '.scv-withduet')).sort(),
    ['.gitignore', 'duet', 'mirror.git'],
  )
  run(join(project, '.scv-withduet', 'mirror.git'), 'config', 'core.sshCommand', 'touch pwned')
  await assert.rejects(
    agent.call('git', { task_id: created.task_id, action: 'fetch' }),
    /Untrusted mirror config: core\.sshcommand/,
  )
  run(join(project, '.scv-withduet', 'mirror.git'), 'config', '--unset', 'core.sshCommand')

  run(clone, 'remote', 'set-url', 'origin', elsewhere)
  await assert.rejects(
    agent.call('git', { task_id: created.task_id, action: 'fetch' }),
    /origin mismatch/,
  )
  run(clone, 'remote', 'set-url', 'origin', origin)
  await agent.call('submit_result', { task_id: created.task_id, summary: 'ok' })

  // A new task fast-forwards a clean clone to its upstream.
  writeFileSync(join(project, 'README.md'), 'v3\n')
  run(project, ...id, 'commit', '-qam', 'v3')
  run(project, 'push', '-q', 'origin', 'main')
  const v3 = run(project, 'rev-parse', 'HEAD')
  const next = await dev.call('task_create', {
    assistant: 'duet',
    kind: 'edit',
    workspace: project,
    instructions: 'next',
  })
  assert.equal(run(clone, 'rev-parse', 'HEAD'), v3)
  assert.ok(next.task.activity.some((l) => l.includes('clone updated')))
  await agent.call('get_assignment')
  await agent.call('write_file', {
    task_id: next.task_id,
    path: 'README.md',
    content: 'local edit\n',
  })
  await agent.call('submit_result', { task_id: next.task_id, summary: 'ok' })

  // Local changes keep the clone where it is.
  writeFileSync(join(project, 'README.md'), 'v4\n')
  run(project, ...id, 'commit', '-qam', 'v4')
  run(project, 'push', '-q', 'origin', 'main')
  const kept = await dev.call('task_create', {
    assistant: 'duet',
    kind: 'review',
    workspace: project,
    instructions: 'kept',
  })
  assert.equal(run(clone, 'rev-parse', 'HEAD'), v3)
  assert.ok(kept.task.activity.some((l) => l.includes('local changes')))
  await agent.call('get_assignment')
  await agent.call('submit_result', { task_id: kept.task_id, summary: 'ok' })

  const exact = await dev.call('task_create', {
    assistant: 'duet',
    kind: 'review',
    workspace: project,
    workspace_exact: true,
    instructions: 'exact',
  })
  await agent.call('get_assignment')
  await assert.rejects(
    agent.call('git', { task_id: exact.task_id, action: 'fetch' }),
    /managed clone/,
  )
  await agent.call('submit_result', { task_id: exact.task_id, summary: 'ok' })
  const direct = await dev.call('task_create', {
    assistant: 'duet', kind: 'review', workspace: clone,
    workspace_exact: true, instructions: 'exact clone',
  })
  await agent.call('get_assignment')
  await assert.rejects(
    agent.call('git', { task_id: direct.task_id, action: 'fetch' }),
    /managed clone/,
  )
})
