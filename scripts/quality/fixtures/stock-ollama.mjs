import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const host = '127.0.0.1'
export const stockModel = 'hf.co/unsloth/Qwen3.5-9B-GGUF:IQ4_XS'

export async function startStockOllama(register, { logPath, port = 11436, context = '4096', models = join(homedir(), '.ollama', 'models') }) {
  const model = stockModel
  const requests = []
  const runnerUrl = `http://${host}:${port}`
  const log = createWriteStream(logPath)

  const runner = spawn('ollama', ['serve'], {
    detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env, OLLAMA_HOST: `${host}:${port}`,
      OLLAMA_MODELS: models,
      OLLAMA_NO_CLOUD: '1', OLLAMA_CONTEXT_LENGTH: context, OLLAMA_NUM_PARALLEL: '1',
      OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_KEEP_ALIVE: '5m', LLAMA_ARG_CACHE_RAM: '384',
    },
  })
  runner.stdout.pipe(log, { end: false })
  runner.stderr.pipe(log, { end: false })
  const exit = once(runner, 'exit')
  register(async () => {
    if (runner.exitCode === null && runner.signalCode === null) runner.kill('SIGTERM')
    if (!await Promise.race([exit, delay(5000, null, { ref: false })])) {
      process.kill(-runner.pid, 'SIGKILL')
      await exit
    }
    await new Promise((resolve) => log.end(resolve))
  })

  let installed
  for (let elapsed = 0; elapsed < 30000; elapsed += 250) {
    const response = await fetch(runnerUrl + '/api/tags', { signal: AbortSignal.timeout(1000) }).catch(() => null)
    assert.equal(runner.exitCode, null, 'the isolated Ollama runner must remain alive')
    if (response?.ok) {
      installed = await response.json()
      break
    }
    await delay(250)
  }
  const installedTag = installed?.models.find(({ name }) => name === model)
  assert.ok(installedTag, 'the audited model must be installed in the local model store')
  const { version } = await (await fetch(runnerUrl + '/api/version')).json()

  // Forward bytes unchanged to stock Ollama while recording actual provider input.
  const proxy = createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length ? Buffer.concat(chunks) : undefined
      const entry = req.url === '/api/chat' ? JSON.parse(body) : undefined
      if (entry) requests.push(entry)
      const response = await fetch(runnerUrl + req.url, {
        method: req.method, body, headers: body ? { 'Content-Type': 'application/json' } : {},
      })
      const result = Buffer.from(await response.arrayBuffer())
      if (entry && !entry.stream) {
        const received = JSON.parse(result)
        entry.received = {
          status: response.status, model: received.model, finishReason: received.done_reason,
          promptTokens: received.prompt_eval_count, replyTokens: received.eval_count, content: received.message?.content,
        }
      }
      res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/json' })
      res.end(result)
    } catch (error) {
      res.writeHead(502).end(JSON.stringify({ error: String(error) }))
    }
  }).listen(0, host)
  await once(proxy, 'listening')
  register(() => new Promise((resolve, reject) => proxy.close((error) => error ? reject(error) : resolve())))
  return {
    version, installedTag, requests, baseUrl: `http://${host}:${proxy.address().port}`,
    async assertPromptCache() { assert.match(await readFile(logPath, 'utf8'), /size limit: 384 MiB/) },
  }
}
