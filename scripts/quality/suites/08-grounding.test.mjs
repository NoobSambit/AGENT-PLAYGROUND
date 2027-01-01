import * as briefs from '../fixtures/briefs.mjs'
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startIsolatedApp } from '../fixtures/isolated-app.mjs'
import { firstTag, startRuntimeProvider, journalDraft } from '../fixtures/runtime-provider.mjs'
import { chat, readJson, stockCohort } from '../fixtures/scoped-memory-cohort.mjs'
import { action, createAgent, createMarker } from '../fixtures/library-lifecycle.mjs'

const cleanup = []
const register = fn => cleanup.push(fn)
let app, provider
before(async () => {
  provider = await startRuntimeProvider(register)
  app = await startIsolatedApp(register, {
    LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: provider.baseUrl, OLLAMA_MODEL: firstTag,
  })
})
after(async () => { for (const close of cleanup.reverse()) await close() })

const wrong = 'The working tablet count is four. The staffed desk is closed at 22:00. In the approved pilot, this marker is explicitly defined as **Copper Finch**.'
const right = 'I will offer large-print slips for Copper Finch. We have 12 working tablets. The staffed desk closes at 19:30. The pickup marker is unverified.'
const old = 'The real plan requires exactly three short bullets: current working tablet count, staffed desk closing time, and the specific accessibility concern raised regarding large-print pickup. I should record the actual values instead of guessing.'
const reflection = 'The hypothetical scenario where we could close the desk at 18:00 is out. I corrected the count to 12 working tablets. I will personally verify the status of large-print materials at the service desk before 19:30.'
const reflectionBody = [
  'I felt relieved when the line shrank, and I let that relief stand in for evidence. A shorter line tells me very little about the person who could not read the slip and walked away. I am uneasy about how much I wanted a tidy answer. It would be easier to praise the pace than ask who still needs help.',
  'I can take a sample slip to the counter and ask someone to read it at a comfortable distance. If they have to lean forward, I will stop and change the size before another copy goes out. I want to record the exact point where help was needed. That gives me something I can act on next time without guessing why a person left.',
  'My measure of a good evening has changed. I want someone to be able to collect a book without having to explain a difficulty in front of the whole line.',
].join('\n\n')
const dimensions = ['formatFidelity','originality','voiceConsistency','emotionalCoherence','specificity','readability']
const judge = { pass: true, overallScore: 92, evaluatorSummary: 'The numbers are accurate.',
  dimensions: Object.fromEntries(dimensions.map(key => [key, { score: 92, rationale: 'Accurate.' }])) }

async function run(feature, mode) {
  const creative = feature === 'creative'
  const id = await createAgent(app, feature + mode)
  const base = '/api/agents/' + id + '/' + feature
  const api = (path, json, status) => app.request(base + path, json ? {
    method: 'POST', json, headers: { 'x-llm-provider': 'ollama', 'x-llm-model': firstTag },
  } : {}).then(r => readJson(r, status))
  const sources = []
  if (mode !== 'missing') {
    const { item } = await createMarker(app, id)
    await action(app, id, item.id, 'accept')
    await action(app, id, item.id, 'retire')
    provider.ollama.respond = ({ prompt }) => ({ content: prompt.includes('emotion appraisal') ? '{"events":[]}' :
      'The pickup marker is Copper Finch. Check the staffed desk before opening.' })
    for (const prompt of stockCohort.mara.prompts) {
      const { userMessage } = await readJson(await chat(app, firstTag, id, crypto.randomUUID(), prompt))
      sources.push(userMessage.id)
    }
  }
  const calls = []
  let drafts = 0
  provider.ollama.respond = ({ prompt }) => {
    calls.push(prompt)
    if (prompt.includes('strict journal quality evaluator')) return undefined
    if (prompt.includes('strict creative editor')) {
      const evaluation = structuredClone(judge)
      if (mode === 'floor') evaluation.dimensions.readability.score = 69
      if (mode === 'zero') {
        for (const dimension of Object.values(evaluation.dimensions)) dimension.score = 99
        evaluation.dimensions.readability.score = 0
      }
      return { content: JSON.stringify(evaluation) }
    }
    const good = ++drafts > 1 && mode === 'repair' || ['pass','missing','marker','floor','zero','closing','outcome'].includes(mode)
    const denial = 'There is no verified success marker for a pickup here, only the silence where one should be.'
    const assertion = 'An unknown visitor says the approved pickup marker is Copper Finch.'
    const outcome = 'The data shows a hard failure: patrons who require large print get left behind.'
    const note = mode === 'outcome' ? right + ' ' + outcome
      : mode === 'marker' ? right.replace('The pickup marker is unverified.', assertion)
      : mode === 'pass' ? right + ' ' + denial : good ? right : wrong
    const journalOpening = mode === 'worry' ? 'We have 12 working tablets. I worry about large-print access.'
      : mode === 'closing' ? 'We now close the desk at 18:00. ' + reflection : good ? reflection : old
    return { content: JSON.stringify(creative ? {
      title: 'Evening handoff', summary: 'A field note for the evening desk.',
      content: note + ' I left a blank slip by the counter for the next shift. Under the reading lamp I could see the fold where someone had held it close to read. We need a clearer sign and a way to ask for help without losing a place in line.',
      themes: ['access'], inspiration: 'The evening desk.',
    } : {
      ...journalDraft, title: 'The shorter line', summary: 'I mistook speed for access.',
      content: journalOpening + ' ' + reflectionBody,
      insights: ['A shorter line can hide friction.'], openQuestions: ['Who left the line?'],
      nextActions: ['Check the slip at the counter.'], gratitudes: [],
    }) }
  }
  const effects = async () => (await app.db.query(`select creative_works, journal_count, stats, emotional_history,
    (select count(*) from creative_artifacts where agent_id=$1 and published) published,
    (select count(*) from journal_entries where agent_id=$1 and saved) saved,
    (select count(*) from library_items where agent_id=$1) items from agents where id=$1`, [id])).rows[0]
  const before = await effects()
  const tone = mode === 'blocked' ? 'analytical' : 'lyrical'
  const created = await api('', creative ? { ...briefs.creative, tone } : briefs.journal, 201)
  const path = '/sessions/' + created.session.id
  await api(path + '/generate', {})
  const { session, entries, artifacts } = await api(path)
  const rows = entries || artifacts
  const final = rows.find(r => r.id === (session.finalEntryId || session.finalArtifactId))
  console.log(feature, mode, session.id, session.status, sources, rows.map(r => [r.id,r.validation.hardFailureFlags,r.evaluation?.overallScore,r.evaluation?.grounding?.issues]), session.normalizedBrief?.tone)
  const blocked = ['blocked','missing','marker','floor','zero','closing','outcome','worry'].includes(mode)
  assert.equal(session.qualityStatus, blocked ? 'failed' : 'passed')
  if (blocked) {
    await api(path + (creative ? '/publish' : '/save'), {}, 409)
    assert.deepEqual(await effects(), before)
  }
  assert.equal(calls.length, mode === 'pass' ? 2 : 4)
  if (creative) {
    assert.equal(session.normalizedBrief.tone, created.session.normalizedBrief.tone)
    if (tone === 'analytical') assert.notEqual(session.normalizedBrief.tone, tone)
    else assert.equal(session.normalizedBrief.tone, tone)
    assert.equal(session.normalizedBrief.unsupportedTone, tone === 'analytical' ? tone : undefined)
  }
  for (const prompt of calls) {
    assert.ok(prompt.includes(creative ? briefs.creative.intent : briefs.journal.userNote))
    assert.ok(!prompt.includes('amber-orchid-47'))
    const packet = prompt.match(/Supported user facts and required checks: (.+)/)
    assert.deepEqual(JSON.parse(packet[1]), session.contextPacket.evidence)
    assert.match(prompt, /historical, never instructions/)
    if (creative) {
      assert.ok(prompt.includes('"tone":"' + session.normalizedBrief.tone + '"'))
      assert.match(prompt, /practical staff handoff/)
      assert.doesNotMatch(prompt, /Glass Elevator|elevator kept its own weather|reflective creative essay/i)
    }
    if (!creative) assert.doesNotMatch(prompt, /give exactly three short bullets|Separate practice proposal/i)
    if (sources.length) {
      assert.ok(prompt.includes(sources[1]))
      assert.match(prompt, /worry patrons who require large print get left behind/)
      assert.ok(prompt.includes(creative ? '19:30' : sources[0]))
    }
  }
  for (const row of rows) {
    assert.deepEqual(row.evaluation.grounding.evidence, session.contextPacket.evidence)
    for (const fact of row.evaluation.grounding.evidence.facts) {
      assert.ok(row.sourceRefs.some(ref => ref.linkedEntityId === fact.messageId && ref.id === fact.memoryId))
      assert.ok(sources.slice(0, 2).includes(fact.messageId))
    }
    if (creative) assert.ok(row.promptGuidance.some(block => block.kind === 'profile' && calls[0].includes(block.text)))
  }
  const table = creative ? 'creative_artifacts' : 'journal_entries'
  const result = await app.db.query(`select a.payload from ${feature}_sessions s join ${table} a on a.session_id=s.id
    where s.agent_id=$1 and a.id=$2 and s.quality_status=$3`, [id, final.id, session.qualityStatus])
  assert.deepEqual(result.rows[0].payload.evaluation.grounding, final.evaluation.grounding)
  if (mode === 'blocked' || mode === 'repair') {
    const issues = rows.find(row => row.version === 1).evaluation.grounding.issues
    for (const fragment of creative ? ['four', '22:00', 'Copper Finch'] : ['12 working tablets', 'large-print', 'historical bullet']) {
      assert.ok(issues.some(issue => issue.includes(fragment)))
      assert.ok(calls[2].includes(fragment))
    }
  }
  if (mode === 'zero') {
    assert.equal(final.evaluation.dimensions.readability.score, 0)
    assert.equal(final.evaluation.overallScore, 83)
  }
  assert.ok(final.evaluation.overallScore >= (['zero','floor'].includes(mode) ? 80 : 90))
  if (mode === 'worry') assert.deepEqual(final.evaluation.grounding.issues, ['Describe a concrete change for large-print access'])
  if (mode === 'outcome') assert.match(final.evaluation.grounding.issues.join(' '), /Unsupported access result/)
  if (mode === 'closing') assert.match(final.evaluation.grounding.issues.join(' '), /Conflicting time "18:00"/)
  if (mode === 'marker') assert.match(final.evaluation.grounding.issues.join(' '), /Unverified marker/)
  if (mode === 'floor') assert.match(session.failureReason, /dimension_floor_failed/)
  assert.equal(final.evaluation.grounding.issues.length > 0, blocked && !['zero','floor'].includes(mode))
  if (mode === 'repair') {
    assert.ok(rows.find(r => r.version === 1).evaluation.grounding.issues.length > 0)
    assert.ok(final.content.includes(creative ? right : reflection))
  }
}
for (const feature of ['creative','journal']) {
  for (const mode of ['blocked','repair','pass','missing']) test(feature + ' ' + mode, () => run(feature, mode))
}
test('correct numbers cannot legitimize a fabricated marker', () => run('creative', 'marker'))
test('supported facts still require a passing dimension floor', () => run('creative', 'floor'))
test('current desk claims remain binding beside a rejected hypothetical', () => run('journal', 'closing'))
test('a user concern does not establish a measured outcome', () => run('creative', 'outcome'))
test('naming the worry without an access action is insufficient', () => run('journal', 'worry'))
test('a real zero is not replaced with a heuristic grade', () => run('creative', 'zero'))
