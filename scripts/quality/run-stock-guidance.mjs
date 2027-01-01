import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { startStockOllama } from './fixtures/stock-ollama.mjs'
import { guidanceFixture, rowan, dana } from './fixtures/guidance.mjs'

const cleanup = []
const register = fn => cleanup.push(fn)
await mkdir('tmp/output-quality-fixes', { recursive: true })
try {
  const upstream = await startStockOllama(register, {
    logPath: 'tmp/output-quality-fixes/07-ollama.log', context: '8192',
  })
  const fixture = await guidanceFixture(register, upstream)
  const cases = process.argv.slice(2)
  assert.ok(cases.every(name => ['rowan','dana'].includes(name)))
  for (const name of cases.length ? cases : ['dana', 'rowan']) {
    const start = upstream.requests.length
    if (name === 'dana') await dana(fixture, true)
    else await rowan(fixture)
    const calls = upstream.requests.slice(start)
    assert.ok(calls.length && calls.every(call => call.model === fixture.model))
    console.log(name, upstream.version, fixture.model, calls.length)
  }
  await upstream.assertPromptCache()
} finally {
  for (const close of cleanup.reverse()) await close()
}
