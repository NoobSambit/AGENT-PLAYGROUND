import { NextRequest, NextResponse } from 'next/server'
import { AgentChain, type AgentResponse } from '@/lib/langchain/agentChain'
import { BaseChain, type LLMConfig } from '@/lib/langchain/baseChain'
import { FINAL_ANSWER_ERROR_MESSAGE, hasChatScratch, isLegacyChatFallback } from '@/lib/llm/finality'
import {
  getLLMPreferenceFromRequest,
  getProviderInfoForRequest,
  llmRuntimeErrorResponse,
} from '@/lib/llm/requestPreference'
import {
  getLLMExecution,
  getLLMInventory,
  executionFailure,
  LLMRuntimeError,
  type LLMRequestRuntime,
} from '@/lib/llm/runtime'
import { applyChatTurnQualityGate } from '@/lib/services/outputQuality/chatTurnQuality'

interface LLMRequest {
  prompt: string
  agentPersona: string
  agentGoals?: string[]
  agentId?: string
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>
  enableStreaming?: boolean
}

export async function GET(request: NextRequest) {
  return NextResponse.json(await getLLMInventory(getLLMPreferenceFromRequest(request)))
}

async function generateFinalResponse(body: LLMRequest, runtime: LLMRequestRuntime) {
  const history = (body.conversationHistory || []).filter(entry => entry.role === 'user' ||
    (!hasChatScratch(entry.content) && !isLegacyChatFallback(entry.content)))
  const config: LLMConfig = { provider: runtime.provider, model: runtime.model, runtime, finalAnswer: true }
  let result: AgentResponse
  if (body.agentId) {
    const chain = AgentChain.getInstance(body.agentId)
    result = body.enableStreaming
      ? await chain.streamResponse(body.prompt, history, undefined, config)
      : await chain.generateResponse(body.prompt, history, config)
  } else {
    const chain = BaseChain.getInstance()
    const system = `You are an AI agent with the following persona: ${body.agentPersona}\n\nYour goals are: ${(body.agentGoals || []).join(', ')}\n\nRespond naturally and helpfully to user queries. Keep responses conversational but focused on your defined role and goals.`
    const messages = chain.formatMessages(system, history, body.prompt)
    const completion: Omit<AgentResponse, 'response'> = {}
    const response = await chain.streamResponse(messages, {
      ...config,
      onInvocation: (execution, finality) => { Object.assign(completion, { execution, finality }) },
    })
    result = { ...completion, response, sourcePrompt: system }
  }
  if (result.failure) throw result.failure

  const gate = await applyChatTurnQualityGate({
    prompt: body.prompt,
    response: result.response,
    execution: result.execution,
    finality: result.finality,
    sourcePrompt: result.sourcePrompt,
    llmConfig: config,
    conversationHistory: history,
  }).catch(() => {
    throw executionFailure(runtime, 'LLM_FINAL_ANSWER_VALIDATION_FAILED', FINAL_ANSWER_ERROR_MESSAGE)
  })
  return { result, gate }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as LLMRequest
    if (typeof body.prompt !== 'string' || !body.prompt.trim() ||
        typeof body.agentPersona !== 'string' || !body.agentPersona.trim()) {
      return NextResponse.json({ error: 'Prompt and agentPersona are required' }, { status: 400 })
    }

    const runtime = await getProviderInfoForRequest(request)
    if (!body.agentId || body.enableStreaming) {
      return streamResponse(body, runtime)
    }

    const { result, gate } = await generateFinalResponse(body, runtime)
    if (!gate.accepted) {
      throw executionFailure(runtime, gate.failureCode ?? 'LLM_FINAL_ANSWER_INVALID', FINAL_ANSWER_ERROR_MESSAGE)
    }
    const execution = getLLMExecution(runtime, gate.execution?.executed ?? null)
    return NextResponse.json({
      content: gate.finalResponse,
      reasoning: result.reasoning,
      toolsUsed: result.toolsUsed,
      memoryUsed: result.memoryUsed,
      langchain: true,
      provider: execution.executed?.provider ?? null,
      model: execution.executed?.model ?? null,
      execution,
      finality: gate.finality,
      repairCount: gate.repairCount,
    })
  } catch (error) {
    const runtimeError = llmRuntimeErrorResponse(error)
    if (runtimeError) return runtimeError
    console.error('LLM API request failed')
    return NextResponse.json({ error: 'Failed to process LLM request' }, { status: 500 })
  }
}

function streamResponse(body: LLMRequest, runtime: LLMRequestRuntime): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (payload: object) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
      }
      try {
        const { result, gate } = await generateFinalResponse(body, runtime)
        if (!gate.accepted) {
          emit({
            done: true,
            error: FINAL_ANSWER_ERROR_MESSAGE,
            code: gate.failureCode,
            execution: getLLMExecution(runtime, null),
            finality: gate.finality,
            repairCount: gate.repairCount,
          })
          return
        }

        const executed = gate.execution?.executed ?? null
        emit({ content: gate.finalResponse })
        emit({
          done: true,
          reasoning: result.reasoning,
          toolsUsed: result.toolsUsed,
          memoryUsed: result.memoryUsed,
          provider: executed?.provider ?? null,
          model: executed?.model ?? null,
          execution: getLLMExecution(runtime, executed),
          finality: gate.finality,
          repairCount: gate.repairCount,
        })
      } catch (error) {
        emit({
          done: true,
          error: error instanceof LLMRuntimeError ? error.message : 'The provider stream failed. Retry the request.',
          ...(error instanceof LLMRuntimeError ? { code: error.code } : {}),
          execution: error instanceof LLMRuntimeError ? error.execution : getLLMExecution(runtime, null),
        })
      } finally {
        controller.close()
      }
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  })
}
