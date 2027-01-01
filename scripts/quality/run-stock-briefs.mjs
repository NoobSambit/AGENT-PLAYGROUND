import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { startStockOllama, stockModel } from './fixtures/stock-ollama.mjs'
import { startIsolatedApp } from './fixtures/isolated-app.mjs'
import { action, createMarker } from './fixtures/library-lifecycle.mjs'
import { chat, readJson, stockCohort } from './fixtures/scoped-memory-cohort.mjs'
import * as briefs from './fixtures/briefs.mjs'

const cleanup = []
const register = fn => cleanup.push(fn)
await mkdir('tmp/output-quality-fixes', { recursive: true })
try {
  const context = '8192'
  const upstream = await startStockOllama(register, { logPath: 'tmp/output-quality-fixes/08-ollama.log', context })
  const app = await startIsolatedApp(register, {
    LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: upstream.baseUrl, OLLAMA_MODEL: stockModel, OLLAMA_CONTEXT_LENGTH: context,
  })
  const { prompts, ...json } = stockCohort.mara
  const { data: { id } } = await readJson(await app.request('/api/agents', { method: 'POST', json }), 201)
  console.log(upstream.version, stockModel, id)
  const messages = []
  for (const prompt of prompts) {
    const turn = await readJson(await chat(app, stockModel, id, crypto.randomUUID(), prompt))
    messages.push(turn.userMessage.id)
    console.log(turn.userMessage.id, turn.agentMessage.content)
  }
  const { item } = await createMarker(app, id)
  await action(app, id, item.id, 'accept')
  await action(app, id, item.id, 'retire')
  console.log('Retired', item.id)
  for (const feature of ['creative', 'journal']) {
    const base = '/api/agents/' + id + '/' + feature
    const api = (path, json, status) => app.request(base + path, json ? {
      method: 'POST', json, signal: AbortSignal.timeout(600000),
      headers: { 'x-llm-provider': 'ollama', 'x-llm-model': stockModel },
    } : {}).then(r => readJson(r, status))
    const path = '/sessions/' + (await api('', briefs[feature], 201)).session.id
    const start = upstream.requests.length
    await api(path + '/generate', {})
    const { session, entries, artifacts } = await api(path)
    const calls = upstream.requests.slice(start)
    console.log(path, session.status, session.normalizedBrief, session.failureReason, session.contextPacket.evidence)
    for (const row of entries || artifacts) console.log(row.id, row.artifactRole, row.content, row.evaluation?.overallScore, row.evaluation?.grounding?.issues, row.evaluation?.dimensions)
    assert.ok(calls.length >= 2)
    for (const call of calls) {
      console.log(call.received?.model, call.received?.promptTokens, call.received?.replyTokens, call.received?.finishReason)
      assert.equal(call.received?.model, stockModel)
      const wire = JSON.stringify(call.messages)
      assert.ok(wire.includes(messages[1]) && !wire.includes('amber-orchid-47'))
    }
    if (session.qualityStatus !== 'passed') {
      await api(path + (entries ? '/save' : '/publish'), {}, 409)
      process.exitCode = 1
    }
  }
  await upstream.assertPromptCache()
} finally {
  for (const close of cleanup.reverse()) await close()
}
