import type { LLMProvider } from '@/lib/llmConfig'
import {
  LLM_MODEL_COOKIE_NAME,
  LLM_MODEL_HEADER_NAME,
  LLM_PROVIDER_COOKIE_NAME,
  LLM_PROVIDER_HEADER_NAME,
} from '@/lib/llm/preferenceConstants'

export const LLM_PROVIDER_STORAGE_KEY = 'agent-playground.llm-provider'

export const LLM_PROVIDER_LABELS: Record<LLMProvider, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  ollama: 'Ollama',
}

export function normalizeLLMProvider(value: string | null | undefined): LLMProvider | null {
  if (value === 'gemini' || value === 'groq' || value === 'ollama') {
    return value
  }

  return null
}

export function readLLMPreferenceCookie(): { provider: LLMProvider | null; model: string | null } {
  if (typeof document === 'undefined') {
    return { provider: null, model: null }
  }

  const cookies = document.cookie.split(';').map((cookie) => cookie.trim())
  const provider = normalizeLLMProvider(cookies.find((cookie) => cookie.startsWith(`${LLM_PROVIDER_COOKIE_NAME}=`))?.slice(LLM_PROVIDER_COOKIE_NAME.length + 1))
  const model = cookies.find((cookie) => cookie.startsWith(`${LLM_MODEL_COOKIE_NAME}=`))?.slice(LLM_MODEL_COOKIE_NAME.length + 1)
  try {
    return { provider, model: provider && model ? decodeURIComponent(model) : null }
  } catch {
    return { provider, model: null }
  }
}

export function writeLLMPreferenceCookie(provider: LLMProvider, model?: string | null): void {
  if (typeof document === 'undefined') {
    return
  }

  const maxAge = 60 * 60 * 24 * 365
  document.cookie = `${LLM_PROVIDER_COOKIE_NAME}=${provider}; path=/; max-age=${maxAge}; SameSite=Lax`

  if (model) {
    document.cookie = `${LLM_MODEL_COOKIE_NAME}=${encodeURIComponent(model)}; path=/; max-age=${maxAge}; SameSite=Lax`
    return
  }

  document.cookie = `${LLM_MODEL_COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`
}

export function buildLLMPreferenceHeaders(provider: LLMProvider | null, model?: string | null): Headers {
  const headers = new Headers()
  if (!provider) {
    return headers
  }

  headers.set(LLM_PROVIDER_HEADER_NAME, provider)

  if (model) {
    headers.set(LLM_MODEL_HEADER_NAME, model)
  }

  return headers
}
