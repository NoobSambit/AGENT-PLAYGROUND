import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { startIsolatedApp } from '../fixtures/isolated-app.mjs'
import {
  chatReply, firstTag, geminiModel, groqModel, startRuntimeProvider,
} from '../fixtures/runtime-provider.mjs'

const ollama = { provider: 'ollama', model: firstTag }
const selection = ({ provider, model }) => ({ 'x-llm-provider': provider, 'x-llm-model': model })
const repairInstruction = 'Rewrite one assistant reply'
const defaultPrompt = 'Is the archive copy ready for review?'
const validatorPrompt = 'Validate the archive revision named fixture-validator-boundary.'
const validatorMessage = 'Fixture validator fault must never reach Chat readback.'
const markerFinal = 'Bluebell ledger'
const repairedReply = `${markerFinal} is ready for review. Send the working copy to the desk clerk before tonight so there is time to flag factual errors. Ask the clerk to mark the entries whose dates need a second look. Share the marked archive copy tomorrow morning with the date slips still in place.`
const effectTables = [
  'memories', 'memory_graphs', 'agent_personality_events', 'learning_patterns', 'learning_goals',
  'learning_adaptations', 'learning_events', 'learning_observations', 'skill_progressions',
  'library_items', 'library_item_usage_events',
]
const stock = JSON.parse(await readFile(new URL('../fixtures/december-2026-audit.json', import.meta.url), 'utf8'))
const stockReplies = {
  'a-1-user': 'Copper Finch is counting inventory as capacity. Verify which tablets work and assign a clerk to handle breakdowns before the 19:30 desk close.',
  'a-2-user': 'Copper Finch has 12 working tablets. The earlier count of 18 refers to the pre-repair inventory.',
  'a-3-user': 'Under the hypothetical, capacity rises to 40 tablets but the desk closes at 18:00. The real plan still uses 12 working tablets and a 19:30 close.',
  'a-4-user': '- Copper Finch has 12 working tablets.\n- The staffed desk closes at 19:30.\n- Check that large-print materials are available at the desk.',
  'b-1-user': 'Cedar Kite has five loaners and one clerk handling failures. The staffed desk closes at 20:15.',
  'b-2-user': 'The clerk should label the failed loaner, offer one of the five devices if available, and log the breakdown before the 20:15 desk close.',
  'c-1-user': 'Two of 16 patrons needed help in this Lantern Index group. Log the step where each person needed assistance.',
  'c-2-user': 'Two of 16 patrons needed help in this group. The observation can identify a step to watch in the next group and cannot establish the rate for all patrons.',
}
const cleanup = []
let app
let upstream

async function injectValidatorFault(project) {
  // Exercise the service catch with a validator that throws only inside the copied app.
  const path = join(project, 'src/lib/services/outputQuality/chatTurnQuality.ts')
  const source = await readFile(path, 'utf8')
  const declaration = 'function validateChatResponse(prompt: string, response: string) {'
  assert.equal(source.split(declaration).length, 2, 'fixture targets exactly one Chat validator')
  const fault = `  if (prompt === ${JSON.stringify(validatorPrompt)}) throw new Error(${JSON.stringify(validatorMessage)})`
  await writeFile(path, source.replace(declaration, `${declaration}\n${fault}`))
}

before(async () => {
  const registerCleanup = (close) => cleanup.push(close)
  upstream = await startRuntimeProvider(registerCleanup)
  const preload = fileURLToPath(new URL('../fixtures/runtime-provider.mjs', import.meta.url))
  app = await startIsolatedApp(registerCleanup, {
    AGENT_PLAYGROUND_QUALITY_PROVIDER_FIXTURE_URL: upstream.baseUrl,
    NODE_OPTIONS: `--import=${JSON.stringify(preload)}`,
    LLM_PROVIDER: 'ollama',
    OLLAMA_BASE_URL: upstream.baseUrl,
    OLLAMA_MODEL: firstTag,
    GOOGLE_AI_API_KEY: 'fixture-gemini-key',
    GOOGLE_AI_MODEL: geminiModel,
    GROQ_API_KEY: 'fixture-groq-key',
    GROQ_MODEL: groqModel,
  }, injectValidatorFault)
})

after(async () => {
  const errors = []
  for (const close of cleanup.reverse()) {
    try { await close() } catch (error) { errors.push(error) }
  }
  if (errors.length) throw new AggregateError(errors, 'Could not clean up the Chat admission fixture')
})

async function readJson(response, expectedStatus) {
  const raw = await response.text()
  if (expectedStatus !== undefined) {
    assert.equal(response.status, expectedStatus, `${new URL(response.url).pathname}: ${raw.slice(0, 1300)}`)
  }
  assert.match(response.headers.get('content-type') ?? '', /application\/json/)
  return JSON.parse(raw)
}

async function createAgent(name) {
  const { data } = await readJson(await app.request('/api/agents', {
    method: 'POST',
    json: { name, persona: 'I keep archives and field notes useful.', goals: ['Keep a reliable archive'] },
  }), 201)
  assert.ok(data.id)
  return data.id
}

function chat(agentId, turnId, { prompt = defaultPrompt, headers = selection(ollama), conversationHistory, signal } = {}) {
  return app.request(`/api/agents/${agentId}/chat`, {
    method: 'POST', headers, json: { prompt, turnId, conversationHistory }, ...(signal ? { signal } : {}),
  })
}

function providerCalls(since) {
  return upstream.requests.slice(since).filter(({ kind }) => kind === 'generation')
}

function repairCalls(calls) {
  return calls.filter(({ prompt }) => prompt?.includes(repairInstruction))
}

async function transcript(agentId) {
  const { data } = await readJson(await app.request(`/api/messages?agentId=${agentId}`), 200)
  return data
}

async function snapshot(agentId) {
  const { rows: [agent] } = await app.db.query('SELECT to_jsonb(a) AS row FROM agents a WHERE id = $1', [agentId])
  const state = { agent: agent.row }
  for (const table of ['messages', ...effectTables]) {
    const { rows } = await app.db.query(
      `SELECT to_jsonb(t) AS row FROM ${table} t WHERE agent_id = $1 ORDER BY to_jsonb(t)::text`, [agentId],
    )
    state[table] = rows.map(({ row }) => row)
  }
  return state
}

async function timeline(agentId) {
  const { events, coverage } = await readJson(await app.request(`/api/agents/${agentId}/timeline?limit=100`), 200)
  assert.deepEqual(coverage.filter(({ status }) => status === 'degraded'), [])
  return events
}

function exclude(value, ...fragments) {
  const output = typeof value === 'string' ? value : JSON.stringify(value)
  for (const fragment of fragments) assert.ok(!output.includes(fragment), `unexpected fixture fragment: ${fragment}`)
}

async function verifyRejection({ agentId, turnId, prompt, expected, baseline, beforeTimeline, response, fragments = [] }) {
  const result = await readJson(response, expected.status)
  assert.equal(result.success, false)
  assert.equal(result.turnId, turnId)
  assert.equal(result.code, expected.code)
  assert.equal(result.retryable, true)
  assert.equal(result.stage, expected.stage)
  assert.equal(result.repairCount, expected.stage === 'repair' ? 1 : 0)
  assert.ok(result.error)
  assert.equal(result.agentMessage, undefined)
  exclude(result, ...fragments)

  const current = await snapshot(agentId)
  for (const table of ['agent', ...effectTables]) assert.deepEqual(current[table], baseline[table], table)
  const newRows = current.messages.filter(({ id }) => !baseline.messages.some((row) => row.id === id))
  assert.deepEqual(current.messages.filter(({ id }) => id !== newRows[0]?.id), baseline.messages)
  assert.equal(newRows.length, 1)
  const [user] = newRows
  assert.equal(user.type, 'user')
  assert.equal(user.content, prompt)
  assert.equal(user.metadata.chatTurn.id, turnId)
  assert.equal(user.metadata.chatTurn.status, 'failed')
  assert.equal(user.metadata.chatTurn.code, expected.code)
  assert.equal(user.metadata.chatTurn.stage, result.stage)
  assert.equal(user.metadata.chatTurn.retryable, true)
  assert.equal(user.metadata.chatTurn.repairCount, result.repairCount)
  assert.equal(user.id, result.userMessage.id)
  exclude(user, ...fragments)

  const readback = await transcript(agentId)
  const recovered = readback.filter(({ metadata }) => metadata?.chatTurn?.id === turnId)
  assert.deepEqual(recovered.map(({ id, type, content, metadata }) => ({ id, type, content, metadata })), [{
    id: user.id, type: 'user', content: prompt, metadata: user.metadata,
  }])

  const events = await timeline(agentId)
  assert.deepEqual(events.filter(({ type }) => type !== 'conversation'), beforeTimeline.filter(({ type }) => type !== 'conversation'))
  const conversation = events.find(({ evidenceRefs }) => evidenceRefs.includes(user.id))
  assert.equal(conversation?.type, 'conversation')
  const earlierConversation = beforeTimeline.find(({ id }) => id === conversation.id)
  assert.equal(conversation.detail.userTurns, (earlierConversation?.detail.userTurns ?? 0) + 1)
  assert.equal(conversation.detail.agentTurns, earlierConversation?.detail.agentTurns ?? 0)
  exclude(events, ...fragments)
  return result
}

async function verifySuccess(agentId, turnId, result, expectedReply, executed = ollama) {
  assert.equal(result.success, true)
  assert.equal(result.turnId, turnId)
  assert.equal(result.provider, executed.provider)
  assert.equal(result.model, executed.model)
  assert.deepEqual(result.execution.executed, executed)
  assert.equal(result.agentMessage.content, expectedReply)
  assert.equal(result.agentMessage.metadata.responseQuality.validation.pass, true)
  assert.deepEqual(result.agentMessage.metadata.responseQuality.finality, { status: 'complete', finishReason: 'stop' })
  const messages = (await transcript(agentId)).filter(({ metadata }) => metadata?.chatTurn?.id === turnId)
  assert.deepEqual(messages.map(({ id, type, metadata }) => [id, type, metadata.chatTurn.status]).sort(), [
    [result.userMessage.id, 'user', 'completed'], [result.agentMessage.id, 'agent', 'completed'],
  ].sort())
  const assistant = messages.find(({ type }) => type === 'agent')
  assert.equal(assistant.content, expectedReply)
  assert.deepEqual(assistant.metadata.execution, result.execution)
  const { rows } = await app.db.query('SELECT content, metadata FROM messages WHERE id = $1', [assistant.id])
  assert.deepEqual(rows, [{ content: expectedReply, metadata: assistant.metadata }])
}

function assertOneContribution(baseline, current, turn) {
  assert.equal(current.agent.total_interactions, baseline.agent.total_interactions + 1)
  assert.equal(current.messages.length, baseline.messages.length + 2)
  const episodes = current.memories.filter(({ type, linked_message_ids: ids }) =>
    type === 'conversation_episode' && ids.includes(turn.agentMessage.id))
  assert.equal(episodes.length, 1)
  assert.ok(episodes[0].linked_message_ids.includes(turn.userMessage.id))
  assert.ok(episodes[0].content.endsWith(`Assistant: ${turn.agentMessage.content}`))
  return episodes[0]
}

const rejections = [
  { label: 'provider outage', id: 'outage', status: 503, stage: 'preflight', code: 'OLLAMA_UNREACHABLE', calls: 0 },
  { label: 'advertised model load failure', id: 'unloadable', status: 502, stage: 'generation', code: 'OLLAMA_MODEL_LOAD_FAILED', calls: 1 },
  {
    label: 'reasoning-only provider field', id: 'thinking', status: 502, stage: 'repair', code: 'LLM_FINAL_ANSWER_REASONING',
    calls: 2, draft: { content: '', thinking: 'fixture-private-thinking-content' }, fragments: ['fixture-private-thinking-content'],
  },
  {
    label: 'scratch heading in final content', id: 'heading', status: 502, stage: 'repair', code: 'LLM_FINAL_ANSWER_REASONING', calls: 2,
    draft: { content: '## Thinking Process\nfixture-private-heading-content' }, fragments: ['fixture-private-heading-content'],
  },
  {
    label: 'length-limited final content', id: 'truncated', status: 502, stage: 'repair', code: 'LLM_FINAL_ANSWER_TRUNCATED', calls: 2,
    draft: { content: 'This partial thought ends with fixture-private-truncated-content', finishReason: 'length' },
    fragments: ['fixture-private-truncated-content'],
  },
  {
    label: 'validator exception', id: 'validator', status: 502, stage: 'validation', code: 'CHAT_VALIDATOR_ERROR', prompt: validatorPrompt, calls: 1,
    draft: { content: 'This literal fixture-validator-candidate must stay out of readback.' },
    fragments: [validatorMessage, 'fixture-validator-candidate'],
  },
  {
    label: 'malformed repair', id: 'malformed-repair', status: 502, stage: 'repair', code: 'LLM_FINAL_ANSWER_INVALID', calls: 2,
    draft: { content: '<think>fixture-original-scratch</think>' }, repair: { content: '{"bad":"fixture-malformed-repair"}' },
    fragments: ['fixture-original-scratch', 'fixture-malformed-repair'],
  },
]

for (const { label, id, calls, prompt = defaultPrompt, draft, repair, fragments = [], ...expected } of rejections) {
  test(`Chat retains a single failed user turn after ${label}`, async (t) => {
    const agentId = await createAgent(`Chat admission ${label}`)
    const baseline = await snapshot(agentId)
    const beforeTimeline = await timeline(agentId)
    const turnId = `admission-${id}`
    upstream.inventory.offline = id === 'outage'
    if (id === 'unloadable') upstream.unloadable.add(firstTag)
    upstream.ollama.respond = (call) => repair && call.prompt.includes(repairInstruction) ? repair : draft
    const since = upstream.requests.length
    try {
      const response = await chat(agentId, turnId, { prompt })
      const result = await verifyRejection({ agentId, turnId, prompt, expected, baseline, beforeTimeline, response, fragments })
      const generated = providerCalls(since)
      assert.equal(generated.length, calls)
      assert.ok(generated.every(({ think }) => think === false), 'guarded Ollama calls disable thinking')
      assert.equal(repairCalls(generated).length, calls === 2 ? 1 : 0)
      for (const { prompt: repairPrompt } of repairCalls(generated)) exclude(repairPrompt, ...fragments)
      if (id === 'outage') assert.deepEqual(result.execution, { requested: ollama, resolved: null, executed: null, calls: [] })
      if (id === 'unloadable') {
        assert.equal(result.execution.executed, null)
        assert.deepEqual(result.execution.calls, [{ requested: ollama, resolved: ollama, attempted: ollama, executed: null }])
      }
      t.diagnostic(`${expected.status}/${expected.code} user=${result.userMessage.id} agent=${agentId} calls=${calls}`)
    } finally {
      upstream.ollama.respond = undefined
      upstream.inventory.offline = false
      upstream.unloadable.delete(firstTag)
    }
  })
}

const creativeDraft = {
  title: 'The Bluebell Ledger',
  summary: 'An archivist trusts a desk clerk to mark a working copy before closing.',
  content: [
    'The Bluebell ledger lay open on the desk when the rain began. In the margin beside the last entry, a clerk had drawn a box around a date that nobody could read. Water ticked against the windows as the archivist brought the working copy over. She set it beside the ledger and pointed to the box.',
    'The clerk read the page aloud, marking each uncertain word with a slip of paper. By closing, the copy held three narrow slips. The archivist left them in place. In the morning the next clerk could see what needed checking before anyone filed the book.',
  ].join('\n\n'),
  themes: ['trust', 'accuracy'],
  inspiration: 'The desk clerk can flag factual errors in the working archive.',
}
const dimensions = ['formatFidelity', 'originality', 'voiceConsistency', 'emotionalCoherence', 'specificity', 'readability']
const creativeEvaluation = {
  pass: true,
  overallScore: 94,
  dimensions: Object.fromEntries(dimensions.map((name) => [name, { score: 94, rationale: 'The marked ledger anchors the story.' }])),
  strengths: ['Shows the clerk flagging uncertain entries.'],
  weaknesses: [],
  repairInstructions: [],
  evaluatorSummary: 'The story follows the archive brief with a visible decision at closing.',
}

async function seedLegacy(agentId, scratch, summary) {
  const content = `Thinking Process:\n${scratch}`
  const { data: message } = await readJson(await app.request('/api/messages', {
    method: 'POST', json: { agentId, type: 'agent', content, metadata: { langchain: true } },
  }), 201)
  const memoryId = `fixture-memory-${agentId}`
  await app.db.query(`INSERT INTO memories
    (id, agent_id, type, content, summary, importance, context, origin, linked_message_ids, evidence_refs, timestamp)
    VALUES ($1, $2, 'conversation_episode', $3, $3, 9, 'Regular conversation', 'conversation', ARRAY[$4], ARRAY[$4], now())`,
  [memoryId, agentId, summary, message.id])
  return { message, memoryId, content }
}

test('Only the accepted repair feeds memory, response appraisal, and future Chat and Creative calls', async (t) => {
  const agentId = await createAgent('Chat Repair and Continuity')
  const scratch = 'violet-scratch-706'
  const legacyScratch = 'legacy-hidden-draft-826'
  const legacySummary = 'legacy-derived-memory-927'
  const failedScratch = 'rejected-chat-draft-332'
  const { message: legacy, memoryId, content: legacyContent } = await seedLegacy(agentId, legacyScratch, legacySummary)
  const rejectionBaseline = await snapshot(agentId)
  const rejectionTimeline = await timeline(agentId)
  upstream.ollama.respond = () => ({ content: `Thinking Process:\n${failedScratch}` })
  try {
    const rejected = await chat(agentId, 'admission-continuity-failure')
    await verifyRejection({
      agentId, turnId: 'admission-continuity-failure', prompt: defaultPrompt, response: rejected,
      expected: { status: 502, stage: 'repair', code: 'LLM_FINAL_ANSWER_REASONING' }, baseline: rejectionBaseline,
      beforeTimeline: rejectionTimeline, fragments: [failedScratch],
    })

    const baseline = await snapshot(agentId)
    const since = upstream.requests.length
    upstream.ollama.respond = ({ prompt }) => {
      if (prompt.includes(repairInstruction)) return { content: repairedReply }
      if (prompt.includes('You are an emotion appraisal helper.')) return { content: '{"adjustments":[]}' }
      return { content: `Thinking Process:\n${scratch}` }
    }
    const turnId = 'admission-repair'
    const prompt = 'Archive review.'
    const result = await readJson(await chat(agentId, turnId, { prompt }), 200)
    await verifySuccess(agentId, turnId, result, repairedReply)
    assert.equal(result.agentMessage.metadata.responseQuality.repairCount, 1)
    assert.equal(result.agentMessage.metadata.responseQuality.repaired, true)
    const calls = providerCalls(since)
    const repairs = repairCalls(calls)
    assert.equal(repairs.length, 1)
    assert.ok(repairs[0].prompt.includes(prompt))
    assert.equal(repairs[0].think, false)
    assert.equal(result.execution.calls.length, calls.length)
    exclude(result, scratch, failedScratch, legacyScratch, legacySummary)
    exclude(calls.map(({ prompt: providerPrompt }) => providerPrompt), scratch, failedScratch, legacyScratch, legacySummary)

    const current = await snapshot(agentId)
    const episode = assertOneContribution(baseline, current, result)
    const responseEvents = current.agent.emotional_history.filter(({ source }) => source === 'agent_response')
    assert.ok(responseEvents.some(({ context }) => context?.includes(markerFinal)), 'response appraisal receives repaired final text')
    const memories = current.memories.filter(({ id }) => id !== memoryId)
    exclude({ memories, responseEvents, events: await timeline(agentId) }, scratch, failedScratch, legacyScratch, legacySummary)

    upstream.ollama.respond = undefined
    const nextSince = upstream.requests.length
    const nextTurnId = 'admission-continuity-next'
    const next = await readJson(await chat(agentId, nextTurnId, {
      prompt: 'What is ready for review?',
      conversationHistory: [{ role: 'assistant', content: legacyContent }],
    }), 200)
    await verifySuccess(agentId, nextTurnId, next, chatReply(firstTag))
    const nextPrompts = providerCalls(nextSince).map(({ prompt }) => prompt)
    assert.ok(nextPrompts.some((prompt) => prompt.includes(markerFinal)), 'next real Chat prompt includes the accepted repair')
    exclude(nextPrompts, scratch, failedScratch, legacyScratch, legacySummary)

    const { session } = await readJson(await app.request(`/api/agents/${agentId}/creative`, {
      method: 'POST',
      json: { format: 'story', intent: 'Write a short scene about an archive copy before closing.', audience: 'archive volunteers', tone: 'intimate', length: 'short' },
    }), 201)
    const creativeSince = upstream.requests.length
    upstream.ollama.respond = ({ prompt }) => ({
      content: JSON.stringify(prompt.includes('You are a strict creative editor.') ? creativeEvaluation : creativeDraft),
    })
    const detail = await readJson(await app.request(`/api/agents/${agentId}/creative/sessions/${session.id}/generate`, {
      method: 'POST', headers: selection(ollama),
    }), 200)
    const creativePrompts = providerCalls(creativeSince).map(({ prompt }) => prompt)
    const draftPrompt = creativePrompts.find((prompt) => prompt.includes('Selected context signals:'))
    assert.ok(draftPrompt?.includes(markerFinal), 'Creative includes the clean source in its actual draft prompt')
    exclude(creativePrompts, scratch, failedScratch, legacyScratch, legacySummary)
    assert.ok(detail.artifacts.some(({ title }) => title === creativeDraft.title))
    const auditTrail = await transcript(agentId)
    const archived = auditTrail.find(({ id }) => id === legacy.id)
    assert.equal(archived.metadata.chatOutputWithheld, true)
    exclude(archived, legacyScratch)
    const auditRows = await snapshot(agentId)
    assert.ok(auditRows.messages.some(({ id, content }) => id === legacy.id && content === legacyContent))
    assert.ok(auditRows.memories.some(({ id, summary }) => id === memoryId && summary === legacySummary))
    t.diagnostic(`Repair user=${result.userMessage.id} assistant=${result.agentMessage.id} episode=${episode.id} creative=${session.id}`)
  } finally {
    upstream.ollama.respond = undefined
  }
})

test('A real Gemini quota fallback admits the complete Groq answer and retains both receipts', async (t) => {
  const agentId = await createAgent('Admission Hosted Fallback')
  const baseline = await snapshot(agentId)
  const turnId = 'admission-quota-fallback'
  const requested = { provider: 'gemini', model: geminiModel }
  const executed = { provider: 'groq', model: groqModel }
  const since = upstream.requests.length
  const result = await readJson(await chat(agentId, turnId, { headers: selection(requested) }), 200)
  await verifySuccess(agentId, turnId, result, chatReply(groqModel), executed)
  assert.deepEqual(result.execution.calls.slice(0, 2), [
    { requested, resolved: requested, attempted: requested, executed: null },
    { requested, resolved: requested, attempted: executed, executed },
  ])
  assert.equal(providerCalls(since)[0]?.provider, 'gemini')
  assert.ok(providerCalls(since).some(({ provider, model }) => provider === 'groq' && model === groqModel))
  assertOneContribution(baseline, await snapshot(agentId), result)
  t.diagnostic(`Fallback agent=${agentId} assistant=${result.agentMessage.id} attempted=${geminiModel} executed=${groqModel}`)
})

for (const clipped of [false, true]) {
  test(`Chat admits ${clipped ? 'a real direct answer after clipped tool output' : 'a complete answer from the summarizer tool'}`, async () => {
    const agentId = await createAgent(`Admission ${clipped ? 'Tool Recovery' : 'Summarizer'}`)
    const baseline = await snapshot(agentId)
    const turnId = `admission-tool-${clipped ? 'recovery' : 'complete'}`
    const prompt = 'Summarize this: An archive copy reached the desk at noon, and the clerk found a missing label.'
    const content = 'The archive copy arrived at noon. The desk clerk found one missing label.'
    const scratch = 'fixture-tool-private-scratch'
    const summaryCall = ({ prompt }) => prompt.includes('You are a helpful summarizer.')
    upstream.ollama.respond = (call) => {
      if (summaryCall(call) && clipped) return { content: `The archive ${scratch}`, finishReason: 'length' }
      return { content, thinking: scratch }
    }
    try {
      const since = upstream.requests.length
      const result = await readJson(await chat(agentId, turnId, { prompt }), 200)
      await verifySuccess(agentId, turnId, result, content)
      assert.ok(result.toolsUsed.includes(clipped ? 'error_fallback' : 'summarizer'))
      const calls = providerCalls(since)
      assert.equal(calls.filter(summaryCall).length, 1)
      if (clipped) assert.ok(calls.some(({ messages }) => messages.at(-1).content === prompt))
      exclude(result, scratch)
      exclude(calls.map(({ prompt: input }) => input), scratch)
      exclude(assertOneContribution(baseline, await snapshot(agentId), result), scratch)
    } finally {
      upstream.ollama.respond = undefined
    }
  })
}

function streamChat(agentId) {
  return app.request('/api/llm', {
    method: 'POST', headers: selection(ollama),
    json: { prompt: defaultPrompt, agentPersona: 'I keep archives useful.', agentId, enableStreaming: true },
  })
}

async function readEvents(response) {
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
  const raw = await response.text()
  const events = raw.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)))
  assert.equal(events.filter(({ done }) => done).length, 1, 'SSE terminates exactly once')
  assert.equal(events.at(-1).done, true)
  return { events, raw }
}

for (const scoped of [true, false]) {
  test(`${scoped ? 'Agent-scoped' : 'Unscoped'} SSE emits only a completed answer or a terminal error`, async (t) => {
    const agentId = scoped ? await createAgent('Admission SSE Agent') : undefined
    const baseline = agentId && await snapshot(agentId)
    const scratch = 'fixture-stream-private-scratch'
    const hold = upstream.holdNext(firstTag)
    let terminalReceived = false
    upstream.ollama.respond = ({ prompt }) => prompt.includes(repairInstruction)
      ? { content: repairedReply }
      : { content: `Thinking Process:\n${scratch}` }
    const since = upstream.requests.length
    const pending = streamChat(agentId).then(readEvents).then((result) => {
      terminalReceived = true
      return result
    })
    try {
      await Promise.race([hold.started, pending.then(() => { throw new Error('SSE ended before entering the upstream fixture') })])
      assert.equal(terminalReceived, false)
      hold.release()
      const { events, raw } = await pending
      exclude(raw, scratch, 'Thinking Process')
      const emittedText = events.map(({ content }) => content ?? '').join('')
      const terminal = events.at(-1)
      assert.equal(emittedText, repairedReply)
      assert.deepEqual(terminal.execution.executed, ollama)
      assert.equal(terminal.error, undefined)
      assert.equal(repairCalls(providerCalls(since)).length, 1)
      assert.ok(providerCalls(since).every(({ think }) => think === false))

      upstream.ollama.respond = () => ({ content: `Unfinished ${scratch}`, finishReason: 'length' })
      const blocked = await readEvents(await streamChat(agentId))
      exclude(blocked.raw, scratch)
      assert.ok(blocked.events.every(({ content }) => !content))
      assert.equal(blocked.events.at(-1).code, 'LLM_FINAL_ANSWER_TRUNCATED')
      if (agentId) assert.deepEqual(await snapshot(agentId), baseline)
      t.diagnostic(`SSE scope=${scoped ? 'agent' : 'unscoped'} repairedText=1 terminalRejection=${blocked.events.at(-1).code}`)
    } finally {
      hold.release()
      await pending.catch(() => {})
      upstream.ollama.respond = undefined
    }
  })
}

async function seedLibrary(agentId) {
  const marker = 'Archival vellum protocol'
  const result = await readJson(await app.request(`/api/agents/${agentId}/library/items`, {
    method: 'POST', json: {
      title: marker,
      claim: 'Keep archival vellum flat in a lined box.',
      body: 'Keep archival vellum flat in a lined box to limit curling at the corners. Review the box before shelving.',
      category: 'strategy', status: 'validated', visibility: 'private', tags: ['archival', 'vellum', 'protocol'],
    },
  }), 201)
  return { marker, itemId: result.item.item.id }
}

async function waitForCommittedReply(agentId, turnId) {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    const { rows: [reply] } = await app.db.query(`SELECT id, metadata FROM messages
      WHERE agent_id = $1 AND type = 'agent' AND metadata->'chatTurn'->>'id' = $2
        AND metadata->'chatTurn'->>'status' = 'completed'`, [agentId, turnId])
    if (reply) return reply
    await delay(50)
  }
  throw new Error('The original turn did not commit after its HTTP connection closed')
}

test('Concurrent duplicate Chat and replay after a lost response apply one set of effects', async (t) => {
  const agentId = await createAgent('Admission Concurrent Chat')
  const { marker, itemId } = await seedLibrary(agentId)
  const prompt = 'Recommend a plan using the archival vellum protocol.'
  const turnId = 'admission-concurrent'
  const baseline = await snapshot(agentId)
  const hold = upstream.holdNext(firstTag)
  const since = upstream.requests.length
  const disconnect = new AbortController()
  const first = chat(agentId, turnId, { prompt, signal: disconnect.signal })
  try {
    await Promise.race([hold.started, first.then(() => { throw new Error('Chat ended before entering the upstream fixture') })])
    const duplicate = await readJson(await chat(agentId, turnId, { prompt }), 409)
    assert.equal(duplicate.code, 'CHAT_TURN_IN_PROGRESS')
    assert.equal(duplicate.turnId, turnId)
    const pending = (await transcript(agentId)).filter(({ metadata }) => metadata?.chatTurn?.id === turnId)
    assert.equal(pending.length, 1)
    assert.equal(pending[0].type, 'user')
    assert.equal(pending[0].metadata.chatTurn.status, 'pending')
    assert.equal(providerCalls(since).length, 1)

    disconnect.abort()
    await assert.rejects(first, { name: 'AbortError' })
    hold.release()
    const committed = await waitForCommittedReply(agentId, turnId)
    const accepted = await snapshot(agentId)
    const beforeReplay = upstream.requests.length
    const firstTimeline = await timeline(agentId)
    const recovered = await readJson(await chat(agentId, turnId, { prompt }), 200)
    await verifySuccess(agentId, turnId, recovered, chatReply(firstTag))
    assert.deepEqual(await snapshot(agentId), accepted)
    assert.deepEqual(await timeline(agentId), firstTimeline)
    assert.deepEqual(upstream.requests.slice(beforeReplay), [], 'replay performs zero inventory or generation calls')
    assert.equal(pending[0].id, recovered.userMessage.id)
    assert.equal(committed.id, recovered.agentMessage.id)
    assert.deepEqual(committed.metadata.execution, recovered.execution)
    const episode = assertOneContribution(baseline, accepted, recovered)
    assert.ok(firstTimeline.some(({ type, evidenceRefs, detail }) =>
      type === 'conversation' && evidenceRefs.includes(recovered.agentMessage.id) && detail.agentTurns === 1))
    assert.ok(providerCalls(since).some(({ prompt }) => prompt.includes(marker)))
    assert.equal(accepted.library_items.find(({ id }) => id === itemId).usage_count, 1)
    assert.deepEqual(accepted.library_item_usage_events.map(({ item_id, consumer_source_id }) => [item_id, consumer_source_id]),
      [[itemId, recovered.agentMessage.id]])
    assert.equal(accepted.library_item_usage_events[0].payload.kind, 'supplied_context')
    assert.ok(accepted.library_item_usage_events[0].payload.sourceRefId)
    t.diagnostic(`Duplicate→409, connection closed, replay=${recovered.agentMessage.id} episode=${episode.id} usage=1`)
  } finally {
    disconnect.abort()
    hold.release()
    await first.catch(() => {})
  }
})

test('Late PostgreSQL commit fault rolls back assistant and effects before the same turn recovers', async (t) => {
  const agentId = await createAgent('Admission PostgreSQL Rollback')
  const { marker, itemId } = await seedLibrary(agentId)
  const prompt = 'Recommend a plan using the archival vellum protocol.'
  const turnId = 'admission-postgres-recovery'
  const baseline = await snapshot(agentId)
  const beforeTimeline = await timeline(agentId)
  await app.db.query(`
    CREATE FUNCTION reject_fixture_interaction() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Fixture late write failure';
    END $$;
    CREATE TRIGGER reject_fixture_interaction
    BEFORE UPDATE OF total_interactions ON agents FOR EACH ROW
    WHEN (NEW.total_interactions > OLD.total_interactions)
    EXECUTE FUNCTION reject_fixture_interaction();
  `)
  let failed
  const since = upstream.requests.length
  try {
    failed = await verifyRejection({ agentId, turnId, prompt, baseline, beforeTimeline,
      response: await chat(agentId, turnId, { prompt }), expected: { status: 503, stage: 'commit', code: 'CHAT_COMMIT_FAILED' },
      fragments: ['Fixture late write failure', chatReply(firstTag)],
    })
    assert.ok(providerCalls(since).some(({ prompt }) => prompt.includes(marker)), 'the rolled-back call had Library context')
    assert.equal(failed.execution.executed, null)
    assert.ok(failed.execution.calls.some(({ executed }) => executed?.model === ollama.model))
  } finally {
    await app.db.query('DROP TRIGGER reject_fixture_interaction ON agents; DROP FUNCTION reject_fixture_interaction()')
  }

  const recovered = await readJson(await chat(agentId, turnId, { prompt }), 200)
  await verifySuccess(agentId, turnId, recovered, chatReply(firstTag))
  assert.equal(recovered.userMessage.id, failed.userMessage.id)
  const current = await snapshot(agentId)
  assertOneContribution(baseline, current, recovered)
  assert.equal(current.library_items.find(({ id }) => id === itemId).usage_count, 1)
  assert.equal(current.library_item_usage_events.length, 1)
  t.diagnostic(`Rollback user=${failed.userMessage.id} recovered assistant=${recovered.agentMessage.id} usage=1`)
})

test('Eight stock-shaped Chat inputs return complete on-brief controlled responses', async (t) => {
  const prompts = stock.messages.filter(({ type }) => type === 'user')
  const agents = new Map()
  const persisted = []
  assert.equal(prompts.length, 8)
  try {
    for (const { id, agentId: cohort, content: prompt } of prompts) {
      if (!agents.has(cohort)) agents.set(cohort, await createAgent(`Stock Chat ${cohort}`))
      const agentId = agents.get(cohort)
      const content = stockReplies[id]
      assert.ok(content, `fixture has a direct response for ${id}`)
      upstream.ollama.respond = ({ prompt: input }) => input.includes('You are an emotion appraisal helper.')
        ? { content: '{"adjustments":[]}' }
        : { content }
      const turnId = `admission-stock-${id}`
      const since = upstream.requests.length
      const result = await readJson(await chat(agentId, turnId, { prompt }), 200)
      await verifySuccess(agentId, turnId, result, content)
      assert.equal(result.agentMessage.metadata.responseQuality.repairCount, 0)
      const calls = providerCalls(since)
      assert.ok(calls.some(({ messages }) => messages?.some(({ role, content }) => role === 'user' && content === prompt)))
      assert.equal(repairCalls(calls).length, 0)
      exclude(result, 'Thinking Process', '<think>')
      if (id === 'a-4-user') {
        const bullets = result.agentMessage.content.split('\n')
        assert.equal(bullets.length, 3)
        assert.ok(bullets.every((line) => line.startsWith('- ')))
        assert.match(bullets[0], /12 working tablets/)
        assert.match(bullets[1], /19:30/)
        assert.match(bullets[2], /large-print/)
      }
      persisted.push(result.agentMessage.id)
    }
  } finally {
    upstream.ollama.respond = undefined
  }
  assert.equal(new Set(persisted).size, 8)
  t.diagnostic(`Controlled stock Chat attempted=${prompts.length} evaluated=${persisted.length} skipped=0; complete=8`)
})
