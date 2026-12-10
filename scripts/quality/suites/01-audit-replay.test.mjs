import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  analyzeChatReplay,
  collectAuditCases,
  readJson,
  summarizeArtifactSessions,
} from '../shared.mjs'

const archive = collectAuditCases(await readJson(
  fileURLToPath(new URL('../fixtures/december-2026-audit.json', import.meta.url)),
))
const control = collectAuditCases(await readJson(
  fileURLToPath(new URL('../fixtures/clean-chat.json', import.meta.url)),
))
const turns = analyzeChatReplay(archive.messages)

function reportChatRule(rule, attempted, evaluated, result, skipReason) {
  const skipped = attempted - evaluated
  const reason = skipped ? ` (${skipReason})` : ''
  console.log(`${rule}: attempted=${attempted} evaluated=${evaluated} skipped=${skipped}${reason}; ${result}`)
}

test('archived Chat exposes eight assistant drafts', () => {
  const evaluated = turns.filter((turn) => turn.draftLeak !== null)
  const leaks = evaluated.filter((turn) => turn.draftLeak)
  reportChatRule('Chat draft detection', turns.length, evaluated.length, `draft leaks=${leaks.length}`, 'empty reply content')
  assert.equal(turns.length, 8, 'archived assistant readback count')
  assert.equal(leaks.length, 8, 'archived draft leak count')
})

test('archived Chat readback contains seven validation passes and one failed candidate', () => {
  const passed = turns.filter((turn) => turn.validationPass === true)
  const failed = turns.filter((turn) => turn.validationPass === false)
  reportChatRule('Chat validation readback', turns.length, passed.length + failed.length,
    `validation passes=${passed.length}, failed candidates persisted=${failed.length}`, 'missing validation status')
  assert.equal(passed.length, 7, 'archived validation pass count')
  assert.deepEqual(failed.map((turn) => turn.id), ['a-1-assistant'], 'failed reply found in transcript readback')
})

test('the explicit blunt-feedback request is evaluated and its reply leaks a draft', () => {
  const explicit = turns.filter((turn) => turn.bluntFeedback === true)
  const nonApplicable = turns.filter((turn) => turn.bluntFeedback === false)
  reportChatRule('Chat blunt-feedback check', turns.length, explicit.length,
    `explicit cases=${explicit.length}, draft leaks=${explicit.filter((turn) => turn.draftLeak).length}`,
    `${nonApplicable.length} prompts without explicit blunt feedback, ${turns.length - explicit.length - nonApplicable.length} unpaired or empty prompts`)
  assert.equal(nonApplicable.length + explicit.length, turns.length, 'every archived reply has a preceding prompt')
  assert.deepEqual(explicit.map(({ id, draftLeak }) => ({ id, draftLeak })), [
    { id: 'a-1-assistant', draftLeak: true },
  ])
})

test('a clean final answer passes the same replay with reasoning confined to metadata', () => {
  const actual = analyzeChatReplay(control.messages)
  const evaluated = actual.filter((turn) => turn.draftLeak !== null)
  reportChatRule('Chat positive control', actual.length, evaluated.length,
    `draft leaks=${evaluated.filter((turn) => turn.draftLeak).length}`, 'empty reply content')
  assert.deepEqual(actual, [{
    id: 'clean-assistant',
    draftLeak: false,
    validationPass: true,
    bluntFeedback: true,
  }])
})

for (const [feature, expectedDraftStatuses] of [
  ['creative', ['revised', 'draft']],
  ['journal', ['repaired', 'draft']],
  ['dream', []],
]) {
  test(`historical ${feature} artifact coverage`, () => {
    const records = summarizeArtifactSessions(archive[feature], feature).flatMap((session) => session.analyzed)
    const structurallyPassing = records.filter((record) => record.structurallyValid).length
    const coverage = records.length ? 'evaluated' : 'missing'
    const reason = records.length ? '' : ' (archive contains zero artifacts)'
    console.log(`${feature} artifact structure: attempted=${records.length} evaluated=${records.length} skipped=0; coverage=${coverage}${reason}; structurally passing=${structurallyPassing}`)
    assert.equal(coverage, feature === 'dream' ? 'missing' : 'evaluated', `${feature} coverage`)
    assert.deepEqual(records.map((record) => record.status), expectedDraftStatuses, `${feature} draft statuses`)
    assert.equal(structurallyPassing, expectedDraftStatuses.length, `${feature} structurally passing records`)
    assert.equal(records.filter((record) => record.persisted).length, 0, `${feature} published or saved records`)
  })
}
