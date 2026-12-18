import { retryBusy } from './tasks.js'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { accessSync, constants, realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

function executable() {
  for (const folder of process.env.PATH?.split(':') ?? []) {
    if (!folder.startsWith('/')) continue
    try {
      const file = realpathSync(resolve(folder, 'gh'))
      accessSync(file, constants.X_OK)
      return file
    } catch {
      continue
    }
  }
  throw Error('DUET_WAKE_PR requires gh on PATH')
}

export function github(dir: string, target = process.env.DUET_WAKE_PR?.trim()) {
  if (!target) return
  const match = /^([a-z0-9][a-z0-9-]*\/(?!\.{1,2}#)[a-z0-9_.-]+)#([1-9]\d*)$/i.exec(target)
  if (!match) throw Error('Expected DUET_WAKE_PR=owner/repo#number')
  const [, repo, number] = match
  const gh = executable()
  const key = target.toLowerCase()
  const db = new DatabaseSync(join(dir, 'wake.sqlite'))
  db.exec('PRAGMA busy_timeout=0')
  const limited = Error('GitHub rate limit')
  function run(signal: AbortSignal | undefined, args: string[], input?: string) {
    return new Promise<string>((accept, reject) => {
      const child = execFile(gh, args, {
        signal,
        cwd: dir,
        env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
        timeout: input ? 20000 : 10000,
      }, (error, stdout, stderr) => {
        if (!error) return accept(stdout.trim())
        if (input && !error.killed && /^(?:gh: )?(?:HTTP 429:|(?:HTTP 403:|GraphQL:).*?(?:API rate limit exceeded|secondary rate limit))/im.test(stderr))
          return reject(limited)
        reject(Error('GitHub ' + args[0] + ' failed'))
      })
      child.stdin?.on('error', () => reject(Error('GitHub input failed')))
      child.stdin?.end(input)
    })
  }

  async function post(signal?: AbortSignal) {
    await retryBusy(() => db.exec('CREATE TABLE IF NOT EXISTS attempts(target TEXT PRIMARY KEY, at INTEGER)'), signal)
    await run(signal, ['auth', 'status', '--hostname', 'github.com'])
    let retried = false
    for (;;) {
      const pr = JSON.parse(await run(signal, ['api', 'repos/' + repo + '/pulls/' + number,
        '--jq', '{state:.state,private:.base.repo.private,name:.base.repo.full_name}']))
      if (pr.state !== 'open' || pr.private !== true || pr.name?.toLowerCase() !== repo.toLowerCase())
        throw Error('Expected an open PR in the configured private repository')
      const reserved = await retryBusy(() => db.prepare(`INSERT INTO attempts VALUES (?,?)
        ON CONFLICT(target) DO UPDATE SET at=excluded.at WHERE attempts.at <= excluded.at-15000`).run(key, Date.now()), signal)
      if (!reserved.changes) {
        const row = await retryBusy(() => db.prepare('SELECT at FROM attempts WHERE target=?').get(key), signal)
        await delay(Math.max(1, Number(row?.at) + 15000 - Date.now()), undefined, { signal })
        continue
      }
      try {
        await run(signal, ['pr', 'comment', number, '--repo', repo, '--body-file', '-'],
          'scv-call: new work is waiting. Call get_assignment.\n')
        return
      } catch (error) {
        if (error !== limited || retried) throw error
        retried = true
      }
    }
  }

  let pending: Promise<void> | undefined
  return (signal?: AbortSignal) => pending ??= delay(35, undefined, { signal }).then(() => {
    pending = undefined
    return post(signal)
  })
}
