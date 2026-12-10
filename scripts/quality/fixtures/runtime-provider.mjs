import { EventEmitter, once } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'

export const firstTag = 'qwen3.5:4b-fixture'
export const secondTag = 'qwen3.5:9b-fixture'
export const groqModel = 'llama-fixture'
export const geminiModel = 'gemini-fixture'
export const challengeServedTag = 'qwen3.5:challenge-served'
export const journalNote = 'I keep delaying the archive copy because I fear showing uneven work.'
export const journalDraft = {
  title: 'The Unsent Archive Copy',
  summary: 'I keep delaying the archive copy because I fear showing uneven work.',
  content: [
    `${journalNote} I can feel how quickly that fear turns into a claim that the copy still needs care. Some changes would help. Most would give me another excuse to keep the pages where only I can see them. I want to keep that distinction clear because pretending all care is useful lets me avoid admitting what is at stake. The uneven work shows where I reached the edge of my patience. Letting someone see the edge feels harder than revising the words.`,
    'My goal is to keep a reliable archive, and what I am doing runs against it. I keep treating the archive copy like a finished display. It can do its job while carrying a few uneven lines. I can leave the weak section visible and put a plain note beside it. That would tell the truth about the copy without making the weakness the whole story.',
    'I want to send the archive copy tonight. I can mark the uneven section first and send the file while the urge to polish it is still there. The point of writing this down is to see whether I can show a working copy even when it feels easier to hide it.',
  ].join('\n\n'),
  insights: ['I am treating the archive copy like a finished display.'],
  openQuestions: ['Can I send the archive copy while it still feels uneven?'],
  nextActions: ['Mark the uneven section and send the archive copy tonight.'],
  gratitudes: ['I can name what I am avoiding.'],
  themes: ['continuity', 'goal'],
  referencedEntities: [],
}

const journalEvaluation = {
  pass: true,
  overallScore: 92,
  dimensions: Object.fromEntries([
    'voiceConsistency', 'emotionalAuthenticity', 'reflectionDepth', 'specificityGrounding', 'continuity', 'readability',
  ].map((dimension) => [dimension, { score: 92, rationale: 'The entry follows the fear and action in the compose note.' }])),
  hardFailureFlags: [],
  strengths: ['Uses the archive copy in the evidence and proposes one concrete action.'],
  weaknesses: [],
  repairInstructions: [],
  evaluatorSummary: 'The reflection is grounded in the archive copy and has a specific next action.',
}

export function chatReply(model) {
  if (model === groqModel) return 'The archive copy is ready to share.'
  if (model === secondTag) return 'The working copy is ready for review.'
  return 'The archive copy is ready for review.'
}

function sendJson(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(value))
}

function sendOllama(response, model, stream, { content, thinking, finishReason = 'stop' }) {
  const completion = {
    model,
    created_at: '2026-12-10T00:00:00.000Z',
    message: { role: 'assistant', content, thinking },
    done: true,
    done_reason: finishReason,
    prompt_eval_count: 30,
    eval_count: 10,
  }
  if (!stream) return sendJson(response, completion)

  response.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
  response.end([
    JSON.stringify({ ...completion, done: false, done_reason: undefined }),
    JSON.stringify({ ...completion, message: { role: 'assistant', content: '' } }),
    '',
  ].join('\n'))
}

function sendGroq(response, model, stream) {
  const content = chatReply(model)
  if (!stream) {
    return sendJson(response, {
      id: 'fixture-response', model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 },
    })
  }

  const chunk = { id: 'fixture-response', object: 'chat.completion.chunk', model }
  const events = [
    { ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  ]
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n')
}

export async function startRuntimeProvider(registerCleanup) {
  const requests = []
  const inventory = { models: [firstTag], offline: false }
  const ollama = { respond: undefined }
  const unloadable = new Set()
  let heldRequest

  async function handle(request, response) {
    const path = new URL(request.url, 'http://127.0.0.1').pathname
    if (path === '/api/tags') {
      requests.push({ kind: 'inventory', provider: 'ollama' })
      if (inventory.offline) return request.socket.destroy()
      return sendJson(response, { models: inventory.models.map((name) => ({ name, model: name })) })
    }

    if (request.method !== 'POST') return sendJson(response, { error: 'Unknown fixture path' }, 404)
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = JSON.parse(raw)

    if (path === '/api/chat') {
      const { model, messages, think, stream } = body
      const prompt = messages.map((message) => message.content).join('\n')
      const call = { kind: 'generation', provider: 'ollama', model, prompt, messages, think, stream }
      requests.push(call)
      if (inventory.offline) return request.socket.destroy()
      if (heldRequest?.model === model) {
        const hold = heldRequest
        heldRequest = undefined
        hold.events.emit('started', call)
        await hold.released
      }
      if (unloadable.has(model)) return sendJson(response, { error: 'unable to load model' }, 500)
      if (!inventory.models.includes(model)) return sendJson(response, { error: 'model not found' }, 404)

      const configured = await ollama.respond?.(call)
      if (configured) return sendOllama(response, model, stream, configured)

      let content = chatReply(model)
      if (prompt.includes('You are a strict journal quality evaluator')) content = JSON.stringify(journalEvaluation)
      else if (prompt.includes('writing a private journal entry for yourself')) content = JSON.stringify(journalDraft)
      const reportedModel = prompt.includes('for a Challenge Lab run.') ? challengeServedTag : model
      return sendOllama(response, reportedModel, stream, { content })
    }

    const geminiPath = path.match(/^\/__providers\/gemini\/v1beta\/models\/([^:]+):/)
    if (geminiPath) {
      requests.push({ kind: 'generation', provider: 'gemini', model: geminiPath[1] })
      return sendJson(response, { error: { code: 429, message: 'Synthetic provider quota limit', status: 'RESOURCE_EXHAUSTED' } }, 429)
    }
    if (path === '/__providers/groq/openai/v1/chat/completions') {
      requests.push({ kind: 'generation', provider: 'groq', model: body.model })
      return sendGroq(response, body.model, body.stream)
    }

    return sendJson(response, { error: 'Unknown fixture path' }, 404)
  }

  const server = http.createServer((request, response) => {
    handle(request, response).catch(() => sendJson(response, { error: 'Invalid upstream request' }, 400))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  registerCleanup(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
    server.closeAllConnections()
  }))

  function holdNext(model) {
    const events = new EventEmitter()
    let release
    const released = new Promise((resolve) => { release = resolve })
    heldRequest = { model, events, released }
    return { started: once(events, 'started', { signal: AbortSignal.timeout(30000) }), release }
  }

  return { baseUrl: `http://127.0.0.1:${server.address().port}`, requests, inventory, ollama, unloadable, holdNext }
}

// As a child-process preload, route only the two hosted provider transports to
// the loopback fixture. Groq's SDK can use node-fetch rather than global fetch.
const providerFixtureUrl = process.env.AGENT_PLAYGROUND_QUALITY_PROVIDER_FIXTURE_URL
if (providerFixtureUrl) {
  const redirect = (url) => {
    if (url.hostname === 'generativelanguage.googleapis.com' && url.pathname.startsWith('/v1beta/models/')) {
      return new URL(`/__providers/gemini${url.pathname}`, providerFixtureUrl)
    }
    if (url.hostname === 'api.groq.com' && url.pathname === '/openai/v1/chat/completions') {
      return new URL(`/__providers/groq${url.pathname}`, providerFixtureUrl)
    }
    return null
  }

  const fetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const target = redirect(new URL(input instanceof Request ? input.url : input))
    if (!target) return fetch(input, init)
    return fetch(input instanceof Request ? new Request(target, input) : target, init)
  }

  const httpsRequest = https.request
  https.request = (input, options, callback) => {
    const urlInput = typeof input === 'string' || input instanceof URL
    const url = urlInput ? new URL(input) : new URL(input.path || '/', `https://${input.hostname || input.host}`)
    const target = redirect(url)
    if (!target) return httpsRequest(input, options, callback)

    const requestOptions = urlInput ? options : input
    const { method, headers, signal } = typeof requestOptions === 'object' ? requestOptions : {}
    return http.request(target, { method, headers, signal }, typeof options === 'function' ? options : callback)
  }
  syncBuiltinESMExports()
}
