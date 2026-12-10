import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { startIsolatedApp } from '../fixtures/isolated-app.mjs'
import {
  challengeServedTag, chatReply, firstTag, geminiModel, groqModel, journalDraft, journalNote, secondTag, startRuntimeProvider,
} from '../fixtures/runtime-provider.mjs'

const staleCookie = { Cookie: 'llm_provider=ollama' }
const historicalTag = 'llama3.2:historical'
const ollama = (model) => ({ provider: 'ollama', model })
const selection = (identity) => ({ 'x-llm-provider': identity.provider, 'x-llm-model': identity.model })
const cleanup = []
let app
let upstream

before(async () => {
  const registerCleanup = (close) => cleanup.push(close)
  upstream = await startRuntimeProvider(registerCleanup)
  const preload = fileURLToPath(new URL('../fixtures/runtime-provider.mjs', import.meta.url))
  app = await startIsolatedApp(registerCleanup, {
    AGENT_PLAYGROUND_QUALITY_PROVIDER_FIXTURE_URL: upstream.baseUrl,
    NODE_OPTIONS: `--import=${JSON.stringify(preload)}`,
    LLM_PROVIDER: 'ollama',
    OLLAMA_BASE_URL: upstream.baseUrl,
    OLLAMA_MODEL: historicalTag,
    GOOGLE_AI_API_KEY: 'fixture-gemini-key',
    GOOGLE_AI_MODEL: geminiModel,
    GROQ_API_KEY: 'fixture-groq-key',
    GROQ_MODEL: groqModel,
  })
})

after(async () => {
  const errors = []
  for (const close of cleanup.reverse()) {
    try { await close() } catch (error) { errors.push(error) }
  }
  if (errors.length) throw new AggregateError(errors, 'Could not clean up the runtime fixture')
})

async function json(response, expectedStatus) {
  const raw = await response.text()
  if (expectedStatus !== undefined) {
    assert.equal(response.status, expectedStatus,
      `${new URL(response.url).pathname} returned ${response.status}: ${raw.slice(0, 1500)}`)
  }
  assert.match(response.headers.get('content-type') ?? '', /application\/json/)
  return JSON.parse(raw)
}

async function createAgent(name) {
  const body = await json(await app.request('/api/agents', {
    method: 'POST',
    json: { name, persona: 'I am a careful archivist.', goals: ['Keep a reliable archive'] },
  }), 201)
  assert.ok(body.data.id)
  return body.data.id
}

async function createJournal(agentId) {
  const body = await json(await app.request(`/api/agents/${agentId}/journal`, {
    method: 'POST',
    json: { type: 'daily_reflection', userNote: journalNote, focus: ['goal', 'continuity'] },
  }), 201)
  assert.ok(body.session.id)
  return `/api/agents/${agentId}/journal/sessions/${body.session.id}`
}

function chat(agentId, headers, prompt = 'Is the archive copy ready for review?') {
  return app.request(`/api/agents/${agentId}/chat`, { method: 'POST', headers, json: { prompt } })
}

function assertExecuted(execution, { requested, resolved, executed = resolved }) {
  assert.deepEqual(execution.requested, requested)
  assert.deepEqual(execution.resolved, resolved)
  assert.deepEqual(execution.executed, executed)
  assert.ok(execution.calls.length > 0, 'at least one provider invocation is recorded')
  assert.ok(execution.calls.some((call) => call.executed?.model === executed?.model && call.executed?.provider === executed?.provider))
  for (const call of execution.calls) {
    assert.deepEqual(call.requested, requested)
    assert.deepEqual(call.resolved, resolved)
  }
}

function providerCalls(since) {
  return upstream.requests.slice(since).filter((call) => call.kind === 'generation')
}

async function verifyChatReadback(agentId, turn, identity) {
  assert.equal(turn.success, true)
  assert.equal(turn.provider, identity.provider)
  assert.equal(turn.model, identity.model)
  assert.equal(turn.agentMessage.content, chatReply(identity.model))
  const readback = await json(await app.request(`/api/messages?agentId=${agentId}`), 200)
  const message = readback.data.find(({ id }) => id === turn.agentMessage.id)
  assert.ok(message, 'fresh transcript includes the generated assistant message')
  assert.equal(message.content, turn.agentMessage.content)
  assert.deepEqual(message.metadata.execution, turn.execution)
  assert.equal(message.metadata.provider, identity.provider)
  assert.equal(message.metadata.model, identity.model)

  const { rows } = await app.db.query(
    'SELECT type, content, metadata FROM messages WHERE agent_id = $1 AND id = $2',
    [agentId, message.id],
  )
  assert.equal(rows.length, 1)
  assert.equal(rows[0].type, 'agent')
  assert.equal(rows[0].content, message.content)
  assert.deepEqual(rows[0].metadata.execution, turn.execution)
}

test('provider-only cookie resolves the installed tag through Chat and its persisted transcript', async (t) => {
  const agentId = await createAgent('Runtime Cookie Agent')
  const historical = await json(await app.request('/api/messages', {
    method: 'POST',
    json: { agentId, type: 'agent', content: 'Historical archive response.', metadata: ollama(historicalTag) },
  }), 201)
  const catalog = await json(await app.request('/api/llm', { headers: staleCookie }), 200)
  assert.equal(catalog.activeProvider, 'ollama')
  assert.equal(catalog.activeModel, firstTag)
  assert.deepEqual(catalog.providers.find(({ provider }) => provider === 'ollama'), {
    provider: 'ollama', model: firstTag, models: [firstTag], available: true, error: null,
  })

  const since = upstream.requests.length
  const turn = await json(await chat(agentId, staleCookie), 200)
  assertExecuted(turn.execution, { requested: ollama(null), resolved: ollama(firstTag) })
  assert.ok(providerCalls(since).length > 0)
  assert.ok(providerCalls(since).every(({ provider, model }) => provider === 'ollama' && model === firstTag))
  assert.equal(upstream.requests.slice(since).filter(({ kind }) => kind === 'inventory').length, 1)
  await verifyChatReadback(agentId, turn, ollama(firstTag))
  t.diagnostic(`Chat agent=${agentId} historical=${historical.data.id} user=${turn.userMessage.id} assistant=${turn.agentMessage.id} executed=${turn.model}`)
})

test('Journal generation uses the chosen tag and reads the draft and call receipt back from PostgreSQL', async (t) => {
  const agentId = await createAgent('Runtime Journal Agent')
  const detailPath = await createJournal(agentId)
  const chosen = ollama(firstTag)
  const since = upstream.requests.length
  const detail = await json(await app.request(`${detailPath}/generate`, {
    method: 'POST', headers: selection(chosen),
  }), 200)
  assertExecuted(detail.execution, { requested: chosen, resolved: chosen })
  assert.equal(detail.session.status, 'ready', detail.session.failureReason)
  assert.equal(detail.session.provider, chosen.provider)
  assert.equal(detail.session.model, chosen.model)
  const finalEntry = detail.entries.find(({ id }) => id === detail.session.finalEntryId)
  assert.equal(finalEntry.title, journalDraft.title)
  assert.equal(finalEntry.validation.pass, true)
  const calls = providerCalls(since)
  assert.ok(calls.some(({ prompt }) => prompt.includes(journalNote)), 'Journal compose note reaches the provider')
  assert.equal(detail.execution.calls.length, calls.length, 'every upstream Journal generation has a receipt')
  assert.ok(calls.every(({ provider, model }) => provider === chosen.provider && model === chosen.model))
  assert.equal(upstream.requests.slice(since).filter(({ kind }) => kind === 'inventory').length, 1)

  const persisted = await json(await app.request(detailPath), 200)
  assert.equal(persisted.session.finalEntryId, finalEntry.id)
  assert.equal(persisted.entries.find(({ id }) => id === finalEntry.id).title, finalEntry.title)
  const draftEvent = persisted.pipelineEvents.find(({ stage }) => stage === 'draft_entry')
  assert.deepEqual(draftEvent.payload.execution, detail.execution.calls[0])
  const { rows } = await app.db.query(
    `SELECT entries.id AS entry_id, entries.title, events.payload->'payload'->'execution' AS execution
       FROM journal_entries entries
       JOIN journal_pipeline_events events ON events.session_id = entries.session_id
       WHERE entries.id = $1 AND events.id = $2`,
    [finalEntry.id, draftEvent.id],
  )
  assert.deepEqual(rows, [{ entry_id: finalEntry.id, title: journalDraft.title, execution: draftEvent.payload.execution }])
  t.diagnostic(`Journal agent=${agentId} session=${persisted.session.id} entry=${finalEntry.id} draftEvent=${draftEvent.id} calls=${calls.length}`)
})

for (const { label, models, offline, model, status, code, actionable } of [
  { label: 'removed explicit tag', models: [firstTag], model: 'qwen3.5:removed-fixture', status: 409, code: 'OLLAMA_MODEL_UNAVAILABLE', actionable: /select an installed model/i },
  { label: 'empty model inventory', models: [], model: firstTag, status: 503, code: 'OLLAMA_NO_MODELS', actionable: /install a model/i },
  { label: 'offline provider', models: [firstTag], offline: true, model: firstTag, status: 503, code: 'OLLAMA_UNREACHABLE', actionable: /start ollama/i },
]) {
  test(`preflight rejects ${label} before Chat or Journal reaches a model`, async (t) => {
    const agentId = await createAgent(`Runtime ${label}`)
    const detailPath = await createJournal(agentId)
    const requested = ollama(model)
    const headers = selection(requested)
    const since = upstream.requests.length
    upstream.inventory.models = models
    upstream.inventory.offline = Boolean(offline)
    try {
      const catalog = await json(await app.request('/api/llm', { headers }), 200)
      assert.equal(catalog.error.code, code)
      assert.match(catalog.error.message, actionable)
      const option = catalog.providers.find(({ provider }) => provider === 'ollama')
      assert.deepEqual(option.models, offline ? [] : models)
      assert.equal(option.available, !offline && models.length > 0)

      const responses = await Promise.all([
        chat(agentId, headers),
        app.request(`${detailPath}/generate`, { method: 'POST', headers }),
      ])
      for (const response of responses) {
        const rejected = await json(response, status)
        assert.equal(rejected.success, false)
        assert.equal(rejected.code, code)
        assert.match(rejected.error, actionable)
        assert.deepEqual(rejected.execution, { requested, resolved: null, executed: null, calls: [] })
      }
      assert.deepEqual(providerCalls(since), [], 'preflight never invokes generation')

      const transcript = await json(await app.request(`/api/messages?agentId=${agentId}`), 200)
      assert.deepEqual(transcript.data.filter(({ type }) => type === 'agent'), [])
      const { rowCount } = await app.db.query('SELECT id FROM messages WHERE agent_id = $1 AND type = $2', [agentId, 'agent'])
      assert.equal(rowCount, 0)
      const detail = await json(await app.request(detailPath), 200)
      assert.equal(detail.session.status, 'draft')
      assert.deepEqual(detail.entries, [])
      t.diagnostic(`Preflight agent=${agentId} session=${detail.session.id} ${status}/${code} assistantRows=0 providerCalls=0`)
    } finally {
      upstream.inventory.models = [firstTag]
      upstream.inventory.offline = false
    }
  })
}

test('an advertised tag that fails to load never records a successful identity', async (t) => {
  const agentId = await createAgent('Runtime Unloadable Agent')
  const detailPath = await createJournal(agentId)
  const requested = ollama(firstTag)
  const headers = selection(requested)
  const since = upstream.requests.length
  upstream.unloadable.add(firstTag)
  try {
    const catalog = await json(await app.request('/api/llm', { headers }), 200)
    assert.equal(catalog.activeModel, firstTag)
    const structured = await json(await app.request(`${detailPath}/generate`, { method: 'POST', headers }), 502)
    assert.equal(structured.code, 'OLLAMA_MODEL_LOAD_FAILED')
    assert.match(structured.error, /could not load/i)
    const turnResponse = await chat(agentId, headers)
    assert.ok([200, 502].includes(turnResponse.status))
    const turn = await json(turnResponse)
    assert.equal(turn.runtimeError?.code ?? turn.code, 'OLLAMA_MODEL_LOAD_FAILED')
    assert.equal(turn.model ?? null, null)
    assert.equal(turn.provider ?? null, null)
    for (const { execution } of [structured, turn]) {
      assertExecuted(execution, { requested, resolved: requested, executed: null })
      assert.ok(execution.calls.every(({ attempted, executed }) => attempted.model === firstTag && executed === null))
    }
    const calls = providerCalls(since)
    assert.ok(calls.length >= 2)
    assert.ok(calls.every(({ provider, model }) => provider === 'ollama' && model === firstTag))
    t.diagnostic(`Unloadable tag=${firstTag} Journal=502 Chat=${turnResponse.status} executed=null providerCalls=${calls.length}`)
  } finally {
    upstream.unloadable.delete(firstTag)
  }
})

test('overlapping Chat requests preserve both explicit tags and their own stored receipts', async (t) => {
  const agentId = await createAgent('Runtime Interleaved Agent')
  upstream.inventory.models = [firstTag, secondTag]
  const firstSelection = ollama(firstTag)
  const secondSelection = ollama(secondTag)
  const hold = upstream.holdNext(firstTag)
  const since = upstream.requests.length
  const first = chat(agentId, { ...selection(firstSelection), Cookie: `llm_provider=ollama; llm_model=${secondTag}` })
    .then((response) => json(response, 200))
  try {
    await Promise.race([hold.started, first.then(() => { throw new Error('First Chat ended before entering the upstream fixture') })])
    const second = await json(await chat(agentId, {
      ...selection(secondSelection), Cookie: `llm_provider=ollama; llm_model=${firstTag}`,
    }, 'Is the working copy ready for review?'), 200)

    assertExecuted(second.execution, { requested: secondSelection, resolved: secondSelection })
    hold.release()
    const firstTurn = await first
    assertExecuted(firstTurn.execution, { requested: firstSelection, resolved: firstSelection })
    await verifyChatReadback(agentId, firstTurn, firstSelection)
    await verifyChatReadback(agentId, second, secondSelection)
    assert.deepEqual(providerCalls(since).slice(0, 2).map(({ model }) => model), [firstTag, secondTag])
    t.diagnostic(`Interleaved agent=${agentId} first=${firstTurn.agentMessage.id}/${firstTag} second=${second.agentMessage.id}/${secondTag}`)
  } finally {
    hold.release()
    await first.catch(() => {})
    upstream.inventory.models = [firstTag]
  }
})

test('unscoped compatibility streaming reports the executed tag on its terminal event', async () => {
  const chosen = ollama(firstTag)
  const since = upstream.requests.length
  const response = await app.request('/api/llm', {
    method: 'POST', headers: selection(chosen),
    json: { prompt: 'Is the archive copy ready for review?', agentPersona: 'A careful archivist', agentGoals: ['Keep a reliable archive'] },
  })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
  const events = (await response.text()).split('\n').filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice('data: '.length)))
  assert.equal(events.map(({ content }) => content ?? '').join(''), chatReply(firstTag))
  const final = events.at(-1)
  assert.equal(final.done, true)
  assert.equal(final.provider, chosen.provider)
  assert.equal(final.model, chosen.model)
  assertExecuted(final.execution, { requested: chosen, resolved: chosen })
  assert.deepEqual(providerCalls(since).map(({ model }) => model), [firstTag])
})

test('Chat keeps the Gemini quota attempt and persists only the successful Groq identity', async (t) => {
  const agentId = await createAgent('Runtime Quota Agent')
  const requested = { provider: 'gemini', model: geminiModel }
  const executed = { provider: 'groq', model: groqModel }
  const since = upstream.requests.length
  const turn = await json(await chat(agentId, selection(requested)), 200)
  assertExecuted(turn.execution, { requested, resolved: requested, executed })
  assert.deepEqual(turn.execution.calls.slice(0, 2), [
    { requested, resolved: requested, attempted: requested, executed: null },
    { requested, resolved: requested, attempted: executed, executed },
  ])
  const calls = providerCalls(since)
  assert.equal(calls[0]?.provider, 'gemini')
  const fallback = calls.find(({ provider }) => provider === 'groq')
  assert.equal(fallback?.model, groqModel)
  await verifyChatReadback(agentId, turn, executed)
  t.diagnostic(`Fallback agent=${agentId} assistant=${turn.agentMessage.id} attempted=${geminiModel} executed=${groqModel}`)
})

test('Challenge keeps the resolved tag for its judge after the participant provider reports a model alias', async (t) => {
  const agentId = await createAgent('Runtime Challenge Agent')
  const chosen = ollama(firstTag)
  const created = await json(await app.request(`/api/agents/${agentId}/challenges/runs`, {
    method: 'POST',
    json: { templateId: 'solo_memory_precision', participantIds: [agentId], scenario: 'Review the archive copy before handing it over.' },
  }), 201)
  const runPath = `/api/agents/${agentId}/challenges/runs/${created.run.id}`
  const since = upstream.requests.length
  const result = await json(await app.request(`${runPath}/execute`, {
    method: 'POST', headers: selection(chosen),
  }), 200)
  assert.deepEqual(providerCalls(since).map(call => call.model), [firstTag, firstTag])
  assert.equal(upstream.requests.slice(since).filter(call => call.kind === 'inventory').length, 1)
  assertExecuted(result.execution, { requested: chosen, resolved: chosen })
  assert.deepEqual(result.execution.calls.map(call => call.executed?.model), [challengeServedTag, firstTag])
  const stored = await json(await app.request(runPath), 200)
  const turnEvent = stored.events.find(event => event.kind === 'agent_turn_generated')
  const judgeEvent = stored.events.find(event => event.kind === 'judge_evaluation')
  assert.deepEqual(turnEvent.payload.execution, result.execution.calls[0])
  assert.deepEqual(judgeEvent.payload.execution, result.execution.calls[1])
  t.diagnostic(`Challenge run=${created.run.id} turnEvent=${turnEvent.id} judgeEvent=${judgeEvent.id} calls=2`)
})
