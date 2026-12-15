import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startIsolatedApp } from './fixtures/isolated-app.mjs'
import { startStockOllama, stockModel as model } from './fixtures/stock-ollama.mjs'
import { assertStock, chat, providerMemory, readJson, recall, runStockCohort } from './fixtures/scoped-memory-cohort.mjs'

const output = process.env.MEMORY_STOCK_OUTPUT_DIR ?? 'tmp/output-quality-fixes'
const cleanup = []
let upstream
let requests = []
const turns = []
const register = (fn) => cleanup.push(fn)
await mkdir(output, { recursive: true })

try {
  upstream = await startStockOllama(register, {
    logPath: join(output, 'step-04-stock-ollama.log'),
    port: Number(process.env.MEMORY_STOCK_OLLAMA_PORT ?? 11436),
    models: process.env.MEMORY_STOCK_OLLAMA_MODELS,
  })
  const { version, installedTag } = upstream
  requests = upstream.requests
  console.log(JSON.stringify({ version, model, digest: installedTag.digest }))

  const app = await startIsolatedApp(register, {
    LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: upstream.baseUrl, OLLAMA_MODEL: model,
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
await upstream.assertPromptCache()
