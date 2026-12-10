import type { LLMProvider } from '@/lib/llmConfig'

type FinishReason = 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'other'

export interface LLMFinality {
  status: 'complete' | 'incomplete' | 'missing'
  finishReason: FinishReason | null
  reasoningOnly?: true
}

const SCRATCH_TAG = /<\/?(?:think|thinking|analysis|reasoning)\s*>|<\|(?:analysis|thinking|reasoning)\|>|<\|channel\|>\s*analysis\b|\[\/?(?:think|thinking|analysis|reasoning)\]/i
const SCRATCH_HEADING = /^\s*(?:#{1,6}\s+)?(?:[-*]\s+)?(?:\*\*|__)?(?:thinking process|chain of thought|internal (?:thoughts?|reasoning)|scratch(?:pad| work)|(?:draft )?analysis|reasoning)(?:\*\*|__)?\s*(?::|(?:\*\*|__)?\s*$)/im

export function hasChatScratch(text: string): boolean {
  return SCRATCH_TAG.test(text) || SCRATCH_HEADING.test(text)
}

export const LEGACY_AGENT_FALLBACK_REPLIES = [
  "I'm having trouble processing your request right now. Could you try asking me again in a different way?",
  "I apologize, but I'm experiencing some technical difficulties. Please try rephrasing your question.",
  'Something seems to be preventing me from responding properly. Could you ask me something else or try again?',
  "I'm temporarily unable to process complex requests. Please try a simpler question or contact support if this persists.",
] as const

export function isLegacyChatFallback(text: string): boolean {
  const normalized = text.trim().toLowerCase()
  return normalized === 'i apologize, but i ran into a response error. please try again in a moment.'
    || LEGACY_AGENT_FALLBACK_REPLIES.some(reply => reply.toLowerCase() === normalized)
}

function normalizeFinishReason(reason: unknown): FinishReason | null {
  if (typeof reason !== 'string' || !reason.trim()) return null
  switch (reason.trim().toLowerCase()) {
    case 'stop':
      return 'stop'
    case 'length':
    case 'max_tokens':
      return 'length'
    case 'content_filter':
    case 'safety':
    case 'recitation':
    case 'blocklist':
    case 'prohibited_content':
    case 'spii':
      return 'content_filter'
    case 'tool_calls':
    case 'function_call':
    case 'malformed_function_call':
    case 'unexpected_tool_call':
      return 'tool_calls'
    case 'finish_reason_unspecified':
      return null
    default:
      return 'other'
  }
}

export function readLLMFinality(provider: LLMProvider, metadata?: Record<string, unknown>): LLMFinality {
  const reason = provider === 'ollama'
    ? metadata?.done_reason
    : provider === 'gemini'
      ? metadata?.finishReason
      : metadata?.finish_reason ?? metadata?.finishReason
  const finishReason = normalizeFinishReason(reason)
  const status = provider === 'ollama' && metadata?.done !== true
    ? metadata?.done === false || finishReason ? 'incomplete' : 'missing'
    : finishReason === 'stop' ? 'complete' : finishReason ? 'incomplete' : 'missing'
  return { status, finishReason }
}

export type FinalAnswerFailureCode =
  | 'LLM_FINAL_ANSWER_REASONING'
  | 'LLM_FINAL_ANSWER_TRUNCATED'
  | 'LLM_FINAL_ANSWER_EMPTY'
  | 'LLM_FINAL_ANSWER_INCOMPLETE'
  | 'LLM_FINAL_ANSWER_INVALID'

export function getFinalAnswerFailure(text: string, finality?: LLMFinality): FinalAnswerFailureCode | null {
  if (finality?.reasoningOnly || hasChatScratch(text)) return 'LLM_FINAL_ANSWER_REASONING'
  if (finality?.finishReason === 'length') return 'LLM_FINAL_ANSWER_TRUNCATED'
  if (!text.trim()) return 'LLM_FINAL_ANSWER_EMPTY'
  if (finality?.status !== 'complete') return 'LLM_FINAL_ANSWER_INCOMPLETE'
  return null
}

export const FINAL_ANSWER_INSTRUCTION = 'Return only the completed answer for the user. Keep planning, scratch work, and draft notes out of the reply.'
export const FINAL_ANSWER_ERROR_MESSAGE = 'The model did not return a usable final answer. Retry or choose another model.'
