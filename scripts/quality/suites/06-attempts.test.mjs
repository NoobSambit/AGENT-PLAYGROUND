import assert from 'node:assert/strict'
import { requestBudget } from '../../../src/lib/llm/contextBudget.mjs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { startIsolatedApp } from '../fixtures/isolated-app.mjs'
import { createAgent } from '../fixtures/library-lifecycle.mjs'
import { readJson } from '../fixtures/scoped-memory-cohort.mjs'

const cleanup = []
const register = fn => cleanup.push(fn)
let app, fault, calls, hold
const model = 'qwen-fixture'
const dream = {
  title: 'The sealed letter', summary: 'A curator finds a fragile envelope caught in the archive door.',
  scenes: [{ heading: 'Dawn', summary: 'The latch jams.', body: 'Folding the corner would free it, but the ink begins to run.' }],
  symbols: [{ symbol: 'Latch', meaning: 'A decision delayed', evidence: 'The jammed door', emotionalAssociation: 'Fear' }],
  themes: ['Duty'], interpretation: { summary: 'Preservation competes with access.', insights: ['Name the risk before opening.'] },
  emotionalProcessing: 'A pause lets the curator ask for help.',
}
const finding = {
  summary: 'The editor checks the archive before answering and pauses to review uncertain evidence.'.repeat(2),
  evidenceRefs: ['E1'],
  claims: ['strengths','challenges','triggers'].map(category => ({
    claim: 'The editor consults dated sources and documents missing evidence before committing to a decision.',
    evidenceRefs: ['E1'], categories: [category],
  })),
}
const profile = {
  summary: 'The editor checks originals before advising readers and names uncertainty when records are incomplete.',
  claimEvidence: { summary: ['E1'], communicationStyle: ['E1'], motivationalProfile: ['E1'] },
}
const dimensions = ['imageryVividness','symbolicCoherence','psychologicalGrounding','agentSpecificity','narrativeClarity','interpretiveUsefulness',
  'evidenceGrounding','consistency','distinctiveness','communicationUsefulness','rationaleCompleteness']

async function fixture(context) {
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: model }] }))
    let body = ''
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    const index = calls.push(request)
    if (index === fault?.wait) {
      hold.arrived.resolve()
      await hold.resume.promise
    }
    if (index === fault?.timeout) return res.writeHead(504).end('PRIVATE ERROR')
    const system = request.messages[0].content
    const score = fault?.repair && /evaluat/i.test(system) ? 40 : 92
    const response = system.includes('building a dream') ? dream : /evaluat/i.test(system) ? {
      overallScore: score, pass: score > 80, dimensions: Object.fromEntries(dimensions.map(d => [d, { score, rationale: 'Supported by the archive.' }])),
    } : system.includes('Extract structured') ? (fault?.dense ? {
      ...finding, summary: '编辑在提出建议之前会核实档案中的原始资料，遇到记录不完整的情况就会暂停并请同事复核。'.repeat(3),
    } : finding) : request.format ? profile : 'I check the dated originals before answering a reader.'
    const content = index === fault?.malformed ? 'not JSON' : typeof response === 'string' ? response : JSON.stringify(response)
    res.end(JSON.stringify({ model, message: { content }, done: true, done_reason: 'stop' }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  register(() => server.close())
  return startIsolatedApp(register, { LLM_PROVIDER: 'ollama', OLLAMA_MODEL: model,
    OLLAMA_BASE_URL: 'http://127.0.0.1:' + server.address().port, OLLAMA_CONTEXT_LENGTH: String(context) })
}

before(async () => { app = await fixture(8192) })
after(async () => { for (const fn of cleanup.reverse()) await fn() })

async function setup(feature, failure, instance = app) {
  calls = []
  fault = failure
  const agent = await createAgent(instance, feature)
  const { rows: [baseline] } = await instance.db.query('select psychological_profile from agents where id=$1', [agent])
  const path = '/api/agents/' + agent + '/' + feature
  const isDream = feature === 'dream'
  const key = isDream ? 'session' : 'run'
  const request = (suffix, post = false, status = 200) => instance.request(path + suffix,
    post ? { method: 'POST', json: isDream ? { type: 'symbolic' } : {} } : {}).then(r => readJson(r, status))
  const id = (await request(isDream ? '' : '/runs', true, 201))[key].id
  const detail = (isDream ? '/sessions/' : '/runs/') + id
  return {
    agent, id, key, baseline, execute: status => request(detail + (isDream ? '/generate' : '/execute'), true, status),
    read: () => request(detail), workspace: () => request(''), save: status => request(detail + '/save', true, status),
  }
}

async function rejected(feature, failure, stage, reason, instance = app) {
  const api = await setup(feature, failure, instance)
  const result = (await api.execute())[api.key]
  const detail = await api.read()
  const workspace = await api.workspace()
  const current = detail[api.key]
  assert.equal(current.status, 'failed', JSON.stringify([current.latestStage, current.failureReason, calls.length]))
  assert.equal(current.qualityStatus, 'failed')
  assert.equal(current.latestStage, stage, current.failureReason)
  assert.match(current.failureReason, reason)
  assert.ok(current.retryable && current.completedAt && current.attempt.id)
  assert.equal(current.attempt.id, result.attempt.id)
  assert.equal((workspace.recentSessions ?? workspace.recentRuns)[0].status, 'failed')
  assert.ok(detail.pipelineEvents.some(e => e.status === 'failed' && e.stage === stage))
  if (feature === 'dream') await api.save(409)
  else if (stage === 'synthesis') assert.equal(detail.interviewTurns.length, 10)
  const { rows: [state] } = await instance.db.query(`select dream_count, active_dream_impression, psychological_profile,
    (select count(*)::int from library_items where agent_id = agents.id) as items from agents where id=$1`, [api.agent])
  assert.deepEqual(state, { dream_count: 0, active_dream_impression: null, ...api.baseline, items: 0 })
  return current
}

for (const [feature, stages] of Object.entries({
  dream: { draft_dream: 1, evaluate_quality: 2, repair_dream: 3 },
  profile: { social_style: 1, decision_style: 4, stress_conflict: 7, motivation_identity: 10, communication_self_awareness: 13, synthesis: 16, evaluation: 17, repair: 18 },
})) {
  for (const [stage, timeout] of Object.entries(stages)) test(feature + ' timeout at ' + stage, async () => {
    const run = await rejected(feature, { timeout, repair: /repair/.test(stage) }, stage, /timed out/)
    const last = run.attempt.calls.at(-1)
    assert.equal(last.context, 8192)
    assert.equal(calls.at(-1).options.num_ctx, 8192)
    assert.ok(last.input + last.reserve + last.margin <= last.context)
    assert.ok(last.elapsedMs >= 0)
  })
  test(feature + ' malformed generation', () => rejected(feature, { malformed: feature === 'dream' ? 1 : 16 },
    feature === 'dream' ? 'draft_dream' : 'synthesis', /malformed/))

  test(feature + ' reconnect, expire, retry, reject delayed response', async () => {
    const api = await setup(feature, { wait: 1 })
    hold = { arrived: Promise.withResolvers(), resume: Promise.withResolvers() }
    const delayed = api.execute(409)
    try {
      await Promise.race([hold.arrived.promise, delayed.then(() => assert.fail('no provider call'))])
      const old = (await api.read())[api.key]
      await api.execute(409)
      const table = feature === 'dream' ? 'dream_sessions' : 'profile_analysis_runs'
      await app.db.query(`update ${table} set updated_at=date_trunc('milliseconds',now())-interval '1 hour'+interval '123 microseconds' where id=$1`, [api.id])
      assert.equal((await api.read())[api.key].status, 'failed')
      fault = {}
      const ready = (await api.execute())[api.key]
      assert.equal(ready.status, 'ready', JSON.stringify([ready.failureReason, ready.latestStage, ready.validation]))
      assert.notEqual(ready.attempt.id, old.attempt.id)
      assert.equal(ready.qualityStatus, 'passed')
      hold.resume.resolve()
      await delayed
      assert.equal((await api.read())[api.key].attempt.id, ready.attempt.id)
      if (feature === 'dream') {
        await api.save()
        await api.save(409)
        await api.execute(409)
        assert.equal((await api.workspace()).agent.dreamCount, 1)
      } else {
        assert.equal((await api.workspace()).profile.sourceRunId, ready.id)
        assert.ok(ready.evidenceCoverage.pass)
      }
    } finally { hold.resume.resolve(); await delayed }
  })
}

test('4096 capacity refuses synthesis before dispatch after ten turns', async () => {
  const small = await fixture(4096)
  const evaluation = await rejected('profile', {}, 'evaluation', /context/, small)
  assert.equal(calls.length, 16)
  assert.equal(evaluation.attempt.calls.at(-2).stage, 'synthesis')
  const run = await rejected('profile', { dense: true }, 'synthesis', /context/, small)
  const last = run.attempt.calls.at(-1)
  assert.ok(last.input + last.reserve + last.margin > 4096)
  assert.equal(calls.length, 15)
  const large = await rejected('profile', { dense: true, timeout: 16 }, 'synthesis', /timed out/)
  assert.equal(calls.length, 16)
  assert.equal(large.attempt.calls.at(-1).input, last.input)
})

test('profile activation write failure rolls back readiness and retains previous profile', async () => {
  const api = await setup('profile', {})
  await app.db.query(`create function fail_activation() returns trigger language plpgsql as $$
    begin raise exception 'PRIVATE ACTIVATION ERROR'; end $$;
    create trigger fail_activation before update of psychological_profile on agents
    for each row execute function fail_activation()`)
  try {
    const { run } = await api.execute()
    assert.equal(run.status, 'failed')
    assert.equal(run.qualityStatus, 'failed')
    assert.doesNotMatch(run.failureReason, /PRIVATE/)
    assert.equal((await api.read()).run.status, 'failed')
    assert.deepEqual((await app.db.query('select psychological_profile from agents where id=$1', [api.agent])).rows[0], api.baseline)
  } finally {
    await app.db.query('drop trigger fail_activation on agents; drop function fail_activation()')
  }
  assert.equal((await api.execute()).run.status, 'ready')
  assert.equal((await api.workspace()).profile.sourceRunId, api.id)
})

test('legacy failed pending detail and workspace report incomplete evaluation without rewriting history', async () => {
  for (const feature of ['profile', 'dream']) {
    const api = await setup(feature, {})
    const table = feature === 'dream' ? 'dream_sessions' : 'profile_analysis_runs'
    await app.db.query(`update ${table} set status='failed',quality_status='pending',
      payload=payload || '{"status":"failed","qualityStatus":"pending"}'::jsonb where id=$1`, [api.id])
    const detail = (await api.read())[api.key]
    assert.equal(detail.qualityStatus, 'failed')
    assert.match(detail.failureReason, /incomplete/)
    const workspace = await api.workspace()
    assert.equal((workspace.recentRuns ?? workspace.recentSessions)[0].qualityStatus, 'failed')
    assert.equal((await app.db.query(`select quality_status from ${table} where id=$1`, [api.id])).rows[0].quality_status, 'pending')
  }
})

test('archived stock synthesis task 29445 and answer reserve stay within their respective windows', () => {
  // Original rejected prompt count and original num_predict before compaction.
  assert.equal(requestBudget(4096, 5573, 1200).fits, false)
  assert.equal(requestBudget(8192, 5573, 1200).fits, true)
  assert.equal(requestBudget(4096, 2768, 1200).fits, true)
  assert.equal(requestBudget(4096, 2769, 1200).fits, false)
})
