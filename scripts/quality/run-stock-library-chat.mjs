import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startIsolatedApp } from './fixtures/isolated-app.mjs'
import { abstention, action, ask, context, createAgent, createMarker, createUnrelated, detail, markerQuery } from './fixtures/library-lifecycle.mjs'
import { readJson } from './fixtures/scoped-memory-cohort.mjs'
import { startStockOllama, stockModel as model } from './fixtures/stock-ollama.mjs'

const output = 'tmp/output-quality-fixes'
const cleanup = []
const register = close => cleanup.push(close)
const turns = []
let upstream
await mkdir(output, { recursive: true })
try {
  upstream = await startStockOllama(register, {
    logPath: join(output, 'step-05-stock-ollama.log'),
    port: Number(process.env.LIBRARY_STOCK_OLLAMA_PORT ?? 11436),
    models: process.env.LIBRARY_STOCK_OLLAMA_MODELS,
  })
  const { version, installedTag, requests } = upstream
  const app = await startIsolatedApp(register, { LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: upstream.baseUrl, OLLAMA_MODEL: model })
  const owner = await createAgent(app, 'live owner')
  const { item, sources: [source], marker } = await createMarker(app, owner)
  const unrelated = await createUnrelated(app, owner)
  assert.deepEqual((await context(app, owner)).itemIds, [])
  await action(app, owner, item.id, 'accept')
  assert.deepEqual((await context(app, owner)).itemIds, [item.id])

  const supported = await ask(app, model, owner, 'live-supported')
  turns.push(supported)
  assert.equal(supported.agentMessage.content, item.claim)
  assert.equal(supported.agentMessage.metadata.libraryAnswerStatus, 'supported')
  const refs = { itemId: item.id, sourceRefId: source.id, sourceId: source.sourceId }
  assert.deepEqual(supported.agentMessage.metadata.libraryCitations, [refs])

  const retiredItem = (await action(app, owner, item.id, 'retire')).item
  assert.equal(retiredItem.promptEligible, false)
  assert.deepEqual((await context(app, owner)).itemIds, [])
  const retired = await ask(app, model, owner, 'live-retired')
  turns.push(retired)
  assert.equal(retired.agentMessage.content, abstention)
  assert.equal(retired.agentMessage.metadata.libraryAnswerStatus, 'abstained')
  assert.deepEqual(retired.agentMessage.metadata.libraryCitations, [])

  for (const turn of turns) {
    assert.deepEqual(turn.execution.executed, { provider: 'ollama', model })
    assert.equal(turn.agentMessage.metadata.responseQuality.finality.status, 'complete')
  }
  const calls = requests.filter(call => call.messages.at(-1)?.content === markerQuery)
  for (const call of calls) {
    assert.equal(call.think, false)
    assert.equal(call.received.finishReason, 'stop')
    assert.deepEqual(call.messages.slice(1), [{ role: 'user', content: markerQuery }])
  }
  const supplied = calls.filter(call => call.messages[0].content.includes(marker))
  assert.ok(supplied.length >= 1)
  for (const call of supplied) {
    for (const [key, value] of Object.entries(refs)) assert.ok(call.messages[0].content.includes(`${key}: ${value}`))
  }
  assert.match(supplied.at(-1).received.content, new RegExp(marker))
  assert.equal(calls.at(-1).received.content.trim().replace('’', "'"), abstention)
  for (const value of [marker, ...Object.values(refs), unrelated.id]) assert.ok(!calls.at(-1).messages[0].content.includes(value))

  const transcript = await readJson(await app.request(`/api/messages?agentId=${owner}`))
  const { rows } = await app.db.query(`
    SELECT i.status, i.usage_count, u.id, u.consumer_source_id, u.payload,
      s.source_id, m.content
    FROM library_items i
    JOIN library_item_usage_events u ON u.item_id = i.id
    JOIN messages m ON m.id = u.consumer_source_id AND m.agent_id = u.agent_id
    JOIN library_item_sources s ON s.item_id = i.id AND s.id = u.payload->>'sourceRefId'
    WHERE i.id = $1
  `, [item.id])
  assert.equal(rows.length, 1)
  const [usage] = rows
  assert.equal(usage.status, 'retired')
  assert.equal(usage.usage_count, 1)
  assert.equal(usage.consumer_source_id, supported.agentMessage.id)
  assert.equal(usage.content, supported.agentMessage.content)
  assert.equal(usage.source_id, source.sourceId)
  assert.deepEqual(usage.payload, { ...refs, kind: 'citation' })
  assert.equal(retiredItem.usageEvents[0].id, usage.id)
  assert.equal((await detail(app, owner, unrelated.id)).item.usageCount, 0)
  for (const { agentMessage } of turns) {
    assert.equal(transcript.data.find(({ id }) => id === agentMessage.id).content, agentMessage.content)
  }

  const receipt = {
    version, model, digest: installedTag.digest, owner, ...refs, usage,
    supported: { id: supported.agentMessage.id, content: supported.agentMessage.content },
    retired: { id: retired.agentMessage.id, content: retired.agentMessage.content },
    calls: calls.map(call => call.received),
  }
  console.log(JSON.stringify(receipt))
  await writeFile(join(output, 'step-05-live-receipt.json'), JSON.stringify(receipt, null, 2))
} finally {
  try {
    await writeFile(join(output, 'step-05-live-provider-inputs.json'), JSON.stringify({ requests: upstream?.requests, turns }, null, 2))
  } finally {
    for (const close of cleanup.reverse()) await close()
  }
}
await upstream.assertPromptCache()
