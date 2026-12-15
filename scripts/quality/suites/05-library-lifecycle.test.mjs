import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startIsolatedApp } from '../fixtures/isolated-app.mjs'
import { firstTag, startRuntimeProvider } from '../fixtures/runtime-provider.mjs'
import { readJson } from '../fixtures/scoped-memory-cohort.mjs'
import {
  abstention, action, ask, context, createAgent, createMarker, createUnrelated, detail, library, markerQuery, unrelatedReply,
} from '../fixtures/library-lifecycle.mjs'

const cleanup = []
const register = close => cleanup.push(close)
let app
let provider

before(async () => {
  provider = await startRuntimeProvider(register)
  app = await startIsolatedApp(register, {
    LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: provider.baseUrl, OLLAMA_MODEL: firstTag,
  })
})
after(async () => {
  for (const close of cleanup.reverse()) await close()
})

function ref({ item, sources: [source] }) {
  return { itemId: item.id, sourceRefId: source.id, sourceId: source.sourceId }
}

function modelAnswer(fixture) {
  return JSON.stringify({ ...ref(fixture), claim: fixture.item.claim })
}

function respond(reply) {
  provider.ollama.respond = (call) => ({
    content: call.prompt.includes('You are an emotion appraisal helper.') ? '{"events":[]}'
      : typeof reply === 'function' ? reply(call) : reply,
  })
}

function generationSince(index) {
  return provider.requests.slice(index).filter(({ kind, prompt }) =>
    kind === 'generation' && !prompt.includes('You are an emotion appraisal helper.'))
}

function assertSupplied(call, fixture) {
  assert.equal(call.think, false)
  for (const [key, value] of Object.entries(ref(fixture))) assert.ok(call.messages[0].content.includes(`${key}: ${value}`), key)
  assert.ok(call.messages[0].content.includes(fixture.item.claim))
  assert.ok(call.messages[0].content.includes(fixture.sources[0].evidenceSummary))
  assert.deepEqual(call.messages.map(({ role }) => role), ['system', 'user'])
}

async function askAbstention(agent, key, fixture, stale = false) {
  const since = provider.requests.length
  const turn = await ask(app, firstTag, agent, key)
  assert.equal(turn.agentMessage.content, abstention)
  assert.equal(turn.agentMessage.metadata.libraryAnswerStatus, 'abstained')
  assert.deepEqual(turn.agentMessage.metadata.libraryContextItemIds, [])
  assert.deepEqual(turn.agentMessage.metadata.libraryCitations, [])
  assert.deepEqual(turn.agentMessage.metadata.libraryPromptSources, [{ stage: 'generation', sources: [] }])
  assert.ok(!turn.changedDomains.includes('library'))
  const [call, ...extra] = generationSince(since)
  assert.equal(extra.length, 0)
  assert.deepEqual(call.messages.slice(1), [{ role: 'user', content: markerQuery }])
  for (const value of [fixture.marker, ...Object.values(ref(fixture))]) assert.ok(!call.prompt.includes(value))
  if (stale) {
    const transcript = await readJson(await app.request(`/api/messages?agentId=${agent}`))
    assert.ok(transcript.data.some(message => message.type === 'agent' && message.content.includes(fixture.marker)))
  }
  return turn
}

async function usageRows(itemId) {
  const { rows } = await app.db.query(`
    SELECT i.usage_count, i.status, u.id AS usage_id, u.consumer_source_id, u.agent_id,
           u.payload, m.content, s.source_id AS joined_source_id
    FROM library_items i
    LEFT JOIN library_item_usage_events u ON u.item_id = i.id
    LEFT JOIN messages m ON m.id = u.consumer_source_id AND m.agent_id = u.agent_id
    LEFT JOIN library_item_sources s ON s.id = u.payload->>'sourceRefId' AND s.item_id = i.id
    WHERE i.id = $1 ORDER BY u.used_at
  `, [itemId])
  return rows
}

async function assertCitation(turn, fixture, agent, stages) {
  const { agentMessage } = turn
  assert.equal(agentMessage.content, fixture.item.claim)
  assert.ok(agentMessage.content.includes(fixture.marker))
  assert.equal(agentMessage.metadata.libraryAnswerStatus, 'supported')
  assert.deepEqual(agentMessage.metadata.libraryContextItemIds, [fixture.item.id])
  assert.deepEqual(agentMessage.metadata.libraryCitations, [ref(fixture)])
  assert.deepEqual(agentMessage.metadata.libraryPromptSources, stages.map(stage => ({ stage, sources: [ref(fixture)] })))
  assert.ok(turn.changedDomains.includes('library'))
  const [used, ...extra] = await usageRows(fixture.item.id)
  assert.equal(extra.length, 0)
  assert.equal(used.usage_count, 1)
  assert.equal(used.consumer_source_id, agentMessage.id)
  assert.equal(used.agent_id, agent)
  assert.equal(used.content, agentMessage.content)
  assert.equal(used.joined_source_id, fixture.sources[0].sourceId)
  assert.deepEqual(used.payload, { ...ref(fixture), kind: 'citation' })
  return used
}

const timeline = async (agent) => (await readJson(await app.request(`/api/agents/${agent}/timeline?types=knowledge&limit=100`))).events

test('Private review → owner citation → retirement preserves exactly one historical usage', async t => {
  const owner = await createAgent(app, 'owner')
  const other = await createAgent(app, 'related viewer')
  const otherFresh = await createAgent(app, 'fresh viewer')
  const fixture = await createMarker(app, owner, [other])
  const { item, sources: [source] } = fixture
  const unrelated = await createUnrelated(app, other)
  assert.equal(unrelated.confidence, 0.85)
  assert.equal(fixture.promptEligible, false)
  assert.equal(item.qualityStatus, 'pending')
  assert.deepEqual((await context(app, owner)).itemIds, [])
  assert.equal((await context(app, owner, '')).itemIds[0], unrelated.id, 'unscoped browse still sorts by confidence')
  respond(unrelatedReply)
  const review = await askAbstention(owner, 'review', fixture)

  const acceptance = (await action(app, owner, item.id, 'accept')).item
  assert.equal(acceptance.item.status, 'validated')
  assert.ok(acceptance.item.acceptedAt)
  assert.equal(acceptance.item.qualityStatus, 'pending')
  assert.equal(acceptance.promptEligible, true)
  const acceptanceEvent = (await timeline(owner)).find(event => event.title === 'Library item accepted')
  assert.equal(acceptanceEvent.qualityStatus, 'pending')
  assert.equal(acceptanceEvent.detail.humanAcceptance, true)
  assert.equal(acceptanceEvent.detail.promptEligible, true)
  assert.equal(acceptanceEvent.sourceRefs[0].id, source.sourceId)
  assert.ok(acceptanceEvent.sourceRefs[0].href.endsWith(`#library-source-${source.id}`))
  assert.deepEqual((await context(app, owner)).itemIds, [item.id])
  assert.deepEqual((await context(app, owner, markerQuery, { maxChars: 200 })).itemIds, [], 'a cut item is never represented as supplied')
  assert.deepEqual((await context(app, other)).itemIds, [])
  await library(app, other, `/items/${item.id}`, undefined, 404)

  const since = provider.requests.length
  respond(modelAnswer(fixture))
  const supported = await ask(app, firstTag, owner, 'supported')
  const [call, ...extra] = generationSince(since)
  assert.equal(extra.length, 0)
  assertSupplied(call, fixture)
  const used = await assertCitation(supported, fixture, owner, ['generation'])
  respond(unrelatedReply)
  const foreign = await askAbstention(other, 'foreign', fixture)

  const retired = (await action(app, owner, item.id, 'retire')).item
  assert.equal(retired.item.status, 'retired')
  assert.equal(retired.promptEligible, false)
  assert.equal(retired.usageEvents[0].id, used.usage_id)
  assert.deepEqual((await context(app, owner)).itemIds, [])
  const exposed = await askAbstention(owner, 'exposed-retired', fixture, true)
  const fresh = await askAbstention(otherFresh, 'fresh-retired', fixture)
  assert.deepEqual(await usageRows(item.id), [{ ...used, status: 'retired' }])
  assert.equal((await detail(app, other, unrelated.id)).item.usageCount, 0)
  t.diagnostic(JSON.stringify({
    item: item.id, source: ref(fixture), acceptedEvent: acceptanceEvent.id, usage: used.usage_id,
    review: review.agentMessage.id, supported: supported.agentMessage.id, foreign: foreign.agentMessage.id,
    exposed: exposed.agentMessage.id, fresh: fresh.agentMessage.id, unrelated: unrelated.id,
  }))
})

test('An invented source from the summarizer is repaired with exact IDs and the same claim', async t => {
  const owner = await createAgent(app, 'tool repair')
  const fixture = await createMarker(app, owner)
  await action(app, owner, fixture.item.id, 'accept')
  const wrongSource = JSON.stringify({ ...ref(fixture), sourceId: 'different-source-id', claim: fixture.item.claim })
  respond(call => call.prompt.includes('Rewrite one assistant reply') ? modelAnswer(fixture) : wrongSource)
  const since = provider.requests.length
  const turn = await ask(app, firstTag, owner, 'tool-repair', `Summarize the approved handoff. ${markerQuery}`)
  const calls = generationSince(since)
  assert.equal(calls.length, 2)
  assert.match(calls[0].messages[0].content, /helpful summarizer/)
  assert.match(calls[1].messages[0].content, /Rewrite one assistant reply/)
  for (const call of calls) {
    assertSupplied(call, fixture)
    assert.ok(!call.prompt.includes('different-source-id'), 'rejected draft stays out of repair')
  }
  assert.deepEqual(turn.agentMessage.metadata.toolsUsed, ['summarizer'])
  assert.equal(turn.agentMessage.metadata.responseQuality.repaired, true)
  const used = await assertCitation(turn, fixture, owner, ['tool', 'repair'])
  t.diagnostic(JSON.stringify({ assistant: turn.agentMessage.id, usage: used.usage_id, ...ref(fixture), stages: ['tool', 'repair'] }))
})

test('A disputed or rejected claim and an empty packet cannot establish current approval', async () => {
  const empty = await createAgent(app, 'empty')
  const owner = await createAgent(app, 'dispute')
  const fixture = await createMarker(app, owner)
  await action(app, owner, fixture.item.id, 'accept')
  await action(app, owner, fixture.item.id, 'dispute')
  respond(unrelatedReply)
  await askAbstention(owner, 'disputed', fixture)
  await askAbstention(empty, 'empty', fixture)
  const rejected = await createAgent(app, 'reject')
  const rejectedItem = await createMarker(app, rejected)
  await action(app, rejected, rejectedItem.item.id, 'reject')
  await askAbstention(rejected, 'rejected', rejectedItem)
  assert.equal((await usageRows(fixture.item.id))[0].usage_count, 0)
  assert.equal((await detail(app, owner, fixture.item.id)).promptEligible, false)
})

test('A complete answer with no matching exact claim abstains after one repair', async () => {
  const owner = await createAgent(app, 'fabricated claim')
  const fixture = await createMarker(app, owner)
  await action(app, owner, fixture.item.id, 'accept')
  respond(JSON.stringify({ ...ref(fixture), claim: unrelatedReply }))
  const turn = await ask(app, firstTag, owner, 'fabricated-claim')
  assert.equal(turn.agentMessage.content, abstention)
  assert.equal(turn.agentMessage.metadata.responseQuality.repairCount, 1)
  assert.deepEqual(turn.agentMessage.metadata.libraryPromptSources.map(({ stage }) => stage), ['generation', 'repair'])
  assert.deepEqual(turn.agentMessage.metadata.libraryCitations, [])
  assert.equal((await usageRows(fixture.item.id))[0].usage_count, 0)
})

test('Retirement during generation wins before citation and usage commit', async () => {
  const owner = await createAgent(app, 'retirement race')
  const fixture = await createMarker(app, owner)
  await action(app, owner, fixture.item.id, 'accept')
  respond(modelAnswer(fixture))
  const hold = provider.holdNext(firstTag)
  const turn = ask(app, firstTag, owner, 'retirement-race')
  try {
    const [call] = await hold.started
    assertSupplied(call, fixture)
    await action(app, owner, fixture.item.id, 'retire')
    hold.release()
    const { agentMessage } = await turn
    assert.equal(agentMessage.content, abstention)
    assert.deepEqual(agentMessage.metadata.libraryCitations, [])
    assert.deepEqual(agentMessage.metadata.libraryPromptSources, [{ stage: 'generation', sources: [ref(fixture)] }])
    assert.equal((await usageRows(fixture.item.id))[0].usage_count, 0)
  } finally {
    hold.release()
    await turn.catch(() => {})
  }
})

test('Network broadcast and endorsement remain visible while a same-project claim without the marker stays out', async t => {
  const owner = await createAgent(app, 'broadcaster')
  const peer = await createAgent(app, 'endorser')
  const fixture = await createMarker(app, owner)
  await action(app, owner, fixture.item.id, 'accept')
  const { item: { item: network } } = await library(app, owner, '/items', {
    title: 'Copper Finch fictional rollback threshold',
    claim: 'The example rollback threshold is two missed large-print pickups in one evening.',
    body: 'Synthetic audit observation for the Collective workflow.',
    category: 'lesson', status: 'validated', scope: 'network', visibility: 'network',
    tags: ['Copper Finch', 'large print'],
  }, 201)
  const collective = (json, status = 200) => app.request('/api/collective-intelligence', { method: 'POST', json })
    .then(response => readJson(response, status))
  await collective({ action: 'broadcast', agentId: owner, knowledgeId: fixture.item.id }, 409)
  const { broadcast } = await collective({ action: 'broadcast', agentId: owner, knowledgeId: network.id })
  const { knowledge } = await collective({ action: 'validate', agentId: peer, knowledgeId: network.id, verdict: 'support' })
  assert.equal(knowledge.endorsements.length, 2)
  assert.equal(knowledge.confidence, 0.9)
  const collectiveView = await readJson(await app.request(`/api/collective-intelligence?agentId=${peer}&query=Copper%20Finch`))
  assert.equal(collectiveView.relevantKnowledge[0].id, network.id)
  assert.ok(collectiveView.consensus.length)
  const events = await timeline(owner)
  const event = events.find(({ sourceId }) => sourceId === broadcast.id)
  assert.equal(event.relatedRefs[0].id, network.id)
  assert.ok(event.relatedRefs[0].href.endsWith(`libraryItem=${network.id}`))
  assert.ok(events.some(({ title, relatedRefs }) => title === 'Library item endorsed' && relatedRefs[0].id === network.id))
  respond(unrelatedReply)
  const foreign = await askAbstention(peer, 'after-broadcast', fixture)
  assert.equal((await detail(app, peer, network.id)).item.usageCount, 0)
  t.diagnostic(JSON.stringify({ network: network.id, broadcast: broadcast.id, timeline: event.id, foreign: foreign.agentMessage.id }))
})
