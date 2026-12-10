// Linux integration test: real npm/Next/PostgreSQL, using only a temporary cluster.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

const repo = fileURLToPath(new URL('../', import.meta.url))

async function unusedPort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

function running(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
    return false
  }
}

test('dev launcher cleans up its own processes across startup, failure and Ctrl+C', {
  skip: process.platform !== 'linux',
  timeout: 90000,
}, async (t) => {
  const dbRoot = await fs.mkdtemp(path.join(tmpdir(), 'agent-playground-dev-'))
  const fixtures = path.join(repo, 'tmp')
  await fs.mkdir(fixtures, { recursive: true })
  const dir = await fs.mkdtemp(path.join(fixtures, 'dev-launcher-'))
  const dataDir = path.join(dbRoot, 'pgdata')
  const dbPort = await unusedPort()
  let webPort = await unusedPort()
  while (webPort === dbPort) webPort = await unusedPort()
  const env = {
    ...process.env,
    LOCAL_PG_DATA_DIR: dataDir, LOCAL_PG_SOCKET_DIR: dbRoot, LOCAL_PG_LOG_FILE: path.join(dbRoot, 'pg.log'),
    DATABASE_URL: `postgres://dev_fixture@127.0.0.1:${dbPort}/dev_fixture`,
    LOCAL_PG_START_CMD: '', LOCAL_PG_STOP_CMD: '',
    PORT: String(webPort), NEXT_TELEMETRY_DISABLED: '1',
  }
  let activeTerminal
  let output = ''
  let exited
  function launch(overrides = {}, onOutput) {
    output = ''
    // util-linux script supplies a real controlling terminal. ETX below goes
    // through the terminal driver and the normal npm lifecycle process tree.
    activeTerminal = spawn('script', ['-q', '-e', '-c', 'npm run dev', '/dev/null'], {
      cwd: dir, env: { ...env, ...overrides }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    for (const stream of [activeTerminal.stdout, activeTerminal.stderr]) {
      stream.on('data', (chunk) => {
        output += chunk
        onOutput?.(output)
      })
    }
    exited = new Promise((resolve, reject) => {
      activeTerminal.once('error', reject)
      activeTerminal.once('close', resolve)
    })
  }

  async function waitFor(pattern) {
    for (let i = 0; i < 300; i++) {
      const match = output.match(pattern)
      if (match) return match
      if (activeTerminal.exitCode !== null) break
      await delay(50)
    }
    assert.fail(`Missing ${pattern} in:\n${output}`)
  }

  t.afterEach(async () => {
    if (activeTerminal && activeTerminal.exitCode === null && activeTerminal.signalCode === null) {
      activeTerminal.stdin.write('\x03')
      await Promise.race([exited, delay(10000, null, { ref: false })])
    }
    // Recovery if the code under test regresses. Restrict every cleanup to
    // fixture-owned PIDs/ports and the data directory we just created.
    if (existsSync(path.join(dataDir, 'postmaster.pid'))) {
      execFileSync('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', '-t', '10', 'stop'], { stdio: 'ignore' })
    }
  })
  t.after(async () => {
    assert.equal(existsSync(path.join(dataDir, 'postmaster.pid')), false, 'Preserving fixture with an active PostgreSQL PID file')
    await fs.rm(dbRoot, { recursive: true, force: true })
    await fs.rm(dir, { recursive: true, force: true })
  })

  for (const name of ['scripts', 'drizzle', 'pages']) await fs.mkdir(path.join(dir, name))
  await fs.writeFile(path.join(dir, 'next.config.mjs'), `export default { turbopack: { root: ${JSON.stringify(repo)} } }`)
  await fs.copyFile(path.join(repo, 'package.json'), path.join(dir, 'package.json'))
  await fs.copyFile(path.join(repo, 'scripts/dev-with-db.mjs'), path.join(dir, 'scripts/dev-with-db.mjs'))
  await fs.cp(path.join(repo, 'scripts/lib'), path.join(dir, 'scripts/lib'), { recursive: true })
  const migrationScript = path.join(dir, 'scripts/db-migrate.mjs')
  await fs.copyFile(path.join(repo, 'scripts/db-migrate.mjs'), migrationScript)
  await fs.writeFile(path.join(dir, '.env.local'), '')
  await fs.writeFile(path.join(dir, 'pages/index.js'), 'export default function Page() { return "shutdown fixture is ready" }')
  await fs.writeFile(path.join(dir, 'drizzle/001.sql'), 'CREATE TABLE startup_probe (id int);')

  async function interruptOn(message) {
    let interrupted = false
    launch({}, (log) => {
      if (!interrupted && log.includes(message)) {
        interrupted = true
        activeTerminal.stdin.write('\x03')
      }
    })
    await waitFor(/Received SIGINT/)
    await exited
    assert.match(output, /Shutdown complete/)
  }

  await t.test('Ctrl+C during initdb leaves the data directory reusable', async () => {
    await interruptOn('running bootstrap script')
    assert.doesNotMatch(output, /Started managed PostgreSQL/)
    assert.equal(running(-Number((await waitFor(/Started PostgreSQL initialization \(PID (\d+)\)/))[1])), false)
  })

  await t.test('Ctrl+C as the owned database starts prevents migrations and allows a restart', async () => {
    await interruptOn('Started managed PostgreSQL')
    assert.doesNotMatch(output, /Started database migrations/)
    assert.equal(running(Number((await waitFor(/Started managed PostgreSQL \(PID (\d+)\)/))[1])), false)
  })

  await t.test('Ctrl+C after Next is ready releases both ports and the owned database', async () => {
    launch()
    await waitFor(/Ready in /)
    const dbPid = Number((await waitFor(/Started managed PostgreSQL \(PID (\d+)\)/))[1])
    const nextPid = Number((await waitFor(/Started Next.js dev server \(PID (\d+)\)/))[1])
    const page = await fetch(`http://127.0.0.1:${webPort}`, { signal: AbortSignal.timeout(20000) })
    assert.equal(page.status, 200)
    assert.match(await page.text(), /shutdown fixture is ready/)
    activeTerminal.stdin.write('\x03')
    await exited
    assert.match(output, /Received SIGINT/)
    assert.match(output, /Shutdown complete/)
    assert.equal(running(dbPid), false)
    assert.equal(running(nextPid), false)
    assert.equal(running(-nextPid), false)
    for (const port of [dbPort, webPort]) {
      const server = net.createServer()
      await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
      await new Promise((resolve) => server.close(resolve))
    }
  })

  await t.test('a configured stop that leaves PostgreSQL reachable reports a failure', async () => {
    launch({
      LOCAL_PG_START_CMD: `pg_ctl -D "$LOCAL_PG_DATA_DIR" -l "$LOCAL_PG_LOG_FILE" -o "-p ${dbPort} -k $LOCAL_PG_SOCKET_DIR" -w start`,
      LOCAL_PG_STOP_CMD: 'true',
    })
    await waitFor(/Ready in /)
    activeTerminal.stdin.write('\x03')
    assert.notEqual(await exited, 0)
    assert.match(output, new RegExp(`Configured stop exited but PostgreSQL is still reachable at 127.0.0.1:${dbPort}`))
    assert.match(output, /Exiting with status 1/)
    assert.doesNotMatch(output, /Shutdown complete/)
  })

  await t.test('failed migration cleans up an owned server', async () => {
    await fs.writeFile(path.join(dir, 'drizzle/002.sql'), 'SELECT deliberate_missing_column;')
    launch()
    assert.notEqual(await exited, 0)
    assert.match(output, /database migrations failed/)
    assert.match(output, /Stopping owned PostgreSQL/)
    assert.equal(running(Number((await waitFor(/Started managed PostgreSQL \(PID (\d+)\)/))[1])), false)
    await fs.unlink(path.join(dir, 'drizzle/002.sql'))
  })

  await t.test('SIGTERM during migration removes a stubborn descendant and preserves a borrowed database', async () => {
    execFileSync('pg_ctl', ['-D', dataDir, '-l', env.LOCAL_PG_LOG_FILE, '-o', `-p ${dbPort} -k ${dbRoot}`, '-w', 'start'])
    await fs.writeFile(migrationScript, `
      import { spawn } from 'node:child_process'
      spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('stubborn PID=' + process.pid); setInterval(() => {}, 1000)"], {stdio: 'inherit'})
      spawn(process.execPath, ['-e', "console.log('detached PID=' + process.pid); setInterval(() => {}, 1000)"], {stdio: 'inherit', detached: true}).unref()
    `)
    launch()
    const descendant = Number((await waitFor(/stubborn PID=(\d+)/))[1])
    const detached = Number((await waitFor(/detached PID=(\d+)/))[1])
    try {
      const launcherPid = Number((await waitFor(/pid=(\d+)\] Preparing/))[1])
      process.kill(launcherPid, 'SIGTERM')
      process.kill(launcherPid, 'SIGTERM')
      assert.equal(await exited, 143)
      assert.match(output, /Reusing an existing PostgreSQL/)
      assert.match(output, /Sending SIGKILL/)
      assert.equal(running(descendant), false)
      assert.match(output, /detached workers/)
      assert.equal(running(detached), false)
      execFileSync('pg_isready', ['-h', '127.0.0.1', '-p', String(dbPort)])
    } finally {
      if (running(descendant)) process.kill(descendant, 'SIGKILL')
      if (running(detached)) process.kill(detached, 'SIGKILL')
    }
  })
})
