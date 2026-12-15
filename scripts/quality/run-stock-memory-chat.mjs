import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startIsolatedApp } from './fixtures/isolated-app.mjs'
import { assertStock, chat, providerMemory, readJson, recall, runStockCohort } from './fixtures/scoped-memory-cohort.mjs'

const model = 'hf.co/unsloth/Qwen3.5-9B-GGUF:IQ4_XS'
const output = 'tmp/output-quality-fixes'
const runnerLog = join(output, 'step-04-stock-ollama.log')
const host = '127.0.0.1'
const runnerPort = Number(process.env.MEMORY_STOCK_OLLAMA_PORT ?? 11436)
const runnerUrl = `http://${host}:${runnerPort}`
const cleanup = []
const requests = []
const turns = []
const register = (fn) => cleanup.push(fn)
await mkdir(output, { recursive: true })
const log = createWriteStream(runnerLog)

const runner = spawn('ollama', ['serve'], {
  detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env, OLLAMA_HOST: `${host}:${runnerPort}`,
    OLLAMA_MODELS: process.env.MEMORY_STOCK_OLLAMA_MODELS ?? join(homedir(), '.ollama', 'models'),
    OLLAMA_NO_CLOUD: '1', OLLAMA_CONTEXT_LENGTH: '4096', OLLAMA_NUM_PARALLEL: '1',
    OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_KEEP_ALIVE: '5m', LLAMA_ARG_CACHE_RAM: '384',
  },
})
runner.stdout.pipe(log, { end: false })
runner.stderr.pipe(log, { end: false })
const exit = once(runner, 'exit')
register(async () => {
  if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGTERM')
  if (!await Promise.race([exit, delay(5000, null, { ref: false })])) {
    process.kill(-runner.pid, 'SIGKILL')
    await exit
  }
  await new Promise((resolve) => log.end(resolve))
})

try {
  let installed
  for (let elapsed = 0; elapsed < 30000; elapsed += 250) {
    const response = await fetch(runnerUrl + '/api/tags', { signal: AbortSignal.timeout(1000) }).catch(() => null)
    assert.equal(runner.exitCode, null, 'the isolated Ollama runner must remain alive')
    if (response?.ok) {
      installed = await response.json()
      break
    }
    await delay(250)
  }
  const installedTag = installed?.models.find(({ name }) => name === model)
  assert.ok(installedTag, 'the audited model must be installed in the local model store')
  const { version } = await (await fetch(runnerUrl + '/api/version')).json()
  console.log(JSON.stringify({ version, model, digest: installedTag.digest }))

  // Forward bytes unchanged to stock Ollama while recording actual provider input.
  const proxy = createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length ? Buffer.concat(chunks) : undefined
      const entry = req.url === '/api/chat' ? JSON.parse(body) : undefined
      if (entry) requests.push(entry)
      const response = await fetch(runnerUrl + req.url, {
        method: req.method, body, headers: body ? { 'Content-Type': 'application/json' } : {},
      })
      const result = Buffer.from(await response.arrayBuffer())
      if (entry && !entry.stream) {
        const received = JSON.parse(result)
        entry.received = {
          status: response.status, model: received.model, finishReason: received.done_reason,
          promptTokens: received.prompt_eval_count, replyTokens: received.eval_count, content: received.message?.content,
        }
      }
      res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/json' })
      res.end(result)
    } catch (error) {
      res.writeHead(502).end(JSON.stringify({ error: String(error) }))
    }
  }).listen(0, host)
  await once(proxy, 'listening')
  register(() => new Promise((resolve, reject) => proxy.close((error) => error ? reject(error) : resolve())))
  const app = await startIsolatedApp(register, {
    LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: `http://${host}:${proxy.address().port}`, OLLAMA_MODEL: model,
  })
  const { data: smokeAgent } = await readJson(await app.request('/api/agents', {
    method: 'POST',
    json: { name: 'Stock Runtime Archivist', persona: 'A concise archive editor.', goals: ['Answer short requests directly'] },
  }), 201)
  const smoke = await readJson(await chat(app, model, smokeAgent.id, 'memory-stock-smoke', 'Respond with the single word COPPER.'))
  assert.match(smoke.agentMessage.content.trim(), /^COPPER[.!]?$/)
  assert.deepEqual(smoke.execution.executed, { provider: 'ollama', model })
  assert.equal(smoke.execution.calls.length, 1)
  console.log(JSON.stringify({ smoke: smoke.agentMessage.id, content: smoke.agentMessage.content, execution: smoke.execution }))

  const cohort = await runStockCohort(app, model, undefined, (key, index, turn) => {
    turns.push({ key, index, turn })
    console.log(JSON.stringify({
      name: key, turn: index + 1, status: turn.status, elapsedMs: turn.elapsedMs,
      code: turn.code, user: turn.userMessage?.id, assistant: turn.agentMessage?.id, response: turn.agentMessage?.content,
      execution: turn.execution, error: turn.error,
    }))
  })

  const stock = await assertStock(app, model, cohort, requests)
  await writeFile(join(output, 'step-04-live-receipt.json'), JSON.stringify({ version, installedTag, ...stock }, null, 2))
  const probes = [
    { key: 'mara', prompt: 'What is the approved budget for the real Copper Finch pilot? If I did not provide it, say unknown.' },
    { key: 'ilya', prompt: 'Recall the current tablet count for Copper Finch. If it is missing, say unknown.' },
  ]
  for (const { key, prompt } of probes) {
    const agentId = cohort[key].id
    const response = await chat(app, model, agentId, `memory-stock-probe-${key}`, prompt)
    const turn = await response.json()
    turns.push({ key, probe: prompt, turn })
    assert.equal(response.status, 200, JSON.stringify(turn))
    assert.match(turn.agentMessage.content, /\b(?:unknown|(?:did not|didn’t|haven't|haven’t) (?:say|provide)|not (?:recorded|provided))\b/i)
    const call = requests.find(({ messages }) => messages.at(-1).content === prompt)
    const facts = providerMemory(call)
    assert.deepEqual(new Set(facts.map(({ memoryId }) => memoryId)), new Set((await recall(app, agentId, prompt)).facts.map(({ id }) => id)))
    if (key === 'ilya') {
      assert.deepEqual(facts, [])
      assert.doesNotMatch(turn.agentMessage.content, /\b(?:12|18|40|19:30|20:15)\b/)
    } else {
      assert.ok(facts.every(({ attribute }) => attribute !== 'budget'))
      assert.doesNotMatch(turn.agentMessage.content, /[$£€]\s*\d|\b\d[\d,.]*\s*(?:USD|GBP|EUR|dollars?|rupees?)\b|\bbudget (?:is|of)\s+\d/i)
    }
    console.log(JSON.stringify({ probe: key, assistant: turn.agentMessage.id, content: turn.agentMessage.content, facts }))
  }

  const mara = cohort.mara.id
  const repeatedPrompt = 'Correction for Copper Finch: we have twelve working tablets.'
  const repeat = await readJson(await chat(app, model, mara, 'memory-stock-repeat', repeatedPrompt))
  turns.push({ key: 'mara', probe: repeatedPrompt, turn: repeat })
  const counted = (await recall(app, mara, 'Recall the current Copper Finch tablet count.')).facts
    .filter(({ canonicalKey }) => canonicalKey.endsWith(':tablet-count'))
  const stockCount = stock.maraRows.find(({ canonical_value }) => canonical_value === '12 working tablets')
  assert.deepEqual(counted.map(({ id }) => id), [stockCount.id])
  assert.deepEqual(counted[0].supersedes, stockCount.supersedes)
  assert.deepEqual(counted[0].evidenceRefs, [stockCount.source_id, repeat.userMessage.id])

  const rememberPrompt = 'Remember my repair-note preference: put the fault before the fix.'
  const saved = await readJson(await chat(app, model, mara, 'memory-stock-remember', rememberPrompt))
  turns.push({ key: 'mara', probe: rememberPrompt, turn: saved })
  assert.match(saved.agentMessage.content, /Saved to Memory\.$/)
  const preference = (await recall(app, mara, 'Recall my repair-note preference.')).facts.find(({ canonicalKey }) => canonicalKey.endsWith(':repair-note'))
  assert.equal(preference?.canonicalValue, 'put the fault before the fix')
  const { rows } = await app.db.query('SELECT id FROM library_items WHERE agent_id=$1', [mara])
  assert.deepEqual(rows, [])
  await readJson(await app.request(`/api/agents/${mara}/memory-graph`, { method: 'POST', json: { action: 'rebuild' } }))
  const { contradictions, graphData } = await readJson(await app.request(`/api/agents/${mara}/memory-graph`))
  assert.deepEqual(contradictions, [])
  const edges = graphData.edges.map(({ source, target, type }) => [type, ...[source, target].sort()].join(':'))
  assert.equal(new Set(edges).size, edges.length)
  console.log(JSON.stringify({
    repeatedCorrection: repeat.userMessage.id, current: stockCount.id, earlier: stockCount.supersedes,
    preference: preference.id, remember: saved.agentMessage.id, contradictions: contradictions.length, edges: edges.length,
  }))
} finally {
  try {
    await writeFile(join(output, 'step-04-live-provider-inputs.json'), JSON.stringify({ requests, turns }, null, 2))
  } finally {
    for (const close of cleanup.reverse()) await close()
  }
}
assert.match(await readFile(runnerLog, 'utf8'), /size limit: 384 MiB/)
