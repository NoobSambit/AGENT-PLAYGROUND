import { spawn, execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Client } from 'pg'

const require = createRequire(import.meta.url)
const execFileAsync = promisify(execFile)
const windows = process.platform === 'win32'
const localHosts = new Set(['127.0.0.1', '[::1]', 'localhost'])
const lifetime = new AbortController()
let exitSignal

function log(message) {
  console.log(`[dev-with-db ${new Date().toISOString()} pid=${process.pid}] ${message}`)
}

function describeExit({ code, signal, error }) {
  if (error) return error.code || 'spawn error'
  return signal ? `signal ${signal}` : `exit code ${code}`
}

// Each POSIX job has its own process group. npm, the user's terminal and
// unrelated servers are outside it, even when the group leader exits first.
function startJob(label, command, args, options = {}) {
  const child = spawn(command, args, {
    detached: !windows,
    stdio: 'inherit',
    ...options,
  })
  const exited = new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }))
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  if (child.pid) log(`Started ${label} (PID ${child.pid}).`)
  return { child, exited, label }
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
}

async function waitForGroupExit(pid, milliseconds) {
  const deadline = Date.now() + milliseconds
  while (signalGroup(pid, 0)) {
    if (Date.now() >= deadline) return false
    await delay(100)
  }
  return true
}

async function stopTree({ child, exited, label }) {
  if (!child.pid) return
  if (windows) {
    if (child.exitCode !== null || child.signalCode !== null) return
    log(`Stopping ${label} tree (PID ${child.pid}).`)
    await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 10000 })
    await exited
    return
  }

  if (!signalGroup(child.pid, 'SIGTERM')) return
  log(`Stopping ${label} process group ${child.pid} (SIGTERM).`)
  if (!await waitForGroupExit(child.pid, 5000)) {
    log(`${label} group ${child.pid} is still present after 5s. Sending SIGKILL.`)
    signalGroup(child.pid, 'SIGKILL')
    if (!await waitForGroupExit(child.pid, 3000)) {
      throw new Error(`Could not confirm exit of ${label} process group ${child.pid}.`)
    }
  }
  log(`Confirmed exit of ${label} process group ${child.pid}.`)
}

// Next can detach a telemetry worker into a new session as its CLI exits.
// Inspect only processes working in this project. The inherited random tag
// distinguishes overlapping launches, editors and independently started services.
async function remainingWorkers(marker) {
  const root = process.cwd()
  const owned = []
  for (const pid of await fs.readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue
    try {
      const cwd = await fs.readlink(`/proc/${pid}/cwd`)
      if (cwd !== root && !cwd.startsWith(root + path.sep)) continue
      const env = await fs.readFile(`/proc/${pid}/environ`, 'utf8')
      if (env.split('\0').includes(marker)) owned.push(Number(pid))
    } catch (error) {
      if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) throw error
    }
  }
  return owned
}

async function stopDetachedWorkers(label, runId) {
  const marker = `AGENT_PLAYGROUND_DEV_RUN_ID=${runId}`
  for (const signal of [null, 'SIGTERM', 'SIGKILL']) {
    const pids = await remainingWorkers(marker)
    if (!pids.length) return
    log(`${label} detached workers (PIDs ${pids.join(', ')}): ${signal || 'waiting for exit'}.`)
    if (signal) {
      for (const pid of pids) {
        try {
          process.kill(pid, signal)
        } catch (error) {
          if (error.code !== 'ESRCH') throw error
        }
      }
    }
    await delay(1000)
  }
  const remaining = await remainingWorkers(marker)
  if (remaining.length) throw new Error(`Could not stop ${label} detached workers: ${remaining.join(', ')}.`)
}

async function runJob(label, command, args, { signal = lifetime.signal, trackWorkers = false, ...options } = {}) {
  signal.throwIfAborted()
  const runId = trackWorkers && process.platform === 'linux' ? randomUUID() : null
  if (runId) options.env = { ...process.env, AGENT_PLAYGROUND_DEV_RUN_ID: runId }
  const job = startJob(label, command, args, options)
  let onAbort
  const interrupted = new Promise((resolve) => {
    onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const result = await Promise.race([job.exited, interrupted])
    if (result) log(`${label} PID ${job.child.pid ?? 'unavailable'}: ${describeExit(result)}.`)
    signal.throwIfAborted()
    if (result.code !== 0) {
      throw Object.assign(new Error(`${label} failed (${describeExit(result)}).`), { exitCode: result.code || 1 })
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    try {
      await stopTree(job)
    } finally {
      if (runId) await stopDetachedWorkers(label, runId)
    }
  }
}

function resolveLocalPath(input, fallback) {
  const home = process.env.HOME || process.cwd()
  const value = input?.trim() || `~/.agent-playground/postgres/${fallback}`
  if (value === '~') return home
  return value.startsWith('~/') ? path.join(home, value.slice(2)) : path.resolve(value)
}

function clientFor(url) {
  return new Client({ connectionString: url.href, connectionTimeoutMillis: 1500, query_timeout: 3000 })
}

// Authentication, a missing database and a timeout can all come from a live
// server. Only a refused connection is evidence to start a local instance.
async function probe(url, { allowStarting = false } = {}) {
  const client = clientFor(url)
  try {
    await client.connect()
    await client.query('SELECT 1')
    return true
  } catch (error) {
    if (error.code === 'ECONNREFUSED' || (allowStarting && error.code === '57P03')) return false
    throw new Error(`PostgreSQL probe failed (${error.code || 'connection or query error'}) at ${url.hostname}:${url.port || 5432}.`)
  } finally {
    await client.end().catch(() => {})
  }
}

async function ensureDatabase(adminUrl, dbName) {
  const client = clientFor(adminUrl)
  try {
    await client.connect()
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName])
    if (!rowCount) {
      lifetime.signal.throwIfAborted()
      log('Creating the configured development database.')
      await client.query(`CREATE DATABASE "${dbName.replaceAll('"', '""')}"`)
    }
  } finally {
    await client.end().catch(() => {})
  }
}

async function waitForDatabase(url) {
  for (let attempt = 0; attempt < 20; attempt++) {
    lifetime.signal.throwIfAborted()
    if (await probe(url, { allowStarting: true })) return
    await delay(500, undefined, { signal: lifetime.signal })
  }
  throw new Error('Local PostgreSQL did not become reachable.')
}

async function startManagedPostgres(url, dataDir) {
  const logFile = resolveLocalPath(process.env.LOCAL_PG_LOG_FILE, 'postgres.log')
  const socketDir = resolveLocalPath(process.env.LOCAL_PG_SOCKET_DIR, 'socket')
  await fs.mkdir(path.dirname(logFile), { recursive: true })
  await fs.mkdir(socketDir, { recursive: true })
  try {
    await fs.access(path.join(dataDir, 'PG_VERSION'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const user = decodeURIComponent(url.username) || process.env.USER || 'postgres'
    await runJob('PostgreSQL initialization', 'initdb', ['-D', dataDir, '--username', user, '--auth=trust'])
  }

  // Launch the postmaster directly so ownership is known before the first
  // readiness probe, even if startup fails or Ctrl+C arrives immediately.
  const file = await fs.open(logFile, 'a')
  try {
    lifetime.signal.throwIfAborted()
    log(`Managed PostgreSQL log: ${logFile}`)
    return startJob('managed PostgreSQL', 'postgres', ['-D', dataDir, '-p', url.port || '5432', '-k', socketDir], {
      stdio: ['ignore', file.fd, file.fd],
    })
  } finally {
    await file.close()
  }
}

async function stopManagedPostgres({ child, exited }, dataDir) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  log(`Stopping owned PostgreSQL PID ${child.pid} (fast shutdown).`)
  let timer
  try {
    if (windows) {
      await execFileAsync('pg_ctl', ['-D', dataDir, '-m', 'fast', '-W', 'stop'], { timeout: 5000 })
    } else {
      child.kill('SIGINT') // PostgreSQL's fast, transactional shutdown.
    }
    const result = await Promise.race([
      exited,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`PostgreSQL PID ${child.pid} did not exit within 30s. Inspect its log.`)), 30000)
      }),
    ])
    log(`Owned PostgreSQL PID ${child.pid}: ${describeExit(result)}.`)
    // Before postgres installs its handler, the same signal can terminate it directly.
    if (result.code !== 0 && result.signal !== 'SIGINT') {
      throw new Error('Managed PostgreSQL exited abnormally during shutdown. Inspect its log.')
    }
  } finally {
    clearTimeout(timer)
    child.unref()
  }
}

async function main() {
  let managed
  let customStop
  let cleaningUp = false
  const dataDir = resolveLocalPath(process.env.LOCAL_PG_DATA_DIR, 'data')
  const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null
  try {
    log('Preparing local development environment.')
    if (url && ['postgres:', 'postgresql:'].includes(url.protocol) && localHosts.has(url.hostname)) {
      log(`Checking PostgreSQL at ${url.hostname}:${url.port || 5432}.`)
      if (await probe(url)) {
        log('Reusing an existing PostgreSQL server. Its owner controls shutdown.')
      } else {
        const start = process.env.LOCAL_PG_START_CMD?.trim()
        const stop = process.env.LOCAL_PG_STOP_CMD?.trim()
        if (start || stop) {
          if (!start || !stop) throw new Error('Configure both LOCAL_PG_START_CMD and LOCAL_PG_STOP_CMD.')
          lifetime.signal.throwIfAborted()
          customStop = stop
          await runJob('configured PostgreSQL start', start, [], { shell: true, signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(60000)]) })
          await waitForDatabase(url)
        } else {
          managed = await startManagedPostgres(url, dataDir)
          managed.exited.then((result) => {
            if (!cleaningUp) lifetime.abort(new Error(`Managed PostgreSQL stopped (${describeExit(result)}). Inspect its log.`))
          })
          const adminUrl = new URL(url)
          adminUrl.pathname = '/postgres'
          await waitForDatabase(adminUrl)
          lifetime.signal.throwIfAborted()
          await ensureDatabase(adminUrl, decodeURIComponent(url.pathname.slice(1)) || 'postgres')
        }
        log('Owned PostgreSQL is ready.')
      }
    } else {
      log('PostgreSQL lifecycle is external (remote or unset DATABASE_URL).')
    }

    await runJob('database migrations', process.execPath, ['--env-file=.env.local', 'scripts/db-migrate.mjs'], { trackWorkers: true })
    await runJob('Next.js dev server', process.execPath, [require.resolve('next/dist/bin/next'), 'dev', '--turbopack', ...process.argv.slice(2)], { trackWorkers: true })
  } finally {
    cleaningUp = true
    if (managed) await stopManagedPostgres(managed, dataDir)
    if (customStop) {
      await runJob('configured PostgreSQL stop', customStop, [], { shell: true, signal: AbortSignal.timeout(30000) })
      if (await probe(url)) {
        throw new Error(`Configured stop exited but PostgreSQL is still reachable at ${url.hostname}:${url.port || 5432}.`)
      }
    }
  }
}

// A terminal or log reader can disappear before shutdown messages are written.
// Keep the cleanup promise running if writing to that stream fails.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => lifetime.abort(error))
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (lifetime.signal.aborted) return
    exitSignal = signal
    log(`Received ${signal}. Shutting down.`)
    lifetime.abort(new Error(signal))
  })
}

main().catch((error) => {
  if (lifetime.signal.aborted && error.name === 'AbortError' && error.cause === lifetime.signal.reason) error = error.cause
  if (!exitSignal || error !== lifetime.signal.reason) {
    console.error(`[dev-with-db] ${error.message}`)
    process.exitCode = error.exitCode || 1
  }
}).finally(() => {
  if (process.exitCode) {
    log(`Exiting with status ${process.exitCode}. See the failure above.`)
  } else {
    log('Shutdown complete. Owned development services have exited.')
    process.exitCode = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[exitSignal] || 0
  }
})
