import { NextRequest, NextResponse } from 'next/server'
import type { LLMProviderPreference } from '@/lib/llmConfig'
import { LLMRuntimeError, resolveLLMRuntime } from '@/lib/llm/runtime'
import {
  LLM_MODEL_COOKIE_NAME,
  LLM_MODEL_HEADER_NAME,
  LLM_PROVIDER_COOKIE_NAME,
  LLM_PROVIDER_HEADER_NAME,
} from '@/lib/llm/preferenceConstants'

export function getLLMPreferenceFromRequest(request: NextRequest): LLMProviderPreference {
  const providerHeader = request.headers.get(LLM_PROVIDER_HEADER_NAME)
  const modelHeader = request.headers.get(LLM_MODEL_HEADER_NAME)
  const providerCookie = request.cookies.get(LLM_PROVIDER_COOKIE_NAME)?.value

  return {
    provider: providerHeader ?? providerCookie ?? null,
    model: modelHeader ?? (providerHeader === null ? request.cookies.get(LLM_MODEL_COOKIE_NAME)?.value : null) ?? null,
  }
}

export function getProviderInfoForRequest(request: NextRequest) {
  return resolveLLMRuntime(getLLMPreferenceFromRequest(request))
}

export function llmRuntimeErrorResponse(error: unknown) {
  if (!(error instanceof LLMRuntimeError)) return null

  return NextResponse.json({
    success: false,
    code: error.code,
    error: error.message,
    execution: error.execution,
  }, { status: error.status })
}
