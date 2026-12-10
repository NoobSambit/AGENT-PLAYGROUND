import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from 'pg'

const run = promisify(execFile)
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const host = '127.0.0.1'

async function freePort() {
  const listener = createServer().listen(0, host)
  await once(listener, 'listening')
  const { port } = listener.address()
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()))
  return port
}

function startProcess(command, args, options) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options })
  let output = ''
  const exited = new Promise((resolve) => {
    child.once('error', resolve)
    child.once('exit', (code, signal) => resolve(new Error(`${command} exited with ${signal ?? code}`)))
  })
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => { output = (output + chunk).slice(-12000) })
  }
  return { child, exited, output: () => output }
}

function signalProcess(job, signal, group) {
  if (!job.child.pid) return
  try {
    process.kill(group ? -job.child.pid : job.child.pid, signal)
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
}

async function stopProcess(job, signal, group = false) {
  signalProcess(job, signal, group)
  let timer
  try {
    const stopped = await Promise.race([
      job.exited.then(() => true),
      new Promise((resolve) => { timer = setTimeout(resolve, 5000, false) }),
    ])
    if (!stopped) {
      signalProcess(job, 'SIGKILL', group)
      await job.exited
      throw new Error(`Fixture process required SIGKILL after ${signal}: ${job.output()}`)
    }
  } finally {
    clearTimeout(timer)
  }
}

async function waitUntil(job, label, probe, timeout) {
  const settled = new AbortController()
  const check = async () => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (await probe()) return
      await delay(100, undefined, { signal: settled.signal })
    }
    throw new Error(`${label} did not become ready`)
  }
  try {
    await Promise.race([check(), job.exited.then((error) => { throw error })])
  } catch (error) {
    throw new Error(`${label}: ${error.message}\n${job.output()}`, { cause: error })
  } finally {
    settled.abort()
  }
}

export async function startIsolatedApp(registerCleanup, overrides, setupProject) {
  const databaseDir = await mkdtemp(join(tmpdir(), 'agent-quality-pg-'))
  registerCleanup(() => rm(databaseDir, { recursive: true, force: true }))
  const tempRoot = join(repo, 'tmp')
  await mkdir(tempRoot, { recursive: true })
  // Keep the checkout's installed packages in an ancestor so Turbopack can
  // resolve ordinary imports. Copy the app inputs to isolate its build output.
  const project = await mkdtemp(join(tempRoot, 'quality-app-'))
  registerCleanup(() => rm(project, { recursive: true, force: true }))
  await Promise.all(['src', 'public', 'tsconfig.json', 'package.json', 'next.config.ts', 'postcss.config.mjs']
    .map((name) => cp(join(repo, name), join(project, name), { recursive: true })))
  await setupProject?.(project)

  const { stdout: postgresBin } = await run('pg_config', ['--bindir']).catch(() => ({ stdout: '' }))
  const executable = (name) => postgresBin.trim() ? join(postgresBin.trim(), name) : name
  await run(executable('initdb'), ['-D', databaseDir, '--username=quality_fixture', '--auth=trust', '--encoding=UTF8', '--no-locale', '--no-sync'])
  const pgPort = await freePort()
  const databaseUrl = `postgres://quality_fixture@${host}:${pgPort}/postgres`
  const postgres = startProcess(executable('postgres'), [
    '-D', databaseDir, '-h', host, '-p', String(pgPort), '-k', databaseDir,
    '-c', 'shared_buffers=16MB', '-c', 'max_connections=20',
  ])
  registerCleanup(() => stopProcess(postgres, 'SIGINT'))
  await waitUntil(postgres, 'Fixture PostgreSQL', async () => {
    const connection = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 1000 })
    try {
      await connection.connect()
      return true
    } catch {
      return false
    } finally {
      await connection.end()
    }
  }, 10000)

  const fixtureEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DATABASE_URL: databaseUrl,
    PERSISTENCE_MODE: 'postgres',
    NEXT_TELEMETRY_DISABLED: '1',
    RAYON_NUM_THREADS: '2',
    ...overrides,
  }
  await run(process.execPath, ['scripts/db-migrate.mjs'], { cwd: repo, env: fixtureEnv, timeout: 20000 })
  const db = new Client({ connectionString: databaseUrl })
  await db.connect()
  registerCleanup(() => db.end())

  const appPort = await freePort()
  const baseUrl = `http://${host}:${appPort}`
  const next = startProcess(process.execPath, [
    join(repo, 'node_modules/next/dist/bin/next'), 'dev', '--turbopack', '--hostname', host, '--port', String(appPort),
  ], { cwd: project, env: fixtureEnv, detached: true })
  registerCleanup(() => stopProcess(next, 'SIGTERM', true))
  await waitUntil(next, 'Fixture Next.js server', async () => /Ready in/.test(next.output()), 40000)

  async function request(path, { json, ...init } = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      signal: AbortSignal.timeout(90000),
      ...init,
      headers: { ...(json === undefined ? {} : { 'Content-Type': 'application/json' }), ...init.headers },
      body: json === undefined ? undefined : JSON.stringify(json),
    })
    return response
  }

  return { baseUrl, db, request, output: next.output }
}
