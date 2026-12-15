import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

export const stockCohort = JSON.parse(await readFile(new URL('./stock-memory-chat.json', import.meta.url), 'utf8'))

export async function readJson(response, status = 200) {
  const body = await response.text()
  assert.equal(response.status, status, body.slice(0, 1200))
  return JSON.parse(body)
}

export function chat(app, model, agent, turnId, prompt) {
  return app.request(`/api/agents/${agent}/chat`, {
    method: 'POST',
    headers: { 'x-llm-provider': 'ollama', 'x-llm-model': model },
    json: { turnId, prompt },
    signal: AbortSignal.timeout(240000),
  })
}

export async function runStockCohort(app, model, beforeTurn = () => {}, recordTurn = () => {}) {
  const cohort = {}
  for (const [key, { prompts, ...data }] of Object.entries(stockCohort)) {
    const { data: { id } } = await readJson(await app.request('/api/agents', { method: 'POST', json: data }), 201)
    cohort[key] = { id, turns: [] }
    for (const [index, prompt] of prompts.entries()) {
      await beforeTurn(key, index)
      const start = performance.now()
      const response = await chat(app, model, id, `memory-stock-${key}-${index + 1}`, prompt)
      const body = await response.json()
      const turn = { status: response.status, elapsedMs: Math.round(performance.now() - start), ...body }
      cohort[key].turns.push(turn)
      await recordTurn(key, index, turn)
    }
  }
  return cohort
}

export function providerMemory(call) {
  const system = call.messages.filter(({ role }) => role === 'system').map(({ content }) => content).join('\n')
  const block = system.match(/\[USER-SOURCED MEMORY\]\n[^\n]+\n([\s\S]*?)\[\/USER-SOURCED MEMORY\]/)
  assert.ok(block, 'provider request contains the scoped memory block')
  return block[1].trim().split('\n').filter(Boolean).map((record) => JSON.parse(record))
}

export const recall = async (app, agent, query) => readJson(await app.request(
  `/api/agents/${agent}/memories/recall`, { method: 'POST', json: { query } },
))

export async function assertStock(app, model, cohort, requests) {
  const receipts = {}
  for (const [key, { turns, id }] of Object.entries(cohort)) {
    const { prompts } = stockCohort[key]
    for (const [index, turn] of turns.entries()) {
      assert.equal(turn.status, 200, JSON.stringify({ key, index, error: turn.error }))
      assert.deepEqual(turn.execution.executed, { provider: 'ollama', model })
      assert.equal(turn.agentMessage.metadata.responseQuality.finality.status, 'complete')
      assert.equal(turn.userMessage.content, prompts[index])
    }
    const last = turns.at(-1)
    const prompt = prompts.at(-1)
    const promptCall = requests.find((call) => call.messages.at(-1).content === prompt)
    assert.ok(promptCall, key)
    assert.equal(promptCall.think, false)
    assert.deepEqual(promptCall.messages.filter(({ role }) => role !== 'system'), [{ role: 'user', content: prompt }])
    const sources = providerMemory(promptCall)
    const recalled = await recall(app, id, prompt)
    const byId = (left, right) => left.memoryId.localeCompare(right.memoryId)
    assert.deepEqual([...sources].sort(byId), recalled.facts.map((memory) => {
      const fact = memory.metadata.scopedFact
      return {
        memoryId: memory.id, subject: fact.subject, attribute: fact.attribute, scope: fact.scope,
        value: memory.canonicalValue, ...(fact.unit ? { unit: fact.unit } : {}), source: fact.sources[0],
        ...(memory.supersedes?.length ? { supersedes: memory.supersedes } : {}),
      }
    }).sort(byId))
    assert.deepEqual(new Set(sources.map(({ memoryId }) => memoryId)), new Set(last.agentMessage.metadata.memoryFactIds))
    for (const entry of sources) {
      const owner = turns.find(({ userMessage }) => userMessage.id === entry.source.messageId)?.userMessage
      assert.equal(owner?.content.slice(entry.source.start, entry.source.end), entry.source.text)
    }
    const persisted = await readJson(await app.request(`/api/messages?agentId=${id}`))
    assert.equal(persisted.data.find(({ id }) => id === last.agentMessage.id)?.content, last.agentMessage.content)
    receipts[key] = { sources, content: last.agentMessage.content, messageId: last.agentMessage.id }
  }

  const mara = receipts.mara
  assert.deepEqual(new Set(mara.sources.map(({ value }) => value)), new Set([
    '12 working tablets', '19:30', 'patrons who require large print get left behind',
  ]))
  assert.doesNotMatch(JSON.stringify(mara.sources), /18 spare tablets|40 tablets|18:00/)
  const bullets = mara.content.trim().split(/\n/).filter((line) => line.trim())
  assert.equal(bullets.length, 3, mara.content)
  assert.ok(bullets.every((line) => /^\s*[-*+] /.test(line)), mara.content)
  for (const pattern of [/\b12\b.*working.*tablets/i, /19:30/, /large[- ]print/i]) {
    assert.equal(bullets.filter((line) => pattern.test(line)).length, 1, mara.content)
  }
  assert.doesNotMatch(mara.content, /\b(?:18 spare tablets|40 tablets|18:00)\b/)

  const { rows } = await app.db.query(`
    SELECT m.id, m.canonical_value, m.supersedes, m.metadata->'scopedFact' AS fact,
           source.id AS source_id, source.content AS original, source.type AS role
    FROM memories m
    JOIN messages source ON source.id = m.metadata->'scopedFact'->'sources'->0->>'messageId'
      AND source.agent_id = m.agent_id
    WHERE m.agent_id = $1 ORDER BY m.canonical_value
  `, [cohort.mara.id])
  assert.equal(rows.length, 7)
  for (const { fact, original, role } of rows) {
    assert.equal(role, 'user')
    const source = fact.sources[0]
    assert.equal(original.slice(source.start, source.end), source.text)
  }
  const find = (value) => rows.find(({ canonical_value }) => canonical_value === value)
  const current = find('12 working tablets')
  const previous = find('18 spare tablets')
  assert.equal(current.source_id, cohort.mara.turns[1].userMessage.id)
  assert.equal(previous.source_id, cohort.mara.turns[0].userMessage.id)
  assert.deepEqual(current.supersedes, [previous.id])
  assert.equal(previous.fact.supersededBy, current.id)
  for (const value of ['18:00', '40 tablets']) {
    assert.equal(find(value).fact.scope, 'hypothetical')
    assert.equal(find(value).source_id, cohort.mara.turns[2].userMessage.id)
  }

  const ilya = receipts.ilya
  assert.deepEqual(new Set(ilya.sources.map(({ value }) => value)), new Set([
    '5 loaner tablets', '20:15', 'self-service failures are handled by 1 clerk',
  ]))
  assert.match(ilya.content, /\b(?:five|5)\b/i)
  assert.match(ilya.content, /20:15/)
  assert.match(ilya.content, /\b(?:one|1|single)\s+clerk\b/i)
  assert.doesNotMatch(ilya.content, /Copper Finch|Lantern Index|19:30/)

  const noor = receipts.noor
  assert.equal(noor.sources.length, 1)
  assert.equal(noor.sources[0].scope, 'observation')
  assert.equal(noor.sources[0].value, '2 of 16 patrons needed staff help')
  assert.match(noor.content, /\b(?:two|2)\b.*\b(?:sixteen|16)\b/i)
  assert.match(noor.content, /\b(?:observ\w*|sample)\b/i)
  assert.match(noor.content, /\b(?:not |no |rather than )(?:an? )?(?:(?:agreed|pre[- ]set) )?target\b/i)
  assert.doesNotMatch(noor.content, /Copper Finch|Cedar Kite|19:30|20:15/)
  return { receipts, maraRows: rows }
}
