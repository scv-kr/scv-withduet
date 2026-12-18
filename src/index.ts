#!/usr/bin/env node
import { createServer } from 'node:http'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
  lstatSync,
} from 'node:fs'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { developer } from './mcp.js'
import { github } from './github.js'
import { runCli, setupGuide, usage } from './cli.js'
import { Tasks } from './tasks.js'
import { quickTunnel } from './tunnel.js'
import { application, nonce, publicOrigin } from './http.js'

const args = process.argv.slice(2)
if (args.length === 1 && ['setup', '--help', '-h', 'help'].includes(args[0])) {
  console.log(args[0] === 'setup' ? setupGuide : usage)
  process.exitCode = 0
} else {
  await start(args)
}

async function start(args: string[]) {
  process.umask(0o077)
  const dir = join(homedir(), '.scv-withduet')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const info = lstatSync(dir)
  if (!info.isDirectory() || info.mode & 0o077)
    throw Error('Expected private ~/.scv-withduet directory')
  if (args.length) {
    try {
      const code = await runCli(dir, args)
      if (code === -1) console.error(usage)
      process.exitCode = code === -1 ? 1 : code
    } catch (e) {
      console.error((e as Error).message)
      process.exitCode = 1
    }
  } else {
    const tasks = new Tasks(join(dir, 'tasks.sqlite'), github(dir))
    const local = developer(tasks)
    const controller = new AbortController()
    const listener = createServer()
    const config = join(dir, 'connection.json')
    let ready = false
    function stop(error?: Error) {
      if (controller.signal.aborted) return
      if (error) {
        console.error(error.message)
        process.exitCode = 1
      }
      controller.abort()
      listener.close()
      listener.closeAllConnections()
      if (ready) rmSync(config, { force: true })
      process.stdin.pause()
      setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref()
    }
    process.once('SIGINT', () => stop())
    process.once('SIGTERM', () => stop())
    process.stdin.once('end', () => stop())
    try {
      listener.listen(Number(process.env.DUET_LOCAL_PORT ?? 18788), '127.0.0.1')
      await once(listener, 'listening')
      const address = listener.address()
      if (!address || typeof address === 'string') throw Error('No local listener')
      let app: ReturnType<typeof application> | undefined
      listener.on('request', (req, res) => {
        if (app) app(req, res)
        else res.writeHead(503).end()
      })
      await local.connect(new StdioServerTransport())
      const fixed = process.env.DUET_PUBLIC_ORIGIN?.trim()
      const origin = fixed
        ? publicOrigin(fixed)
        : await quickTunnel(address.port, controller.signal, stop)
      const key = nonce()
      const envOn = (name: string) =>
        process.env[name] === '1' || process.env[name] === 'true'
      app = application(
        origin,
        key,
        tasks,
        fixed ? join(dir, 'oauth.json') : undefined,
        {
          allowShell: envOn('DUET_ALLOW_SHELL'),
          allowChecks: envOn('DUET_ALLOW_CHECKS'),
          lockRegistration: envOn('DUET_LOCK_REGISTRATION'),
        },
      )
      const tmp = config + '.' + process.pid
      writeFileSync(
        tmp,
        JSON.stringify({ url: origin + '/mcp', approvalKey: key }, null, 2) + '\n',
        { flag: 'wx', mode: 0o600 },
      )
      renameSync(tmp, config)
      ready = true
      console.error('Duet MCP connection details in ' + config)
    } catch (e) {
      stop(e as Error)
    }
  }
}
