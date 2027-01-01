import { estimateMessages, requestBudget } from './contextBudget.mjs'
import type { GenerationAttempt } from '@/types/database'
import { generateText, type GenerateTextOptions } from './provider'
import { LLMRuntimeError, type LLMRequestRuntime } from './runtime'

export class InvalidOutput extends Error {}
class CapacityExceeded extends Error {}

export function failureReason(error: unknown) {
  if (error instanceof CapacityExceeded) return 'Request and answer exceed the model context.'
  if (error instanceof InvalidOutput) return 'The model returned malformed output.'
  if (error instanceof LLMRuntimeError && error.code === 'LLM_INVOCATION_TIMEOUT') return 'The provider timed out.'
  return 'Generation failed. Check the provider and retry.'
}

export function newAttempt(): GenerationAttempt {
  return { id: crypto.randomUUID(), startedAt: new Date().toISOString(), calls: [] }
}

export function expired(record: { updatedAt: string; attempt?: GenerationAttempt }) {
  return Date.now() > Date.parse(record.updatedAt) + (record.attempt?.calls.at(-1)?.timeoutMs ?? 60000) + 15000
}

export function contextSize(runtime: Pick<LLMRequestRuntime, 'provider'>) {
  if (runtime.provider !== 'ollama') return 8192
  const size = Number(process.env.OLLAMA_CONTEXT_LENGTH)
  return Number.isSafeInteger(size) && size > 0 ? size : 4096
}

// Allow a cold start plus 80 ms/token (12.5 tokens/s) with a four-minute cap.
export function generationTimeout(maxTokens: number) {
  return Math.min(240000, 45000 + 80 * maxTokens)
}

export function generationBudget(provider: Pick<LLMRequestRuntime, 'provider'>, maxTokens: number) {
  return provider.provider === 'ollama'
    ? { maxTokens, context: contextSize(provider), timeoutMs: generationTimeout(maxTokens) }
    : { maxTokens }
}

export function stageGenerator(
  runtime: LLMRequestRuntime,
  attempt: GenerationAttempt,
  checkpoint: (stage: string) => Promise<void>,
) {
  return async (stage: string, options: GenerateTextOptions & { maxTokens: number }, json = true) => {
    const context = contextSize(runtime)
    const budget = requestBudget(context, estimateMessages(options.messages), options.maxTokens)
    const timeoutMs = generationTimeout(options.maxTokens)
    const call: GenerationAttempt['calls'][number] = {
      stage, ...budget, timeoutMs, startedAt: new Date().toISOString(),
    }
    attempt.calls.push(call)
    await checkpoint(stage)
    const start = Date.now()
    try {
      if (!budget.fits) throw new CapacityExceeded()
      const result = await generateText({ ...options, providerInfo: runtime, context, timeoutMs, json })
      call.model = result.execution.executed?.model
      if (!result.content.trim() || (runtime.provider === 'ollama' && call.model !== runtime.model)) throw new InvalidOutput()
      return result
    } finally {
      call.elapsedMs = Date.now() - start
      await checkpoint(stage)
    }
  }
}

export type StageGenerator = ReturnType<typeof stageGenerator>
