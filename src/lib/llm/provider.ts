import {
  getConfiguredLLMProvider,
  getOllamaBaseUrl,
  type LLMProviderInfo,
} from '@/lib/llmConfig'
import {
  executionFailure,
  LLMRuntimeError,
  recordLLMCall,
  resolveLLMRuntime,
  resolveProviderInfoModel,
  type LLMCallReceipt,
} from '@/lib/llm/runtime'
import { readLLMFinality, type LLMFinality } from '@/lib/llm/finality'

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface GenerateTextOptions {
  messages: LLMMessage[]
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  providerInfo?: LLMProviderInfo | null
  context?: number
  json?: boolean
  finalAnswer?: boolean
}

export function requireConfiguredProvider(): LLMProviderInfo {
  const providerInfo = getConfiguredLLMProvider()

  if (!providerInfo) {
    throw new Error(
      'No LLM provider configured. Set GOOGLE_AI_API_KEY, GROQ_API_KEY, or LLM_PROVIDER=ollama.'
    )
  }

  return providerInfo
}

export function hasConfiguredProvider(): boolean {
  return getConfiguredLLMProvider() !== null
}

export async function generateText({
  messages,
  temperature = 0.7,
  maxTokens = 1000,
  timeoutMs = 60000,
  providerInfo: providerOverride = null,
  context, json,
  finalAnswer = false,
}: GenerateTextOptions): Promise<{ content: string; providerInfo: LLMProviderInfo; execution: LLMCallReceipt; finality?: LLMFinality }> {
  const runtime = providerOverride ? await resolveProviderInfoModel(providerOverride) : await resolveLLMRuntime()
  const { provider, model } = runtime
  const signal = AbortSignal.timeout(timeoutMs)
  const headers = { 'Content-Type': 'application/json' }

  try {
    let response: Response
    if (provider === 'gemini') {
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${process.env.GOOGLE_AI_API_KEY}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: buildSinglePrompt(messages) }] }],
            generationConfig: { temperature, maxOutputTokens: maxTokens },
          }),
          signal,
        },
      )
    } else if (provider === 'groq') {
      response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { ...headers, Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
        body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
        signal,
      })
    } else {
      response = await fetch(`${getOllamaBaseUrl()}/api/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          stream: false,
          ...(json ? { format: 'json' } : {}),
          ...(finalAnswer || context ? { think: false } : {}),
          options: { temperature, num_predict: maxTokens, ...(context ? { num_ctx: context } : {}) },
        }),
        signal,
      })
    }

    if (!response.ok) {
      const detail = await response.text()
      if (context && [408, 504].includes(response.status)) {
        recordLLMCall(runtime, runtime, null)
        throw executionFailure(runtime, 'LLM_INVOCATION_TIMEOUT', 'The provider timed out.')
      }
      if (provider === 'ollama' && (response.status === 404 || /unable to load|failed to load|could not load/i.test(detail))) {
        recordLLMCall(runtime, runtime, null)
        throw executionFailure(runtime, 'OLLAMA_MODEL_LOAD_FAILED',
          'Ollama could not load the selected model. Retry or choose another installed model.')
      }
      throw new Error(`Provider returned HTTP ${response.status}`)
    }

    const data = await response.json()
    const content = provider === 'gemini'
      ? data.candidates?.[0]?.content?.parts?.[0]?.text
      : provider === 'groq'
        ? data.choices?.[0]?.message?.content
        : data.message?.content
    const guardedOllama = finalAnswer && provider === 'ollama'
    const finality = guardedOllama ? readLLMFinality(provider, data) : undefined
    if (finality && typeof data.message?.thinking === 'string' && data.message.thinking.trim() &&
        !(typeof content === 'string' && content.trim())) {
      finality.reasoningOnly = true
    }
    if (finality && Array.isArray(data.message?.tool_calls) && data.message.tool_calls.length) {
      finality.status = 'incomplete'
      finality.finishReason = 'tool_calls'
    }
    const reportedModel = provider === 'gemini' ? data.modelVersion : data.model
    const executed = guardedOllama || (typeof content === 'string' && content.trim())
      ? { provider, model: typeof reportedModel === 'string' && reportedModel ? reportedModel : model }
      : null
    return {
      content: typeof content === 'string' ? content : '',
      providerInfo: executed ?? { provider, model },
      execution: recordLLMCall(runtime, runtime, executed),
      ...(finality ? { finality } : {}),
    }
  } catch (error) {
    if (error instanceof LLMRuntimeError) throw error
    recordLLMCall(runtime, runtime, null)
    throw executionFailure(
      runtime,
      signal.aborted ? 'LLM_INVOCATION_TIMEOUT' : 'LLM_INVOCATION_FAILED',
      signal.aborted ? 'The provider timed out. Retry the request.' : 'The provider call failed. Check the selected provider and retry.',
    )
  }
}

function buildSinglePrompt(messages: LLMMessage[]): string {
  return messages
    .map((message) => `${message.role.toUpperCase()}:\n${message.content}`)
    .join('\n\n')
}
