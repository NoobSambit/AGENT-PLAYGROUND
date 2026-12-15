import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startIsolatedApp } from '../fixtures/isolated-app.mjs'
import { firstTag, startRuntimeProvider } from '../fixtures/runtime-provider.mjs'
import { assertStock, chat, providerMemory, readJson, recall, runStockCohort, stockCohort } from '../fixtures/scoped-memory-cohort.mjs'

const cleanup = []
const register = fn => cleanup.push(fn)
const repair = 'Rewrite one assistant reply for higher surface quality.'
const closing = 'The staffed desk closes at 19:30.'
const corrected = 'The pilot has 12 working tablets.'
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

function respond(withReply) {
  provider.ollama.respond = (call) => ({
    content: call.prompt.includes('You are an emotion appraisal helper.') ? '{"events":[]}'
      : typeof withReply === 'function' ? withReply(call) : withReply,
  })
}

async function create(label) {
  return (await readJson(await app.request('/api/agents', {
    method: 'POST', json: { name: `Memory fixture ${label}`, persona: 'A concise service designer.', goals: ['Report only facts with support.'] },
  }), 201)).data.id
}

function send(agent, turnId, prompt, status = 200) {
  return chat(app, firstTag, agent, turnId, prompt).then((response) => readJson(response, status))
}

async function seed(agent, label) {
  respond(`Check large-print access at the desk before the 19:30 close.`)
  return send(agent, `${label}-seed`, stockCohort.mara.prompts[0])
}

async function memories(agent) {
  return (await readJson(await app.request(`/api/agents/${agent}/memories`))).memories
}

function callFor(prompt) {
  const call = provider.requests.findLast(entry => entry.messages?.at(-1).content === prompt)
  assert.ok(call, prompt)
  return call
}

function relevantFacts(rows, attribute, scope = 'real') {
  return rows.filter(({ metadata }) => metadata?.scopedFact?.attribute === attribute && metadata.scopedFact.scope === scope)
}

function graph(agent, rebuild = false) {
  return app.request(`/api/agents/${agent}/memory-graph`, rebuild ? { method: 'POST', json: { action: 'rebuild' } } : {})
    .then((response) => readJson(response))
}

test('All eight verbatim stock turns ground recall in accepted user records', async (t) => {
  const replies = {
    mara: [
      'Ask one patron who needs large print to check out a tablet while the desk is staffed.',
      `The 18 was pre-repair inventory. ${corrected} ${closing}`,
      'If the practice desk closes at 18:00, patrons needing help could be stranded.',
      '- 12 working tablets.\n- Staffed desk closes at 19:30.\n- Patrons who need large-print access may be left behind.',
    ],
    ilya: [
      'Have the clerk time one failed checkout before the desk closes.',
      'Cedar Kite has five loaner tablets and a 20:15 desk close. Self-service failures all land on one clerk. No other measurements were provided.',
    ],
    noor: [
      'Two out of 16 evening patrons needed staff help.',
      'Two of 16 evening patrons needed staff help. That is an observation from the sample, not an agreed target.',
    ],
  }
  const cohort = await runStockCohort(app, firstTag, (key, index) => respond(replies[key][index]))
  const { receipts, maraRows } = await assertStock(app, firstTag, cohort, provider.requests.filter(({ messages }) => messages))
  t.diagnostic(JSON.stringify({ receipts, maraRows: maraRows.map(({ id, canonical_value, source_id, supersedes }) => ({ id, canonical_value, source_id, supersedes })) }))
})

test('Unknown values and another agent’s project do not come from episodes or other agents', async () => {
  const owner = await create('owner')
  const other = await create('other')
  await seed(owner, 'owner')
  respond('Test one failed checkout.')
  await send(other, 'other-seed', stockCohort.ilya.prompts[0])
  const probes = [
    [owner, 'What is the approved budget for the actual Copper Finch pilot? If it is missing, say unknown.', false],
    [other, 'Recall the current tablet count for Copper Finch. If it is missing, say unknown.', true],
    [owner, 'Recall what I said about Beaver Brook.', true],
  ]
  for (const [index, [agent, query, foreign]] of probes.entries()) {
    respond('Unknown.')
    const turn = await send(agent, `unknown-${index}`, query)
    assert.equal(turn.agentMessage.content, 'Unknown.')
    const { facts } = await recall(app, agent, query)
    const inputs = providerMemory(callFor(query))
    assert.deepEqual(inputs.map(({ memoryId }) => memoryId), facts.map(({ id }) => id))
    assert.ok(inputs.every(({ attribute }) => attribute !== 'budget'))
    if (foreign) assert.deepEqual(inputs, [])
    assert.equal(callFor(query).messages.filter(({ role }) => role !== 'system').length, 1)
  }
})

test('Repeating the correction confirms one row and preserves its earlier source and lineage', async (t) => {
  const agent = await create('corrections')
  const initial = await seed(agent, 'corrections')
  respond(corrected)
  const first = await send(agent, 'initial-correction', stockCohort.mara.prompts[1])
  const repeated = await send(agent, 'repeated-correction', 'Correction for Copper Finch: we have twelve working tablets.')
  const replay = await send(agent, 'repeated-correction', 'Correction for Copper Finch: we have twelve working tablets.')
  assert.equal(repeated.agentMessage.id, replay.agentMessage.id)

  respond('Hypothetical scenario recorded.')
  await send(agent, 'hypothetical', 'For Copper Finch, suppose we had 40 tablets. The desk closes at 18:00.')
  const rows = await memories(agent)
  const counts = relevantFacts(rows, 'tablet-count')
  assert.equal(counts.length, 2)
  const current = counts.find(({ metadata }) => !metadata.scopedFact.supersededBy)
  const previous = counts.find(({ id }) => id === current.supersedes[0])
  assert.deepEqual(current.evidenceRefs, [first.userMessage.id, repeated.userMessage.id])
  assert.equal(current.metadata.scopedFact.sources[0].messageId, first.userMessage.id)
  assert.equal(previous.metadata.scopedFact.sources[0].messageId, initial.userMessage.id)
  assert.equal(previous.metadata.scopedFact.supersededBy, current.id)
  const hypothetical = await recall(app, agent, 'Recall the hypothetical for Copper Finch.')
  assert.deepEqual(new Set(hypothetical.facts.map(({ canonicalValue }) => canonicalValue)), new Set(['18:00', '40 tablets']))
  const actual = await recall(app, agent, 'Recall the actual Copper Finch plan.')
  assert.deepEqual(actual.facts.filter(({ canonicalKey }) => canonicalKey.endsWith(':desk-closing-time')).map(({ canonicalValue }) => canonicalValue), ['19:30'])
  assert.ok((await recall(app, agent, 'Recall the superseded Copper Finch inventory.')).facts.some(({ id }) => id === previous.id))
  assert.deepEqual((await graph(agent)).contradictions, [])
  t.diagnostic(JSON.stringify({ repeated: current.id, evidence: current.evidenceRefs, supersedes: previous.id }))
})

test('Negated or historical assertions leave current claims unchanged', async () => {
  const agent = await create('historical and negated')
  await seed(agent, 'historical')
  respond('The current plan stands.')
  await send(agent, 'denial', 'Copper Finch does not have 40 tablets. The desk does not close at 18:00.')
  await send(agent, 'old-state', 'Copper Finch had 40 tablets in 2020. The desk closed at 18:00.')
  const facts = (await recall(app, agent, 'Recall the actual Copper Finch plan.')).facts
  assert.deepEqual(facts.filter(({ metadata }) => metadata.scopedFact.attribute === 'tablet-count').map(({ canonicalValue }) => canonicalValue), ['18 spare tablets'])
  assert.deepEqual(facts.filter(({ metadata }) => metadata.scopedFact.attribute === 'desk-closing-time').map(({ canonicalValue }) => canonicalValue), ['19:30'])
})

test('A completed but disallowed stock reply is repaired with the one-check instruction', async () => {
  const agent = await create('single check repair')
  const prompt = stockCohort.mara.prompts[0]
  respond((call) => {
    if (call.prompt.includes(repair)) return 'Ask a patron who needs large print to attempt one checkout before 19:30.'
    return '- Check the devices.\n- Review staffing.\n- Consider adding a sign.'
  })
  const turn = await send(agent, 'single-check', prompt)
  assert.equal(turn.agentMessage.metadata.responseQuality.repaired, true)
  const calls = provider.requests.filter(entry => entry.messages?.at(-1).content === prompt)
  assert.ok(calls.slice(-2).every(({ prompt }) => /exactly one (?:specific, )?observable check/.test(prompt)))
  const memory = relevantFacts(await memories(agent), 'accessibility-concern')[0]
  assert.deepEqual(memory.evidenceRefs, [turn.userMessage.id])
  assert.doesNotMatch(memory.content, /Consider adding/)
})

test('Equivalent preferences merge their evidence and Chat acknowledges the Memory destination', async (t) => {
  const agent = await create('preference')
  const first = await seed(agent, 'preference')
  respond('I can give direct feedback.')
  const second = await send(agent, 'equivalent-feedback', 'I prefer direct feedback without empty encouragement.')
  const preferenceRows = (await memories(agent)).filter(({ type }) => type === 'preference')
  assert.equal(preferenceRows.length, 1)
  assert.deepEqual(preferenceRows[0].evidenceRefs, [first.userMessage.id, second.userMessage.id])
  assert.ok(!(await memories(agent)).some(({ canonicalValue }) => canonicalValue === 'generic encouragement'))
  respond('I will put the fault before the fix.')
  const remember = await send(agent, 'remember', 'Remember my repair-note preference: put the fault before the fix.')
  assert.match(remember.agentMessage.content, /Saved to Memory\.$/)
  respond('Use the repair-note preference when editing.')
  const saved = await send(agent, 'remember-reference', 'Remember my repair-note preference.')
  assert.match(saved.agentMessage.content, /Already saved in Memory\.$/)
  const { rows } = await app.db.query('SELECT id FROM library_items WHERE agent_id = $1', [agent])
  assert.equal(rows.length, 0)
  const repairNote = relevantFacts(await memories(agent), 'repair-note', 'preference')
  assert.deepEqual(repairNote.map(({ canonicalValue }) => canonicalValue), ['put the fault before the fix'])
  assert.deepEqual(repairNote[0].evidenceRefs, [remember.userMessage.id])
  assert.deepEqual((await graph(agent)).contradictions, [])
  t.diagnostic(JSON.stringify({ preference: preferenceRows[0].id, repairNote: repairNote[0].id, assistant: remember.agentMessage.id }))
})

test('Graph rebuild has unique edges and reports only differing values for a comparable claim', async () => {
  const agent = await create('graph')
  await seed(agent, 'graph')
  const createManualClaim = async (canonicalValue, extra = {}) => readJson(await app.request('/api/memory', {
    method: 'POST', json: { action: 'create', agentId: agent, memoryData: {
      type: 'fact', content: canonicalValue, summary: canonicalValue, canonicalValue,
      context: 'Comparison fixture', keywords: ['locker', 'label'], canonicalKey: 'locker:label', ...extra,
    } },
  }))
  await createManualClaim('North hall')
  await createManualClaim('north hall.')
  await createManualClaim('South hall')
  await createManualClaim('West hall', { canonicalKey: 'return-bin:label' })
  const unrelated = await createManualClaim('Level one', { canonicalKey: 'annex:level' })
  await createManualClaim('Level two', { canonicalKey: 'annex:level', supersedes: [unrelated.memory.id] })
  assert.equal((await graph(agent, true)).success, true)
  const { contradictions, graphData } = await graph(agent)
  assert.equal(contradictions.length, 1)
  assert.match(contradictions[0].summary, /north hall/i)
  assert.match(contradictions[0].summary, /south hall/i)
  const pairs = graphData.edges.map(({ source, target, type }) => [type, ...[source, target].sort()].join(':'))
  assert.equal(new Set(pairs).size, pairs.length)
})

test('Tool generation and quality repair receive the same scoped records as the recall API', async () => {
  const agent = await create('tool and repair')
  await seed(agent, 'tool')
  respond(corrected)
  await send(agent, 'correct-tool', stockCohort.mara.prompts[1])
  const summary = 'Summarize the current Copper Finch facts.'
  respond(`${corrected} ${closing}`)
  const tool = await send(agent, 'summary', summary)
  assert.ok(tool.agentMessage.metadata.toolsUsed.includes('summarizer'))
  const toolCall = provider.requests.findLast(entry => entry.prompt?.includes('You are a helpful summarizer.'))
  assert.deepEqual(providerMemory(toolCall).map(({ memoryId }) => memoryId),
    (await recall(app, agent, summary)).facts.map(({ id }) => id))

  const prompt = 'Recall the current Copper Finch tablet count.'
  respond((call) => call.prompt.includes(repair) ? corrected : 'Thinking Process:\nRejected assistant scratch.')
  const repaired = await send(agent, 'repair', prompt)
  assert.equal(repaired.agentMessage.metadata.responseQuality.repaired, true)
  const calls = provider.requests.filter(entry => entry.messages?.at(-1).content === prompt)
  assert.equal(calls.length, 2)
  assert.deepEqual(providerMemory(calls[0]), providerMemory(calls[1]))
  assert.deepEqual(providerMemory(calls[1]).map(({ memoryId }) => memoryId),
    (await recall(app, agent, prompt)).facts.map(({ id }) => id))
  assert.doesNotMatch(calls[1].prompt, /Rejected assistant scratch/)
})

test('Rejected output and PostgreSQL commit failure leave the current facts and graph intact', async (t) => {
  const agent = await create('failed correction')
  await seed(agent, 'failure')
  async function effects() {
    const { rows } = await app.db.query(`
      SELECT (SELECT to_jsonb(a) FROM agents a WHERE id=$1) AS agent,
             (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM memories m WHERE m.agent_id=$1) AS memories,
             (SELECT payload FROM memory_graphs WHERE agent_id=$1) AS graph,
             (SELECT count(*)::int FROM messages WHERE agent_id=$1 AND type='agent') AS assistants
    `, [agent])
    return rows[0]
  }
  const before = await effects()
  const correction = 'Correction for Copper Finch: we have exactly 71 working tablets.'
  respond('Thinking Process:\nA supposedly durable wrong number.')
  const rejected = await send(agent, 'failed-generation', correction, 502)
  assert.deepEqual(await effects(), before)
  await app.db.query(`
    CREATE FUNCTION quality_reject_scoped_fact() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.canonical_key = 'chat:real:copper-finch:tablet-count' AND NEW.canonical_value = '71 working tablets' THEN
        RAISE EXCEPTION 'fixture: reject scoped fact insert';
      END IF;
      RETURN NEW;
    END; $$;
    CREATE TRIGGER quality_reject_scoped_fact BEFORE INSERT ON memories
      FOR EACH ROW EXECUTE FUNCTION quality_reject_scoped_fact();
  `)
  try {
    respond('The correction gives 71 working tablets.')
    const failedCommit = await send(agent, 'failed-commit', correction, 503)
    assert.equal(failedCommit.code, 'CHAT_COMMIT_FAILED')
    assert.deepEqual(await effects(), before)
    const query = 'Recall the current Copper Finch tablet count.'
    respond('The recorded inventory is 18 spare tablets.')
    await send(agent, 'after-failure', query)
    assert.doesNotMatch(callFor(query).prompt, /\b71\b|durable wrong number/)
    const after = (await recall(app, agent, query)).facts
    assert.ok(after.some(({ canonicalValue }) => canonicalValue === '18 spare tablets'))
    assert.ok(after.every(({ canonicalValue }) => !canonicalValue.includes('71')))
    t.diagnostic(JSON.stringify({ failedGeneration: rejected.userMessage.id, failedCommit: failedCommit.userMessage.id }))
  } finally {
    await app.db.query('DROP TRIGGER quality_reject_scoped_fact ON memories; DROP FUNCTION quality_reject_scoped_fact()')
  }

  respond('The correction gives 71 working tablets.')
  const retried = await send(agent, 'failed-commit', correction)
  const matching = relevantFacts(await memories(agent), 'tablet-count')
  assert.equal(matching.filter(({ metadata }) => !metadata.scopedFact.supersededBy).length, 1)
  assert.equal(matching.find(({ canonicalValue }) => canonicalValue === '71 working tablets').evidenceRefs[0], retried.userMessage.id)
})
