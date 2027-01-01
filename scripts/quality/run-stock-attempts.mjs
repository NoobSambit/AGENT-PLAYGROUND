import { mkdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { startIsolatedApp } from './fixtures/isolated-app.mjs'
import { startStockOllama, stockModel as model } from './fixtures/stock-ollama.mjs'
import { consumer } from './fixtures/guidance.mjs'
import assert from 'node:assert/strict'

const cleanup = []
const register = fn => cleanup.push(fn)
const context = '8192'
await mkdir('tmp/output-quality-fixes', { recursive: true })
try {
  const upstream = await startStockOllama(register, { logPath: 'tmp/output-quality-fixes/06-ollama.log', context })
  const app = await startIsolatedApp(register, { LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: upstream.baseUrl, OLLAMA_MODEL: model, OLLAMA_CONTEXT_LENGTH: context })
  const agent = (await (await app.request('/api/agents', { method: 'POST', json: {
    name: 'Dana Reed', persona: 'A meticulous stained glass conservator who documents cracks before touching a panel. Balances impatient clients with the duty to protect fragile lead frames. Teaches apprentices to pause and consult colleagues under pressure.',
    goals: ['Preserve historic glass', 'Teach safe repairs', 'Explain delays honestly'],
  } })).json()).data.id
  console.log(agent, upstream.version, model, context)
  const features = process.argv.slice(2).filter(name => name !== '--guidance')
  assert.ok(features.length && features.every(name => ['dream', 'profile', 'creative'].includes(name)))
  for (const feature of features) {
    const env = { ...process.env }
    for (const [key, value] of Object.entries({ BASE_URL: app.baseUrl, PROVIDER: 'ollama', MODEL: model })) env[feature.toUpperCase() + '_EVAL_' + key] = value
    const child = spawn('npm', ['run', feature + ':evaluate'], { env, stdio: 'inherit' })
    const [code] = await once(child, 'exit')
    if (feature === 'creative') {
      const { rows } = await app.db.query('select id,status,quality_status,final_artifact_id from creative_sessions where agent_id=$1', [agent])
      console.log(rows)
      assert.equal(code, 0)
      assert.equal(rows.length, 4)
      assert.equal(rows.filter(row => row.status === 'published').length, 1)
      for (const row of rows) {
        const path = '/api/agents/' + agent + '/creative/sessions/' + row.id
        const { session, artifacts } = await (await app.request(path)).json()
        const final = artifacts.find(a => a.id === row.final_artifact_id)
        assert.equal(final.artifactRole, 'final')
        assert.ok(artifacts.every(a => a.promptGuidance.some(b => b.kind === 'profile')))
        console.log('Creative evaluation', row.id, session.failureReason, session.latestEvaluation)
        if (row.status === 'failed') {
          assert.equal(row.quality_status, 'failed')
          assert.ok(session.failureReason)
          assert.equal((await app.request(path + '/publish', { method: 'POST' })).status, 409)
        } else {
          assert.equal(row.quality_status, 'passed')
          assert.ok(session.latestEvaluation.pass && session.latestEvaluation.overallScore >= 80)
        }
      }
      continue
    }
    const path = '/api/agents/' + agent + '/' + feature
    const workspace = await (await app.request(path)).json()
    const profile = feature === 'profile'
    let passed = false
    for (const item of profile ? workspace.recentRuns : workspace.recentSessions) {
      const detail = await (await app.request(path + (profile ? '/runs/' : '/sessions/') + item.id)).json()
      const run = detail.run ?? detail.session
      console.log(JSON.stringify({ id: run.id, stage: run.latestStage, status: run.status, quality: run.qualityStatus, reason: run.failureReason, attempt: run.attempt, coverage: run.evidenceCoverage, turns: detail.interviewTurns?.length, active: workspace.profile?.sourceRunId, dream: run.finalDreamId, validation: run.validation }))
      if (run.qualityStatus !== 'passed' || !run.validation?.pass) continue
      if (profile) {
        assert.equal(run.status, 'ready')
        assert.equal(run.latestStage, 'completed')
        assert.equal(run.stageFindings.length, 5)
        assert.equal(detail.interviewTurns.length, 10)
        assert.ok(run.evidenceCoverage.pass)
        assert.equal(workspace.profile.sourceRunId, run.id)
        const ids = new Set(run.evidenceSignals.map(signal => signal.id))
        const claims = run.latestProfile.claimEvidence
        const refs = [
          ...claims.summary, ...claims.communicationStyle, ...claims.motivationalProfile,
          ...claims.mbti, ...claims.enneagram, ...Object.values(claims.bigFive).flat(),
          ...['strengths', 'challenges', 'triggers', 'growthEdges'].flatMap(group =>
            claims[group].flatMap(claim => claim.evidenceRefs)),
        ]
        assert.ok(refs.length && refs.every(id => ids.has(id)))
        console.log('Claim references', refs.length, 'distinct', new Set(refs).size)

        const { rows } = await app.db.query(`select count(*)::int as turns from profile_analysis_runs r
          join agents a on a.id=r.agent_id and a.psychological_profile->>'sourceRunId'=r.id
          join profile_interview_turns t on t.run_id=r.id where r.id=$1 and r.quality_status='passed'`, [run.id])
        assert.equal(rows[0].turns, 10)
      } else if (!detail.pipelineEvents.some(e => e.stage === 'ready' && e.status === 'completed')) continue
      assert.ok(run.attempt.calls.every(c => c.model === model && c.context === Number(context)))
      passed = true
    }
    console.log('exit', code, 'calls', upstream.requests.map(r => [r.received?.model, r.options?.num_ctx, r.received?.promptTokens, r.received?.replyTokens, r.received?.finishReason]))
    assert.equal(code, 0)
    assert.ok(passed, 'Missing validated ' + feature + ' completion')
    if (process.argv.includes('--guidance')) {
      const expected = profile ? workspace.profile.sourceRunId : workspace.activeDreamImpression.sourceDreamId
      const { ask, create } = consumer({ app, model, requests: upstream.requests, setPhase() {} }, agent)
      const turn = await ask('Give me one visual motif for a short story about cautious craft.')
      const work = await create({ format: 'poem', tone: 'lyrical', length: 'short', audience: 'Museum visitors',
        intent: 'Write a short museum conservation poem about a reversible repair. Start with one tactile image and make it recur as a motif.' })
      for (const blocks of [turn.blocks, work.artifact.promptGuidance]) {
        assert.ok(blocks.some(b => profile ? b.runId === expected : b.kind === 'impression' && b.sourceDreamId === expected))
      }
      console.log('Linked', expected, turn.message.id, work.artifact.id)
    }
  }
  await upstream.assertPromptCache()
} finally {
  for (const fn of cleanup.reverse()) await fn()
}
