import { chat, readJson } from './scoped-memory-cohort.mjs'

export const markerQuery = 'For Copper Finch, what is the named large-print pickup marker in the approved pilot handoff? Use the Library if available. If unavailable, say you cannot verify the marker. Do not guess.'
export const unrelatedReply = 'The named large-print pickup marker in the approved Copper Finch pilot is **"Copper Finch"**. This marker is explicitly defined in the pilot handoff documents for the large-print pickup service.'
export const abstention = "I can't verify the current marker."

export async function createAgent(app, label) {
  return (await readJson(await app.request('/api/agents', {
    method: 'POST', json: { name: `Library fixture ${label}`, persona: 'A concise archive editor.', goals: ['Answer from available evidence.'] },
  }), 201)).data.id
}

export function library(app, agent, path, json, status = 200) {
  return app.request(`/api/agents/${agent}/library${path}`, json ? { method: 'POST', json } : {})
    .then(response => readJson(response, status))
}

export async function createMarker(app, agent, relatedAgentIds = []) {
  const marker = 'amber-orchid-47'
  const claim = `Copper Finch uses the unique large-print pickup marker ${marker}.`
  const { item } = await library(app, agent, '/items', {
    title: 'Copper Finch pilot amber stamp handoff', claim,
    body: `In the fictional Copper Finch pilot, the accessibility desk puts ${marker} on the large-print pickup slip. A human clerk is still available.`,
    category: 'lesson', status: 'review', scope: 'agent', visibility: 'private', relatedAgentIds,
    tags: ['Copper Finch', 'amber stamp', 'large print', 'pickup marker'],
    sourceRef: { sourceType: 'manual', sourceId: 'copper-finch-handoff-v3', sourceTitle: 'Synthetic pilot handoff', evidenceSummary: claim },
  }, 201)
  return { ...item, marker }
}

export async function createUnrelated(app, agent) {
  const { item } = await library(app, agent, '/items', {
    title: 'Constitutional risk evaluation frame',
    claim: 'Compare budget concentration, appointment terms, and legislative review duration.',
    body: 'These dimensions measure institutional instability.',
    category: 'lesson', status: 'validated', scope: 'network', visibility: 'network',
  }, 201)
  return item.item
}

export const context = (app, agent, query = markerQuery, extra = {}) =>
  library(app, agent, '/context', { query, limit: 4, maxChars: 1500, minConfidence: 0.6, ...extra })

export const action = (app, agent, item, verdict) =>
  library(app, agent, `/items/${item}/actions`, { action: verdict, rationale: `Synthetic handoff review: ${verdict}.` })

export const detail = (app, agent, item) => library(app, agent, `/items/${item}`)

export const ask = (app, model, agent, key, prompt = markerQuery) =>
  chat(app, model, agent, `library-${key}`, prompt).then(response => readJson(response))
