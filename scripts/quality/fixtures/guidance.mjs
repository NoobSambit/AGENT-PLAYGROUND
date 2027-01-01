import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { startIsolatedApp } from './isolated-app.mjs'
import { chat, readJson } from './scoped-memory-cohort.mjs'
import { stockModel } from './stock-ollama.mjs'

const data = JSON.parse(await readFile(new URL('./guidance.json', import.meta.url)))
const dimensions = [
  'imageryVividness','symbolicCoherence','psychologicalGrounding','agentSpecificity','narrativeClarity','interpretiveUsefulness',
  'evidenceGrounding','consistency','distinctiveness','communicationUsefulness','rationaleCompleteness',
  'formatFidelity','originality','voiceConsistency','emotionalCoherence','specificity','readability',
]
const evaluation = {
  overallScore: 92, pass: true, evaluatorSummary: 'Grounded in observable conservation choices.',
  dimensions: Object.fromEntries(dimensions.map(d => [d, { score: 92, rationale: 'Specific and coherent.' }])),
}
const finding = {
  summary: data.profile.summary, evidenceRefs: ['E1'],
  claims: ['strengths','challenges','triggers'].map(category => ({
    claim: data.profile.strengths[0], evidenceRefs: ['E1'], categories: [category],
  })),
}
const synthesis = {
  ...data.profile,
  claimEvidence: { summary: ['E1'], communicationStyle: ['E1'], motivationalProfile: ['E1'],
    strengths: data.profile.strengths.map(claim => ({ claim, evidenceRefs: ['E1'] })) },
}

export async function guidanceFixture(register, upstream) {
  const model = upstream ? stockModel : 'qwen-fixture'
  const requests = []
  let phase
  let forceRevision = false
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: model }] }))
    let body = ''
    for await (const chunk of req) body += chunk
    const call = JSON.parse(body)
    requests.push(call)
    if (upstream && ['chat','creative'].includes(phase)) {
      const reply = await fetch(upstream.baseUrl + req.url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } })
      res.writeHead(reply.status, { 'Content-Type': reply.headers.get('content-type') })
      return res.end(Buffer.from(await reply.arrayBuffer()))
    }
    if (phase === 'fail') return res.writeHead(504).end()
    const system = call.messages[0].content
    const revise = forceRevision && system.includes('strict creative editor')
    if (revise) forceRevision = false
    const probe = call.messages.at(-1).content === data.probe
    const value = phase === 'chat' && probe ? (system.includes('Conflict style: collaborating')
      ? 'Conflict style: collaborating\nEmotional intelligence: 93%' : 'Conflict style: compromising\nEmotional intelligence: 57%')
      : revise ? { ...evaluation, overallScore: 42, pass: false, repairInstructions: ['Revise the ending.'] }
      : phase === 'chat' ? (call.messages.at(-1).content.includes('marker')
        ? "I can't verify the current marker." : 'Glass held in a sealed lead frame.')
      : phase === 'creative' ? (system.includes('strict creative editor') ? evaluation : data.poem)
      : phase === 'dream' ? (system.includes('building a dream') ? data.dream : evaluation)
      : /evaluat/i.test(system) ? evaluation : system.includes('Extract structured') ? finding
      : call.format ? synthesis : 'I ask for a photographed failure on the tagged test strip before changing the repair plan.'
    const content = typeof value === 'string' ? value : JSON.stringify(value)
    const completion = { model, message: { role: 'assistant', content }, done: true, done_reason: 'stop' }
    res.end(JSON.stringify(completion) + '\n')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  register(() => server.close())
  const app = await startIsolatedApp(register, { LLM_PROVIDER: 'ollama', OLLAMA_MODEL: model,
    OLLAMA_BASE_URL: 'http://127.0.0.1:' + server.address().port, OLLAMA_CONTEXT_LENGTH: '8192' })
  return { app, model, requests, forceRevision: () => { forceRevision = true }, setPhase: name => { phase = name } }
}

export function consumer(fixture, id) {
  const { app, model, requests, setPhase } = fixture
  const base = '/api/agents/' + id
  const api = (path, json, status = 200) => app.request(base + path, json ? {
    method: 'POST', json, signal: AbortSignal.timeout(480000),
    headers: { 'x-llm-provider': 'ollama', 'x-llm-model': model },
  } : {}).then(r => readJson(r, status))
  const query = async (sql, ...args) => (await app.db.query(sql, [id, ...args])).rows[0]
  async function ask(prompt) {
    setPhase('chat')
    const start = requests.length
    const { agentMessage: message } = await readJson(await chat(app, model, id, crypto.randomUUID(), prompt))
    const { metadata } = await query('select metadata from messages where agent_id=$1 and id=$2', message.id)
    const blocks = metadata.promptGuidance.flatMap(call => call.blocks)
    assert.deepEqual(metadata.promptGuidance, message.metadata.promptGuidance)
    const system = requests[start].messages[0].content
    for (const block of blocks) assert.ok(system.includes(block.text))
    console.log('Chat', id, message.id, message.content, blocks.map(b => b.runId || b.sourceDreamId))
    return { message, blocks, system, calls: requests.slice(start) }
  }
  async function create(brief) {
    setPhase('creative')
    const path = '/creative/sessions/' + (await api('/creative', brief, 201)).session.id
    const start = requests.length
    await api(path + '/generate', {})
    const { session, artifacts } = await api(path)
    const artifact = artifacts.find(a => a.id === session.finalArtifactId)
    console.log('Creative', session.id, session.status, artifact.id, artifact.content, session.failureReason)
    console.log('Creative grade', session.latestEvaluation.overallScore,
      Object.entries(session.latestEvaluation.dimensions).map(([name, dimension]) => [name, dimension.score]))
    assert.equal(session.status, 'ready')
    for (const request of requests.slice(start)) {
      const prompt = request.messages.map(m => m.content).join('\n')
      if (prompt.includes('strict creative editor')) assert.match(prompt, /integer score from 0 to 100/)
      assert.match(prompt, /poem in stanzas/)
      assert.match(prompt, /80-220 words/)
      assert.doesNotMatch(prompt, /Glass Elevator/)
      assert.equal(request.think, false)
      assert.equal(request.options.num_ctx, 8192)
    }
    for (const call of requests.slice(start).filter(c => c.messages[0].content.includes('writing a creative piece'))) {
      const prompt = call.messages.at(-1).content
      const impression = session.contextPacket.directives.find(b => b.kind === 'impression')
      if (impression) assert.ok(prompt.endsWith(impression.text) && prompt.includes('physical object named in this saved Dream'))
      else assert.ok(!prompt.includes('physical object named in this saved Dream'))
    }
    const wire = requests[start].messages.map(m => m.content).join('\n')
    const draft = artifacts.find(a => a.id === session.draftArtifactId)
    for (const block of draft.promptGuidance) assert.ok(wire.includes(block.text))
    const repair = artifacts.find(a => a.artifactRole === 'repair')
    if (repair) {
      const revision = requests.slice(start).find(c => c.messages.at(-1).content.startsWith('Revise the draft'))
      for (const block of repair.promptGuidance) assert.ok(revision.messages.some(m => m.content.includes(block.text)))
      console.log('Revised', draft.id, draft.content, repair.id)
    }
    const row = await query(`select a.payload from creative_sessions s join creative_artifacts a on a.session_id=s.id
      where s.agent_id=$1 and a.id=$2`, artifact.id)
    assert.deepEqual(row.payload.promptGuidance, artifact.promptGuidance)
    return { path, session, artifact, wire }
  }
  return { api, query, ask, create }
}

async function seed(app, json) {
  return (await readJson(await app.request('/api/agents', { method: 'POST', json }), 201)).data.id
}

export async function rowan(fixture) {
  const id = await seed(fixture.app, data.rowan)
  const { api, query, ask, create } = consumer(fixture, id)
  const before = await ask(data.motif)
  assert.ok(!before.system.includes('Active dream residue'))
  fixture.setPhase('dream')
  const path = '/dream/sessions/' + (await api('/dream', data.dreamInput, 201)).session.id
  const ready = (await api(path + '/generate', {})).session
  assert.equal(ready.status, 'ready', ready.failureReason)
  const dream = ready.finalDreamId
  const state = () => query('select active_dream_impression as impression, emotional_history as events from agents where id=$1')
  const baseline = await state()
  assert.equal(baseline.impression, null)
  await api('/dream/saved/' + dream, undefined, 404)
  await api(path + '/save', {})
  const saved = await state()
  const { impression } = saved
  assert.equal(impression.sourceDreamId, dream)
  assert.equal(Date.parse(impression.expiresAt) - Date.parse(impression.createdAt), 86400000)
  assert.equal(saved.events.length, baseline.events.length + 1)
  assert.equal(saved.events.filter(e => e.linkedActionId === dream).length, 1)
  await api(path + '/save', {}, 409)
  assert.deepEqual(await state(), saved)
  assert.equal((await api(path)).pipelineEvents.filter(e => e.stage === 'saved').length, 1)
  assert.equal((await api('/timeline')).events.filter(e => e.source === 'dreams' && e.sourceId === dream).length, 1)
  assert.equal((await api('/dream')).agent.dreamCount, 1)
  console.log(path, dream, impression, saved.events.at(-1).id)
  const after = await ask(data.motif)
  assert.equal(after.message.metadata.dreamImpression.sourceDreamId, dream)
  assert.ok(after.system.includes(dream) && after.system.includes(impression.guidance))
  const work = await create(data.brief)
  const packet = work.session.contextPacket
  assert.equal(packet.selectedSignals.length, 10)
  assert.ok(!packet.selectedSignals.some(s => s.id.startsWith('dream-impression-')))
  assert.ok(work.wire.includes(impression.guidance) && work.wire.includes('physical object named in this saved Dream'))
  for (const item of [work.session, work.artifact]) {
    assert.ok(item.sourceRefs.some(r => r.id === 'dream-directives-' + dream && r.linkedEntityId === dream))
  }
  assert.match(work.artifact.content, /tissue/i)
  assert.match(work.artifact.content, /pause|safer|safest/i)
  await query("update agents set active_dream_impression=jsonb_set(active_dream_impression,'{expiresAt}',to_jsonb(now()-interval '1 second')) where id=$1")
  const expired = await ask(data.motif)
  assert.ok(!expired.system.includes(dream) && !expired.system.includes(impression.guidance))
  assert.ok(!expired.message.metadata.dreamImpression)
  assert.ok(!(await api('/dream')).activeDreamImpression)
  const postExpiry = await create(data.brief)
  assert.ok(!postExpiry.wire.includes(impression.guidance) && !postExpiry.wire.includes('physical object named in this saved Dream'))
  assert.ok(!postExpiry.artifact.promptGuidance.some(b => b.kind === 'impression'))
  assert.equal((await api('/dream/saved/' + dream)).dream.title, 'The Cobalt Pause')
  assert.ok((await api(work.path)).artifacts.find(a => a.id === work.artifact.id).promptGuidance.some(b => b.kind === 'impression' && b.sourceDreamId === dream))
  assert.equal((await query('select metadata from messages where agent_id=$1 and id=$2', after.message.id)).metadata.dreamImpression.sourceDreamId, dream)
  console.log('Motif equality', before.message.content === after.message.content, 'expired', expired.message.content === after.message.content)
  return { id, dream, after, work }
}

export async function dana(fixture, live = false) {
  const id = await seed(fixture.app, data.dana)
  const { api, query, ask, create } = consumer(fixture, id)
  const brief = { ...data.brief, intent: 'Write a poem about the exact evidence you ask a colleague for before changing a repair plan. Draw on your strongest habit.' }
  await query(`update agents set psychological_profile=jsonb_set(jsonb_set(psychological_profile,
    '{communicationStyle,conflictStyle}','"compromising"'),'{emotionalIntelligence}','0.57') where id=$1`)
  await ask('A colleague disputes your repair plan. What observable check would you ask for first?')
  const before = await ask(data.probe)
  assert.match(before.system, /Conflict style: compromising\nEmotional intelligence: 57%/)
  assert.equal(before.blocks.find(b => b.kind === 'profile').runId, undefined)
  const control = await create(brief)
  assert.ok(!control.wire.includes(data.profile.strengths[0]))
  async function activate(fail = false) {
    fixture.setPhase(fail ? 'fail' : 'profile')
    const path = '/profile/runs/' + (await api('/profile/runs', {}, 201)).run.id
    await api(path + '/execute', {})
    const detail = await api(path)
    const run = detail.run
    console.log('Profile', run.id, run.status, run.qualityStatus, run.failureReason, run.evidenceSignals.length, run.stageFindings.map(f => f.claims.length), run.latestProfile?.summary)
    assert.equal(run.status, fail ? 'failed' : 'ready')
    if (!fail) {
      assert.equal(detail.interviewTurns.length, 10)
      assert.equal(run.qualityStatus, 'passed')
      assert.equal(run.latestProfile.emotionalIntelligence, 0.93)
      assert.equal(run.latestProfile.communicationStyle.conflictStyle, 'collaborating')
    }
    return run.id
  }
  const run = await activate()
  const after = await ask(data.probe)
  assert.match(after.system, /Conflict style: collaborating\nEmotional intelligence: 93%/)
  assert.equal(after.blocks.find(b => b.kind === 'profile').runId, run)
  console.log('Post-activation calls', after.calls.map(c => c.messages.map(m => [m.role, /compromising|emotional intelligence.{0,12}57%/i.test(m.content)])))
  assert.ok(after.calls.every(c => c.messages.every(m => !/compromising|emotional intelligence.{0,12}57%/i.test(m.content))))
  assert.equal((await query('select content from messages where agent_id=$1 and id=$2', before.message.id)).content, before.message.content)
  if (live) {
    assert.match(before.message.content, /compromising/i)
    assert.match(before.message.content, /57%/)
    assert.match(after.message.content, /collaborating/i)
    assert.match(after.message.content, /93%/)
  }
  const work = await create(brief)
  assert.ok(work.wire.includes(data.profile.summary) && work.wire.includes(data.profile.strengths[0]))
  assert.ok(work.session.contextPacket.directives.some(b => b.runId === run && b.text.includes(data.profile.strengths[0])))
  assert.ok(work.artifact.promptGuidance.some(b => b.runId === run && b.text.includes(data.profile.strengths[0])))
  const active = async () => (await api('/profile')).profile.sourceRunId
  assert.equal(await active(), run)
  await activate(true)
  assert.equal(await active(), run)
  const later = await activate()
  assert.notEqual(later, run)
  assert.equal(await active(), later)
  const linked = await query(`select r.id from profile_analysis_runs r join messages m on m.agent_id=r.agent_id
    join creative_artifacts a on a.agent_id=r.agent_id where r.agent_id=$1 and m.id=$2 and a.id=$3
    and m.metadata#>>'{promptGuidance,0,blocks,0,runId}'=r.id and a.payload#>>'{promptGuidance,0,runId}'=r.id`,
    after.message.id, work.artifact.id)
  assert.equal(linked.id, run)
  assert.equal((await api('/profile/runs/' + run)).run.latestProfile.sourceRunId, run)
  assert.equal((await api(work.path)).artifacts.find(a => a.id === work.artifact.id).promptGuidance[0].runId, run)
  return { id, run, work }
}

export async function historical(fixture) {
  const id = await seed(fixture.app, data.rowan)
  const { api, query, ask, create } = consumer(fixture, id)
  fixture.setPhase('dream')
  const path = '/dream/sessions/' + (await api('/dream', data.dreamInput, 201)).session.id
  const dream = (await api(path + '/generate', {})).session.finalDreamId
  await api(path + '/save', {})
  await query("update agents set active_dream_impression=jsonb_set(active_dream_impression,'{expiresAt}',to_jsonb(now()-interval '1 second')) where id=$1")
  fixture.forceRevision()
  const work = await create(data.brief)
  const { artifacts } = await api(work.path)
  const draft = artifacts.find(a => a.artifactRole === 'draft')
  const repair = artifacts.find(a => a.artifactRole === 'repair')
  assert.ok(draft.promptGuidance.some(b => b.kind === 'history' && b.sourceDreamId === dream))
  assert.ok(!draft.promptGuidance.some(b => b.kind === 'impression'))
  assert.deepEqual(repair.promptGuidance, work.artifact.promptGuidance)
  assert.equal(repair.sourceRefs.filter(r => !r.id.startsWith('profile-directives-')).length, 6)
  assert.equal(repair.promptGuidance.some(b => b.kind === 'history'), false)
  const published = await api(work.path + '/publish', {})
  const released = published.artifacts.find(a => a.artifactRole === 'published')
  assert.deepEqual(released.promptGuidance, repair.promptGuidance)
  assert.equal(released.sourceArtifactId, work.artifact.id)
  assert.equal(work.artifact.sourceArtifactId, repair.id)
  assert.equal(repair.sourceArtifactId, draft.id)
  const rows = await query('select count(distinct id)::int as versions from creative_artifacts where agent_id=$1 and session_id=$2', work.session.id)
  assert.equal(rows.versions, 4)
  fixture.setPhase('dream')
  const next = '/dream/sessions/' + (await api('/dream', data.dreamInput, 201)).session.id
  await api(next + '/generate', {})
  await api(next + '/save', {})
  const restricted = await ask('Use the Library. What is the current approved marker?')
  assert.deepEqual(restricted.blocks, [])
  assert.equal(restricted.message.metadata.dreamImpression, undefined)
}
