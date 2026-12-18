import { DatabaseSync } from 'node:sqlite'
import { InMemoryTaskStore } from '@modelcontextprotocol/sdk/experimental/tasks/stores/in-memory.js'
import { CreateTaskResultSchema, GetTaskResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { createServer as createTcpServer, connect as dial } from 'node:net'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Tasks } from '../dist/tasks.js'
import { application } from '../dist/http.js'
import { developer, remote } from '../dist/mcp.js'
import { checkContract } from './contract.mjs'

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'duet-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function connect(t, server) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  await server.connect(b)
  await client.connect(a)
  t.after(() => client.close())
  return async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args })
    if (r.isError) throw Error(r.content[0].text)
    return r.structuredContent
  }
}
test(
  'stdio contract with fake tunnel and isolated home',
  { timeout: 8000 },
  async (t) => {
    const dir = scratch(t)
    writeFileSync(
      join(dir, 'cloudflared'),
      '#!/bin/sh\necho https://demo.trycloudflare.com >&2\nexec /bin/sleep 10\n',
      { mode: 0o700 },
    )
    const workspace = join(dir, 'project')
    mkdirSync(workspace)
    const child = spawn(process.execPath, [join(process.cwd(), 'dist/index.js')], {
      cwd: workspace,
      env: { SCV_AUTO_UPDATE: '0', HOME: dir, PATH: dir, DUET_LOCAL_PORT: '0' },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    t.after(() => child.kill())
    await checkContract(child, workspace)
    const connection = JSON.parse(
      readFileSync(join(dir, '.scv-withduet/connection.json')),
    )
    assert.equal(connection.url, 'https://demo.trycloudflare.com/mcp')
    const exit = once(child, 'exit')
    child.stdin.end()
    assert.equal((await exit)[0], 0)
  },
)
test('claim, review restrictions, updates, completion, session and cancellation', async (t) => {
  const dir = scratch(t)
  const db = join(dir, 'work.sqlite')
  const tasks = new Tasks(db)
  const dev = await connect(t, developer(tasks))
  const agent = await connect(t, remote(tasks))
  const base = { assistant: 'duet', workspace: dir }
  const { task_id } = await dev('task_create', {
    ...base,
    kind: 'review',
    workspace_exact: true,
    instructions: 'review',
  })
  assert.equal((await agent('get_assignment')).task.id, task_id)
  await assert.rejects(
    agent('write_file', { task_id, path: 'file', content: 'x' }),
    /Read only/,
  )
  await assert.rejects(dev('session', { action: 'close', id: task_id }))
  await dev('task_send', { id: task_id, text: 'note' })
  const reply = await agent('post_message', { task_id, text: 'working' })
  assert.equal(reply.owner_updates[0].text, 'note')
  const { next_cursor } = await dev('task_get', { id: task_id })
  await agent('submit_result', { task_id, summary: 'done' })
  const done = await dev('task_get', { id: task_id, after: next_cursor })
  assert.equal(done.result.summary, 'done')
  assert.equal(done.messages.length, 0)
  assert.equal(new Tasks(db).get(task_id).state, 'completed')
  const session = await dev('session', { ...base, action: 'open' })
  const id = session.task_id
  await agent('get_assignment')
  symlinkSync('/tmp', join(dir, 'outside'))
  for (const path of ['../x', 'outside/x', '.git/config', '.env']) {
    await assert.rejects(
      agent('write_file', { task_id: id, path, content: 'bad' }),
      /Restricted/,
    )
  }
  await agent('write_file', {
    task_id: id,
    path: 'src/example',
    content: 'abc',
  })
  await agent('edit_file', {
    task_id: id,
    path: 'src/example',
    old: 'b',
    new: 'd',
  })
  assert.equal(readFileSync(join(dir, 'src/example'), 'utf8'), 'adc')
  await dev('session', { action: 'close', id })
  await assert.rejects(agent('list_dir', { task_id: id }), /not claimed/)
})
test('clone from local origin, wake race never reopens cancellation', async (t) => {
  const dir = scratch(t)
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
  git('init')
  git(
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'test',
  )
  git('remote', 'add', 'origin', dir)
  let deliver
  const tasks = new Tasks(
    ':memory:',
    () =>
      new Promise((r) => {
        deliver = r
      }),
  )
  const { task } = await tasks.create(dir, false, 'edit', 'test')
  assert.notEqual(task.workspace, dir)
  tasks.cancel(task.id)
  deliver()
  await new Promise(setImmediate)
  assert.equal(tasks.get(task.id).state, 'cancelled')
})
test('task_create explains bad workspaces and leaves no partial checkout', async (t) => {
  const dir = scratch(t)
  const tasks = new Tasks(':memory:')
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  const missing = join(dir, 'missing')
  await assert.rejects(
    () => tasks.create(missing, false, 'review', 'x'),
    { message: 'Workspace does not exist: ' + missing },
  )
  const file = join(dir, 'file.txt')
  writeFileSync(file, 'x')
  await assert.rejects(
    () => tasks.create(file, false, 'review', 'x'),
    { message: 'Workspace is not a directory: ' + file },
  )
  const plain = join(dir, 'plain')
  mkdirSync(plain)
  await assert.rejects(
    () => tasks.create(plain, false, 'review', 'x'),
    { message: 'Not a Git working tree: ' + plain },
  )
  const noOrigin = join(dir, 'no-origin')
  mkdirSync(noOrigin)
  git(noOrigin, 'init', '-q')
  await assert.rejects(
    () => tasks.create(noOrigin, false, 'review', 'x'),
    {
      message:
        'No origin remote for project ' +
        noOrigin +
        '; set workspace_exact to use the directory as is',
    },
  )
  const broken = join(dir, 'broken')
  mkdirSync(broken)
  git(broken, 'init', '-q')
  git(broken, 'remote', 'add', 'origin', join(dir, 'gone.git'))
  await assert.rejects(
    () => tasks.create(broken, false, 'review', 'x'),
    /^Error: git clone failed for .*gone\.git: fatal: /,
  )
  assert.deepEqual(readdirSync(join(broken, '.scv-withduet')), ['.gitignore'])
  assert.deepEqual(tasks.all(), [])
})
test('HTTP OAuth PKCE and authenticated JSON MCP', async (t) => {
  const app = application(
    'https://demo.trycloudflare.com',
    'test-only',
    new Tasks(':memory:'),
  )
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const send = (path, options) =>
    fetch('http://127.0.0.1:' + server.address().port + path, {
      redirect: 'manual',
      ...options,
    })
  const post = (path, data, headers = {}) =>
    send(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    })
  assert.equal((await post('/mcp', {})).status, 401)
  assert.equal(
    (await send('/.well-known/oauth-protected-resource/mcp')).status,
    200,
  )
  const redirect_uri = 'https://example.invalid/callback'
  const { client_id } = await (
    await post('/register', {
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: 'none',
    })
  ).json()
  assert.ok(client_id)
  const code_verifier = 'a'.repeat(64)
  const code_challenge = createHash('sha256')
    .update(code_verifier)
    .digest('base64url')
  const auth = await send(
    '/authorize?' +
      new URLSearchParams({
        client_id,
        redirect_uri,
        response_type: 'code',
        code_challenge,
        code_challenge_method: 'S256',
      }),
  )
  const id = (await auth.text()).match(/name="id" value="([^"]+)"/)?.[1]
  assert.ok(id)
  const form = (path, data) =>
    send(path, { method: 'POST', body: new URLSearchParams(data) })
  assert.equal((await form('/approve', { id, key: 'wrong' })).status, 403)
  const approval = await form('/approve', { id, key: 'test-only' })
  const code = new URL(approval.headers.get('location')).searchParams.get(
    'code',
  )
  const data = {
    client_id,
    redirect_uri,
    code,
    code_verifier,
    grant_type: 'authorization_code',
  }
  const token = await (await form('/token', data)).json()
  assert.ok(token.access_token, JSON.stringify(token))
  assert.equal((await form('/token', data)).status, 400)
  const refresh = {
    client_id,
    refresh_token: token.refresh_token,
    grant_type: 'refresh_token',
  }
  const rotated = await (await form('/token', refresh)).json()
  assert.ok(
    rotated.refresh_token && rotated.refresh_token !== token.refresh_token,
  )
  assert.equal((await form('/token', refresh)).status, 400)
  const call = await post(
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    {
      Authorization: 'Bearer ' + token.access_token,
      Accept: 'application/json, text/event-stream',
    },
  )
  const names = (await call.json()).result.tools.map((t) => t.name)
  assert.ok(names.includes('get_assignment') && !names.includes('task_create'))
})
test(
  'fixed public origin skips cloudflared and persists OAuth state across restarts',
  { timeout: 8000 },
  async (t) => {
    const dir = scratch(t)
    const emptyBin = join(dir, 'empty-bin')
    mkdirSync(emptyBin)
    const workspace = join(dir, 'project')
    mkdirSync(workspace)
    const child = spawn(process.execPath, [join(process.cwd(), 'dist/index.js')], {
      cwd: workspace,
      env: {
        SCV_AUTO_UPDATE: '0', HOME: dir,
        PATH: emptyBin,
        DUET_LOCAL_PORT: '0',
        DUET_PUBLIC_ORIGIN: 'https://fixed.example.com/',
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    t.after(() => child.kill())
    await checkContract(child, workspace)
    const connection = JSON.parse(
      readFileSync(join(dir, '.scv-withduet/connection.json')),
    )
    assert.equal(connection.url, 'https://fixed.example.com/mcp')
    const exit = once(child, 'exit')
    child.stdin.end()
    assert.equal((await exit)[0], 0)

    const bad = spawn(process.execPath, ['dist/index.js'], {
      env: {
        SCV_AUTO_UPDATE: '0', HOME: dir,
        PATH: emptyBin,
        DUET_LOCAL_PORT: '0',
        DUET_PUBLIC_ORIGIN: 'http://insecure.example.com',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    t.after(() => bad.kill())
    const [badCode] = await once(bad, 'exit')
    assert.notEqual(badCode, 0)

    const oauthFile = join(dir, 'oauth.json')
    const origin = 'https://fixed.example.com'
    const startApp = async (originUrl, key) => {
      const app = application(originUrl, key, new Tasks(':memory:'), oauthFile)
      const server = app.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const base = 'http://127.0.0.1:' + server.address().port
      return {
        close: () => new Promise((r) => server.close(r)),
        send: (path, options) =>
          fetch(base + path, { redirect: 'manual', ...options }),
        post: (path, data, headers = {}) =>
          fetch(base + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify(data),
          }),
        form: (path, data) =>
          fetch(base + path, {
            method: 'POST',
            redirect: 'manual',
            body: new URLSearchParams(data),
          }),
      }
    }

    const first = await startApp(origin, 'key-1')
    t.after(() => first.close())
    const redirect_uri = 'https://example.invalid/callback'
    const { client_id } = await (
      await first.post('/register', {
        redirect_uris: [redirect_uri],
        token_endpoint_auth_method: 'none',
      })
    ).json()
    const code_verifier = 'b'.repeat(64)
    const code_challenge = createHash('sha256')
      .update(code_verifier)
      .digest('base64url')
    const auth = await first.send(
      '/authorize?' +
        new URLSearchParams({
          client_id,
          redirect_uri,
          response_type: 'code',
          code_challenge,
          code_challenge_method: 'S256',
          resource: origin + '/mcp',
        }),
    )
    const id = (await auth.text()).match(/name="id" value="([^"]+)"/)?.[1]
    const approval = await first.form('/approve', { id, key: 'key-1' })
    const code = new URL(approval.headers.get('location')).searchParams.get(
      'code',
    )
    const token = await (
      await first.form('/token', {
        client_id,
        redirect_uri,
        code,
        code_verifier,
        grant_type: 'authorization_code',
      })
    ).json()
    await first.close()
    assert.equal(statSync(oauthFile).mode & 0o777, 0o600)

    const second = await startApp(origin, 'key-2')
    t.after(() => second.close())
    const call = await second.post(
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      {
        Authorization: 'Bearer ' + token.access_token,
        Accept: 'application/json, text/event-stream',
      },
    )
    assert.equal(call.status, 200)
    const rotated = await (
      await second.form('/token', {
        client_id,
        refresh_token: token.refresh_token,
        grant_type: 'refresh_token',
      })
    ).json()
    assert.ok(rotated.access_token && rotated.refresh_token)
    const call2 = await second.post(
      '/mcp',
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      {
        Authorization: 'Bearer ' + rotated.access_token,
        Accept: 'application/json, text/event-stream',
      },
    )
    assert.equal(call2.status, 200)
    await second.close()

    const other = await startApp('https://other.example.com', 'key-3')
    t.after(() => other.close())
    const rejected = await other.post(
      '/mcp',
      { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      {
        Authorization: 'Bearer ' + rotated.access_token,
        Accept: 'application/json, text/event-stream',
      },
    )
    assert.equal(rejected.status, 401)
  },
)

test(
  'server exits when stdin resets without EOF',
  { timeout: 5000 },
  async (t) => {
    const dir = scratch(t)
    const server = createTcpServer()
    t.after(() => server.close())
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const client = dial(server.address().port, '127.0.0.1')
    t.after(() => client.destroy())
    const [stdin] = await once(server, 'connection')
    const child = spawn(process.execPath, ['dist/index.js'], {
      env: {
        SCV_AUTO_UPDATE: '0', HOME: dir,
        DUET_LOCAL_PORT: '0',
        DUET_PUBLIC_ORIGIN: 'https://duet.example.com',
      },
      stdio: [stdin, 'ignore', 'pipe'],
    })
    stdin.destroy()
    t.after(() => child.kill())
    const exit = once(child, 'exit')
    let log = ''
    for await (const chunk of child.stderr) {
      log += chunk
      if (log.includes('Duet MCP connection details')) {
        client.resetAndDestroy()
        break
      }
    }
    assert.equal((await exit)[0], 0)
    assert.ok(
      !readdirSync(join(dir, '.scv-withduet')).includes('connection.json'),
    )
  },
)

test(
  'concurrent clients share one tunnel until the last disconnect',
  { timeout: 12000 },
  async (t) => {
    const dir = scratch(t)
    const state = join(dir, '.scv-withduet')
    writeFileSync(
      join(dir, 'cloudflared'),
      `#!/bin/sh
echo $$ >> "$HOME/starts"
echo https://shared.trycloudflare.com >&2
exec /bin/sleep 30
`,
      { mode: 0o700 },
    )
    const counter = join(dir, 'count.cjs')
    writeFileSync(
      counter,
      `if (process.argv[2] === '--http-service')
      require('node:fs').appendFileSync(process.env.HOME + '/launches', '1')`,
    )
    function launch(options = {}) {
      const child = spawn(process.execPath, ['dist/index.js'], {
        env: {
          SCV_AUTO_UPDATE: '0', HOME: dir,
          PATH: dir,
          DUET_LOCAL_PORT: '0',
          NODE_OPTIONS: '--require=' + counter,
          ...options,
        },
      })
      t.after(() => child.kill())
      return child
    }
    const a = launch(),
      b = launch()
    await Promise.all([checkContract(a), checkContract(b)])
    const config = join(state, 'connection.json')
    const first = readFileSync(config, 'utf8')
    assert.equal(
      readFileSync(join(dir, 'starts'), 'utf8').trim().split('\n').length,
      1,
    )
    assert.equal(readFileSync(join(dir, 'launches'), 'utf8'), '1')
    const other = launch({ DUET_ALLOW_SHELL: '1' })
    assert.equal((await once(other, 'exit'))[0], 1)
    a.kill('SIGKILL')
    await once(a, 'exit')
    const c = launch()
    await checkContract(c)
    assert.ok(first === readFileSync(config, 'utf8'))
    b.stdin.end()
    assert.equal((await once(b, 'exit'))[0], 0)
    assert.ok(first === readFileSync(config, 'utf8'))
    c.stdin.end()
    assert.equal((await once(c, 'exit'))[0], 0)
    assert.ok(!readdirSync(state).includes('connection.json'))
  },
)

test(
  'last client releases the fixed port for immediate restart',
  { timeout: 12000 },
  async (t) => {
    const dir = scratch(t)
    const listener = createTcpServer()
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const port = String(listener.address().port)
    listener.close()
    await once(listener, 'close')
    for (const signal of ['SIGTERM', null]) {
      const child = spawn(process.execPath, ['dist/index.js'], {
        env: {
          SCV_AUTO_UPDATE: '0', HOME: dir,
          DUET_PUBLIC_ORIGIN: 'https://duet.example.com',
          DUET_LOCAL_PORT: port,
        },
      })
      t.after(() => child.kill())
      await checkContract(child)
      const exit = once(child, 'exit')
      if (signal) child.kill(signal)
      else child.stdin.end()
      assert.equal((await exit)[0], 0)
      const files = readdirSync(join(dir, '.scv-withduet'))
      assert.ok(!files.includes('connection.json'))
      assert.ok(!files.includes('service.sock'))
    }
  },
)

test(
  'shutdown reaps a tunnel that ignores SIGTERM',
  { timeout: 8000 },
  async (t) => {
    const dir = scratch(t)
    writeFileSync(
      join(dir, 'cloudflared'),
      `#!/bin/sh
trap '' TERM
echo $$ > "$HOME/tunnel"
echo https://slow.trycloudflare.com >&2
exec /bin/sleep 15
`,
      { mode: 0o700 },
    )
    const child = spawn(process.execPath, ['dist/index.js'], {
      env: { SCV_AUTO_UPDATE: '0', HOME: dir, PATH: dir, DUET_LOCAL_PORT: '0' },
    })
    t.after(() => child.kill())
    await checkContract(child)
    const pid = Number(readFileSync(join(dir, 'tunnel'), 'utf8'))
    child.stdin.end()
    await once(child, 'exit')
    await new Promise((resolve) => setTimeout(resolve, 1300))
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  },
)

test(
  'broken stdout releases the client while stdin stays open',
  { timeout: 6000 },
  async (t) => {
    const dir = scratch(t)
    const child = spawn(process.execPath, ['dist/index.js'], {
      env: {
        SCV_AUTO_UPDATE: '0', HOME: dir,
        DUET_PUBLIC_ORIGIN: 'https://duet.example.com',
        DUET_LOCAL_PORT: '0',
      },
    })
    t.after(() => child.kill())
    await checkContract(child)
    const exit = once(child, 'exit')
    child.stdout.destroy()
    child.stdin.write(
      '{"jsonrpc":"2.0","method":"tools/list","params":{},"id":99}\n',
    )
    assert.equal((await exit)[0], 1)
    assert.ok(
      !readdirSync(join(dir, '.scv-withduet')).includes('connection.json'),
    )
  },
)

test('a stale writer cannot reopen a cancelled task', async (t) => {
  const dir = scratch(t)
  const file = join(dir, 'tasks.sqlite')
  const tasks = new Tasks(file)
  const other = new Tasks(file)
  const id = (await tasks.create(dir, true, 'review', 'test')).task_id
  const stale = (await tasks.claim()).task
  other.cancel(id)
  assert.throws(() => tasks.message(stale, 'owner', 'late'), /Task changed/)
  assert.equal(tasks.get(id).state, 'cancelled')
})

test('task_wait skips unchanged jobs and notices another writer', async (t) => {
  const dir = scratch(t)
  const file = join(dir, 'tasks.sqlite')
  const tasks = new Tasks(file)
  const other = new Tasks(file)
  const id = (await tasks.create(dir, true, 'review', 'wait')).task_id
  const reads = t.mock.method(tasks, 'status' in tasks ? 'status' : 'get')
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  const store = new InMemoryTaskStore()
  t.after(() => store.cleanup())
  const server = developer(tasks, store)
  await server.connect(b)
  await client.connect(a)
  t.after(() => client.close())
  const wait = () => client.request({
    method: 'tools/call',
    params: { name: 'task_wait', arguments: { task_id: id, timeout_secs: 5 }, task: {} },
  }, CreateTaskResultSchema)
  const requests = await Promise.all([wait(), wait(), wait()])
  const count = reads.mock.callCount()
  await new Promise((resolve) => setTimeout(resolve, 650))
  other.cancel(id)
  await new Promise((resolve) => setTimeout(resolve, 600))
  for (const { task } of requests) {
    const result = await client.request({
      method: 'tasks/get', params: { taskId: task.taskId },
    }, GetTaskResultSchema)
    assert.equal(result.status, 'completed')
  }
  assert.equal(reads.mock.callCount(), count + 1)
})

test('last client killed abruptly releases the tunnel and socket', { timeout: 8000 }, async (t) => {
  const dir = scratch(t)
  writeFileSync(join(dir, 'cloudflared'), `#!/bin/sh
echo $$ > "$HOME/tunnel"
echo https://exit.trycloudflare.com >&2
exec /bin/sleep 10
`, { mode: 0o700 })
  const child = spawn(process.execPath, ['dist/index.js'], {
    env: { SCV_AUTO_UPDATE: '0', HOME: dir, PATH: dir, DUET_LOCAL_PORT: '0' },
  })
  t.after(() => child.kill())
  await checkContract(child)
  const pid = Number(readFileSync(join(dir, 'tunnel'), 'utf8'))
  const exit = once(child, 'exit')
  child.kill('SIGKILL')
  await exit
  await new Promise((resolve) => setTimeout(resolve, 1200))
  const files = readdirSync(join(dir, '.scv-withduet'))
  assert.ok(!files.includes('connection.json'))
  assert.ok(!files.includes('service.sock'))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('compact task_get avoids duplicate fields and pages updates without gaps', async (t) => {
  const dir = scratch(t)
  const tasks = new Tasks(':memory:')
  const call = await connect(t, developer(tasks))
  const first = await tasks.create(dir, true, 'review', 'old')
  tasks.cancel(first.task_id)
  const id = (await tasks.create(dir, true, 'review', '작업'.repeat(2000))).task_id
  const job = (await tasks.claim()).task
  for (let i = 1; i <= 33; i++) tasks.message(job, 'owner', '한글 ' + i)
  const full = await call('task_get', { id })
  const page = await call('task_get', { id, compact: true })
  assert.deepEqual(page.task, full.task)
  assert.equal(page.instructions, undefined)
  assert.equal(page.messages.length, 32)
  assert.equal(page.more, true)
  const next = await call('task_get', { id, compact: true, after: page.next_cursor })
  assert.deepEqual(next.activity.lines, [])
  assert.equal(next.messages[0].text, '한글 33')
  assert.equal(next.more, false)
  const list = await call('task_list', { state: 'active', summary: true, limit: 1 })
  assert.deepEqual(list.tasks.map(t => t.id), [id])
  assert.equal(list.tasks[0].instructions, undefined)
  const closed = await call('task_list', { state: 'terminal', limit: 1 })
  assert.equal(closed.tasks[0].instructions, 'old')
  t.diagnostic('task_get JSON bytes (full, compact): ' +
    [full, page].map(x => Buffer.byteLength(JSON.stringify(x))).join(', '))
})

test('wake metrics distinguish delivery, five minutes unclaimed and acceptance', async (t) => {
  const dir = scratch(t)
  const tasks = new Tasks(':memory:', async () => {})
  const call = await connect(t, developer(tasks))
  const { task_id: id } = await tasks.create(dir, true, 'review', 'work')
  await tasks.drain()
  const delivered = tasks.get(id)
  assert.ok(delivered.wake_requested_at)
  assert.ok(delivered.wake_delivered_at)
  const start = Date.parse(delivered.wake_delivered_at)
  const clock = t.mock.method(Date, 'now', () => start + 299999)
  assert.equal((await call('task_get', { id })).stale_wake, false)
  clock.mock.mockImplementation(() => start + 300000)
  const list = await call('task_list', { summary: true })
  assert.equal(list.tasks[0].stale_wake, true)
  assert.equal(list.tasks[0].unclaimed_secs, 300)
  clock.mock.restore()
  await tasks.claim()
  const accepted = await call('task_get', { id, compact: true })
  assert.ok(accepted.task.accepted_at)
  assert.ok(accepted.task.delivery_to_claim_ms >= 0)
  assert.equal(accepted.task.stale_wake, undefined)
})
test('legacy history survives migration, paging, append and reopen', async (t) => {
  const workspace = scratch(t)
  const file = join(workspace, 'tasks.sqlite')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  const legacy = {
    id: 'old',
    assistant: 'duet',
    workspace,
    kind: 'review',
    state: 'accepted',
    instructions: 'x'.repeat(4096),
    seen: 0,
    epoch: 1,
    result: null,
    activity: ['한글', 'next'],
    messages: Array.from({ length: 33 }, (_, i) => ({
      seq: i + 1,
      actor: 'owner',
      text: String(i),
      at: 'now',
    })),
  }
  db.prepare('INSERT INTO tasks VALUES (?,?)').run(
    legacy.id,
    JSON.stringify(legacy),
  )
  db.close()
  const tasks = new Tasks(file)
  assert.deepEqual(tasks.get('old'), legacy)
  const dev = await connect(t, developer(tasks))
  const first = await dev('task_get', { id: 'old' })
  assert.equal(first.messages.length, 32)
  assert.equal(first.more, true)
  assert.equal(first.task.instructions, first.instructions)
  assert.equal(first.next_cursor.activity, Buffer.byteLength('한글\nnext\n'))
  await dev('task_send', { id: 'old', text: 'new' })
  const page = await dev('task_get', {
    id: 'old',
    after: first.next_cursor,
    compact: true,
  })
  assert.deepEqual(
    page.messages.map((m) => m.seq),
    [33, 34],
  )
  assert.equal(page.activity.lines.length, 2)
  assert.equal(page.more, false)
  assert.ok(!('instructions' in page))
  assert.equal(page.task.id, 'old')
  const reopened = new Tasks(file)
  assert.deepEqual(reopened.get('old'), tasks.get('old'))
  assert.equal(reopened.get('old').messages.length, 34)
  assert.deepEqual(reopened.list(), [reopened.get('old')])
})

test('migration replaces legacy indexes atomically and announces tool changes once', (t) => {
  const file = join(scratch(t), 'tasks.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE INDEX tasks_state ON tasks(json_extract(data,'$.state'));
    CREATE INDEX tasks_active ON tasks((json_extract(data,'$.state') NOT IN ('completed','failed','cancelled')));`)
  const job = { id: 'old', state: 'accepted', activity: ['old'], messages: [{ seq: 1 }, { seq: 1 }] }
  db.prepare('INSERT INTO tasks VALUES (?,?)').run(job.id, JSON.stringify(job))
  assert.throws(() => new Tasks(file), /UNIQUE/)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0)
  assert.deepEqual(JSON.parse(db.prepare('SELECT data FROM tasks').get().data), job)
  job.messages.pop()
  db.prepare('UPDATE tasks SET data=?').run(JSON.stringify(job))
  const tasks = new Tasks(file)
  assert.deepEqual(tasks.get(job.id), job)
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
  assert.equal(db.prepare('SELECT count(*) AS n FROM task_messages').get().n, 1)
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.equal(tasks.toolsChanged(), true)
  assert.equal(new Tasks(file).toolsChanged(), false)
  assert.equal(new Tasks(':memory:').toolsChanged(), false)
  db.close()
})

test('two writers append in order and stale completion cannot discard new messages', async (t) => {
  const dir = scratch(t)
  const file = join(dir, 'tasks.sqlite')
  const a = new Tasks(file)
  const b = new Tasks(file)
  const id = (await a.create(dir, true, 'review', 'test')).task_id
  await a.claim()
  const first = a.get(id)
  const second = b.get(id)
  assert.equal(a.message(first, 'owner', 'one'), 1)
  assert.equal(b.message(second, 'owner', 'two'), 2)
  first.state = 'completed'
  assert.throws(() => a.save(first, 'done'), /Task changed/)
  assert.deepEqual(a.get(id).messages.map(m => m.text), ['one', 'two'])
  assert.equal(b.get(id).state, 'accepted')
})

test('compact actions, unread resume and bounded change pages preserve defaults', async (t) => {
  const dir = scratch(t)
  const tasks = new Tasks(':memory:')
  const dev = await connect(t, developer(tasks))
  const agent = await connect(t, remote(tasks))
  const created = await dev('task_create', {
    assistant: 'duet', workspace: dir, workspace_exact: true, kind: 'review',
    instructions: 'important', compact: true,
  })
  const id = created.task_id
  assert.ok(id)
  assert.equal(created.task, undefined)
  assert.equal((await dev('task_wake', { id, compact: true })).task, undefined)
  assert.equal((await agent('get_assignment', { compact: true })).task.instructions, 'important')
  await dev('task_send', { id, text: 'one' })
  const resume = await agent('get_assignment', { compact: true })
  assert.deepEqual(resume.task.messages.map(m => m.text), ['one'])
  assert.equal(resume.task.activity, undefined)
  assert.deepEqual((await agent('get_assignment', { compact: true })).task.messages, [])
  await agent('post_message', { task_id: id, text: 'reply' })
  assert.deepEqual((await agent('get_assignment', { compact: true })).task.messages, [])
  assert.equal((await agent('get_assignment')).task.messages.length, 2)
  const full = await dev('task_get', { id })
  const lines = []
  let after
  do {
    const page = await dev('task_get', { id, updates_only: true, activity_limit: 2, after })
    assert.equal(page.task.instructions, undefined)
    assert.equal(page.task.state, 'accepted')
    assert.ok(page.activity.lines.length <= 2)
    lines.push(...page.activity.lines)
    after = page.next_cursor
    if (!page.more) break
    assert.ok(lines.length <= full.activity.lines.length)
  } while (true)
  assert.deepEqual(lines, full.activity.lines)
})

test('contended SQLite writes yield and append exactly once', async t => {
  const dir = scratch(t)
  const file = join(dir, 'tasks.sqlite')
  const tasks = new Tasks(file)
  const id = (await tasks.create(dir, true, 'review', 'lock')).task_id
  await tasks.claim()
  const call = await connect(t, developer(tasks))
  const blocker = spawn(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite'
    const db = new DatabaseSync(process.argv[1])
    db.exec('BEGIN IMMEDIATE')
    console.log('locked')
    setTimeout(() => db.exec('ROLLBACK'), 600)
  `, file])
  t.after(() => blocker.kill())
  await once(blocker.stdout, 'data')
  const sending = call('task_send', { id, text: 'exactly once' })
  const first = await Promise.race([
    sending.then(() => 'write'),
    new Promise(resolve => setTimeout(() => resolve('timer'), 50)),
  ])
  assert.equal((await sending).seq, 1)
  assert.equal(first, 'timer')
  assert.deepEqual(tasks.get(id).messages.map(m => m.text), ['exactly once'])
})

test('two project CLIs isolate tasks and rules while Duet claims one queue', { timeout: 15000 }, async t => {
  const home = scratch(t)
  const a = join(home, 'alpha')
  const b = join(home, 'alpha-other')
  const sub = join(a, 'sub')
  mkdirSync(sub, { recursive: true })
  mkdirSync(b)
  execFileSync('git', ['init', '-q'], { cwd: a })
  const bin = join(process.cwd(), 'dist/index.js')
  const env = { SCV_AUTO_UPDATE: '0', HOME: home, PATH: '/usr/bin:/bin', DUET_LOCAL_PORT: '0', DUET_PUBLIC_ORIGIN: 'https://example.invalid' }
  const cli = (cwd, ...args) => execFileSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' })
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  async function open(cwd) {
    const client = new Client({name: 'project', version: '1'})
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], cwd, env, stderr: 'pipe' }))
    t.after(() => client.close())
    return async (name, args = {}) => {
      const r = await client.callTool({ name, arguments: args })
      if (r.isError) throw Error(r.content[0].text)
      return r.structuredContent
    }
  }
  const [left, right] = await Promise.all([open(sub), open(b)])
  const create = (call, workspace) => call('task_create', {
    assistant: 'duet', workspace, workspace_exact: true, kind: 'review', instructions: workspace,
  })
  const first = await create(left, a)
  const second = await create(right, b)
  const id = first.task_id
  assert.deepEqual((await left('task_list')).tasks.map(x => x.id), [id])
  assert.deepEqual((await right('task_list', {summary:true})).tasks.map(x => x.id), [second.task_id])
  for (const [name, args] of [
    ['task_get', { id }], ['task_get', { id, updates_only: true }],
    ['task_cancel', { id }], ['task_wake', { id }], ['task_send', { id, text: 'no' }],
    ['session', { action: 'close', id }],
  ]) await assert.rejects(right(name, args), /Unknown task/)
  await assert.rejects(create(right, a), /project/)
  assert.match(cli(a, 'task', 'list'), new RegExp(id))
  assert.doesNotMatch(cli(b, 'task', 'list'), new RegExp(id))
  cli(a, 'rules', 'set', '--text', 'A', '--branch', 'alpha')
  cli(b, 'rules', 'set', '--text', 'B')
  assert.deepEqual(JSON.parse(cli(sub, 'rules', 'show')), {text:'A', branch:'alpha'})
  assert.deepEqual(JSON.parse(cli(b, 'rules', 'show')), {text:'B', branch:null})
  const queue = new Tasks(join(home, '.scv-withduet', 'tasks.sqlite'))
  const agent = await connect(t, remote(queue))
  assert.equal((await agent('get_assignment')).rules.text, 'A')
  assert.equal((await agent('get_assignment')).task.id, id)
  await assert.rejects(right('task_send', {id, text:'no'}), /Unknown task/)
  await left('task_cancel', {id})
  const next = await agent('get_assignment')
  assert.equal(next.task.id, second.task_id)
  assert.equal(next.rules.text, 'B')
  const result = await agent('submit_result', { task_id: second.task_id, summary: 'done' })
  assert.equal(result.branch_warning, undefined)
  assert.equal((await right('task_get', { id: second.task_id })).state, 'completed')
  await assert.rejects(left('task_get', { id: second.task_id }), /Unknown task/)
})

test('v1 project backfill preserves history and keeps global rules dormant', async t => {
  const home = scratch(t)
  const file = join(home, 'tasks.sqlite')
  const a = join(home, 'a')
  const b = join(home, 'b')
  const sub = join(a, 'sub')
  const managed = join(b, '.scv-withduet', 'duet')
  mkdirSync(sub, { recursive: true })
  mkdirSync(managed, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: a })
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE tasks(id TEXT PRIMARY KEY,data TEXT NOT NULL,state TEXT NOT NULL,summary TEXT);
    CREATE TABLE rules(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT INTO rules VALUES('text','legacy');
    CREATE TABLE task_activity(task TEXT, end_byte INTEGER, line TEXT);
    CREATE TABLE task_messages(task TEXT, seq INTEGER, data TEXT);
    PRAGMA user_version=1;
  `)
  for (const [id, workspace] of [['first', sub], ['second', managed]]) {
    const job = { id, workspace, state: 'created', instructions: id }
    db.prepare('INSERT INTO tasks VALUES (?,?,?,?)').run(id, JSON.stringify(job), job.state, JSON.stringify(job))
  }
  const [left, right] = await Promise.all([Tasks.open(file, a), Tasks.open(file, b)])
  assert.deepEqual(left.list().map(t => t.id), ['first'])
  assert.deepEqual(right.list().map(t => t.id), ['second'])
  assert.throws(() => right.status('first'), /Unknown task/)
  assert.equal(left.getRules().text, null)
  assert.equal(right.getRules().text, null)
  left.setRules({text:'new'})
  assert.equal(right.getRules().text, null)
  assert.equal(db.prepare('SELECT value FROM rules').get().value, 'legacy')
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  db.close()
})

test('queue metrics expose position without other project details and warn after 15 minutes', async t => {
  const dir = scratch(t)
  const file = join(dir, 'tasks.sqlite')
  const a = join(dir, 'alpha')
  const b = join(dir, 'beta')
  mkdirSync(a)
  mkdirSync(b)
  const left = await Tasks.open(file, a)
  const right = await Tasks.open(file, b)
  const first = await left.create(a, true, 'review', 'private')
  const second = await right.create(b, true, 'review', 'later')
  const queue = new Tasks(file)
  await queue.claim()
  const at = Date.parse(left.info(first.task_id).updated_at)
  const clock = t.mock.method(Date, 'now', () => at + 899999)
  assert.equal(left.updates(first.task_id).task.stalled, false)
  clock.mock.mockImplementation(() => at + 900000)
  assert.equal(left.list('active', 1, true)[0].stalled, true)
  const page = right.updates(second.task_id)
  assert.equal(page.task.queue_position, 2)
  assert.equal(page.task.waiting_reason, 'assistant_busy')
  assert.ok(page.task.waiting_secs >= 0)
  assert.ok(!JSON.stringify(page).includes(first.task_id))
  assert.ok(!JSON.stringify(page).includes(a))
  assert.equal(left.info(first.task_id).state, 'accepted')
  left.cancel(first.task_id)
  assert.equal(right.list()[0].queue_position, 1)
})

test('project move restores accepted work, rules and checks without merging existing projects', async t => {
  const home = scratch(t)
  const old = join(home,'before')
  const current = join(home,'after')
  const conflict = join(home,'conflict')
  mkdirSync(old)
  mkdirSync(conflict)
  const bin = join(process.cwd(), 'dist/index.js')
  const cli = (cwd, ...args) => execFileSync(process.execPath,[bin,...args],{
    cwd, encoding:'utf8', env:{SCV_AUTO_UPDATE:'0',HOME:home,PATH:'/usr/bin:/bin'},stdio:'pipe',
  })
  cli(old,'rules','set','--text','keep')
  cli(old,'check','set','--workspace',old,'--name','test','--','echo','ok')
  const file = join(home,'.scv-withduet/tasks.sqlite')
  const tasks = await Tasks.open(file,old)
  const id = (await tasks.create(old,true,'edit','move')).task_id
  const queue = new Tasks(file)
  await queue.claim()
  cli(conflict,'rules','set','--text','existing')
  assert.throws(() => cli(conflict,'project','move','--from',old), /exists/)
  renameSync(old,current)
  assert.throws(() => cli(conflict,'project','move','--from',old), /conflict/i)
  const moved = JSON.parse(cli(current,'project','move','--from',old))
  assert.equal(moved.tasks,1)
  assert.equal(JSON.parse(cli(current,'rules','show')).text,'keep')
  const resumed = await queue.claim()
  assert.equal(resumed.task.workspace,current)
  assert.equal(resumed.task.id,id)
  assert.deepEqual(resumed.checks,['test'])
  assert.equal(resumed.rules.text,'keep')
  assert.equal(JSON.parse(cli(current,'task','cancel',id)).state,'cancelled')
  assert.throws(() => tasks.get(id), /Unknown task/)
})

test('successful remote reads clear idle warnings without adding history', async t => {
  const dir = scratch(t)
  const tasks = new Tasks(':memory:')
  const {task_id} = await tasks.create(dir, true, 'review', 'inspect')
  const agent = await connect(t, remote(tasks))
  await agent('get_assignment')
  const job = tasks.get(task_id)
  const later = Date.parse(job.updated_at) + 910000
  t.mock.method(Date, 'now', () => later)
  assert.equal(tasks.updates(task_id).task.stalled, true)
  await agent('list_dir', {task_id})
  assert.equal(tasks.updates(task_id).task.stalled, false)
  assert.deepEqual(tasks.get(task_id).activity, job.activity)
})

test('moving a project keeps nested repository checks with their own project', async t => {
  const dir = scratch(t)
  const file = join(dir, 'tasks.sqlite')
  const old = join(dir, 'before')
  const target = join(dir, 'after')
  const sub = join(old, 'sub')
  for (const path of [old, sub]) {
    mkdirSync(path)
    execFileSync('git', ['init', '-q'], { cwd: path })
  }
  const parent = await Tasks.open(file, old)
  const nested = await Tasks.open(file, sub)
  parent.setCheck(old, 'parent', ['echo'])
  nested.setCheck(sub, 'nested', ['echo'])
  nested.setRules({text:'nested'})
  renameSync(old, target)
  const moved = await Tasks.open(file, target)
  assert.equal((await moved.moveProject(old)).checks, 1)
  assert.equal(nested.listChecks(sub)[0].name, 'nested')
  const child = await Tasks.open(file, join(target,'sub'))
  assert.equal((await child.moveProject(sub)).checks, 1)
  assert.equal(child.getRules().text, 'nested')
})

test('task_wait separates direct and augmented deadlines', async (t) => {
  const tasks = new Tasks(':memory:')
  const task_id = (await tasks.create(scratch(t), true, 'review', 'wait')).task_id
  const store = new InMemoryTaskStore()
  t.after(() => store.cleanup())
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  await developer(tasks, store).connect(b)
  await client.connect(a)
  t.after(() => client.close())
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const request = (args) => client.request({
    method: 'tools/call',
    params: { name: 'task_wait', arguments: { task_id, ...args }, task: {} },
  }, CreateTaskResultSchema)
  const normal = await request({})
  const long = await request({ timeout_secs: 600 })
  const direct = call('task_wait', { task_id })
  const capped = call('task_wait', { task_id, timeout_secs: 600 })
  const tick = async (seconds) => {
    now += seconds * 1000
    await new Promise(resolve => setTimeout(resolve, 400))
  }
  const status = async (handle) => (await client.request({
    method: 'tasks/get', params: { taskId: handle.task.taskId },
  }, GetTaskResultSchema)).status
  try {
    await tick(0)
    assert.equal(store.getAllTasks().length, 4)
    for (const [seconds, count] of [[9, 0], [1, 1], [19, 1], [1, 2]]) {
      await tick(seconds)
      assert.equal(store.getAllTasks().filter(task => task.status === 'completed').length, count)
    }
    assert.equal((await direct).timed_out, true)
    assert.equal((await capped).timed_out, true)
    await tick(269)
    assert.equal(await status(normal), 'working')
    await tick(1)
    assert.equal(await status(normal), 'completed')
    assert.equal(await status(long), 'working')
    await tick(300)
    assert.equal(await status(long), 'completed')
  } finally {
    tasks.cancel(task_id)
    await Promise.allSettled([direct, capped])
  }
})

test('edit and write preserve existing file modes under the server umask', async t => {
  const dir = scratch(t)
  const tasks = new Tasks(':memory:')
  const { task_id } = await tasks.create(dir, true, 'edit', 'modes')
  const call = await connect(t, remote(tasks))
  await call('get_assignment')
  const previous = process.umask(0o077)
  try {
    const modes = []
    for (const mode of [0o644, 0o755]) {
      const path = 'script-' + mode
      const file = join(dir, path)
      await call('write_file', { task_id, path, content: 'one' })
      assert.equal(statSync(file).mode & 0o777, 0o600)
      chmodSync(file, mode)
      await call('edit_file', { task_id, path, old: 'one', new: 'two' })
      modes.push(statSync(file).mode & 0o777)
      chmodSync(file, mode)
      await call('write_file', { task_id, path, content: 'three' })
      modes.push(statSync(file).mode & 0o777)
    }
    assert.deepEqual(modes, [0o644, 0o644, 0o755, 0o755])
  } finally {
    process.umask(previous)
  }
})

async function taskCli(t) {
  const home = scratch(t)
  const dir = join(home, '.scv-withduet')
  mkdirSync(dir, { mode: 0o700 })
  const tasks = await Tasks.open(join(dir, 'tasks.sqlite'), home)
  const { task_id } = await tasks.create(home, true, 'review', 'first')
  await tasks.create(home, true, 'review', 'second')
  const run = (...args) => spawnSync(process.execPath,
    [join(process.cwd(), 'dist/index.js'), 'task', ...args],
    { cwd: home, env: { HOME: home }, encoding: 'utf8', timeout: 3000 })
  return { task_id, run }
}

test('task watch rejects invalid timeouts before waiting', async t => {
  const { task_id, run } = await taskCli(t)
  for (const value of ['1s', 'Infinity', '-1', '']) {
    const out = run('watch', task_id, '--timeout-secs', value)
    assert.equal(out.status, 1, String(out.error ?? out.stderr))
    assert.match(out.stderr, /--timeout-secs/)
  }
  assert.equal(run('watch', task_id, '--timeout-secs=1s').status, 1)
  assert.equal(run('watch', task_id, '--timeout-secs', '1').status, 4)
})

test('task list rejects invalid limits without printing the full list', async t => {
  const { run } = await taskCli(t)
  for (const value of ['oops', '-1', '1.5', '0', '']) {
    const out = run('list', '--limit', value)
    assert.equal(out.status, 1, out.stdout)
    assert.match(out.stderr, /--limit/)
    assert.equal(out.stdout, '')
  }
  assert.equal(run('list', '--limit=oops').status, 1)
  assert.equal(run('list').stdout.trim().split('\n').length, 2)
  assert.equal(run('list', '--limit', '1').stdout.trim().split('\n').length, 1)
})

test('result previews keep complete emoji at the truncation boundary', async t => {
  const file = join(scratch(t), 'tasks.sqlite')
  const tasks = new Tasks(file)
  const db = new DatabaseSync(file)
  t.after(() => db.close())
  const dev = await connect(t, developer(tasks))
  const duet = await connect(t, remote(tasks))
  const dir = scratch(t)
  for (const n of [298, 299]) {
    const { task_id: id } = await tasks.create(dir, true, 'review', 'preview')
    await duet('get_assignment')
    const prefix = '가'.repeat(n)
    const summary = prefix + '🎯완료'
    await duet('submit_result', { task_id: id, summary })
    const expected = n === 298 ? prefix + '🎯' : prefix
    const stored = JSON.parse(db.prepare('SELECT summary FROM tasks WHERE id=?').get(id).summary)
    assert.equal(stored.result_head, expected)
    if (n === 299) {
      stored.result_head = summary.slice(0, 300)
      db.prepare('UPDATE tasks SET summary=? WHERE id=?').run(JSON.stringify(stored), id)
    }
    assert.equal((await dev('task_get', { id, updates_only: true })).task.result_head, expected)
    assert.equal((await dev('task_list', { summary: true, limit: 1 })).tasks[0].result_head, expected)
    assert.equal((await dev('task_get', { id, compact: true })).task.result.summary, summary)
  }
})
