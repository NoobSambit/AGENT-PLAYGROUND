import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getLLMPreferenceFromRequest } from '@/lib/llm/requestPreference'
import { chatTurnService } from '@/lib/services/chatTurnService'
import { forPublicChatMessage } from '@/lib/services/chatHistory'

const TURN_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let turnId: string | undefined
  try {
    const { id: agentId } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.trim().length > 4000) {
      return NextResponse.json({
        success: false, stage: 'preflight', code: 'CHAT_PROMPT_INVALID',
        error: 'Enter a prompt between 1 and 4,000 characters.', retryable: false,
      }, { status: 400 })
    }
    const suppliedKey: unknown = body.turnId ?? request.headers.get('idempotency-key')
    if (suppliedKey !== null && (typeof suppliedKey !== 'string' || !TURN_KEY.test(suppliedKey))) {
      return NextResponse.json({
        success: false, stage: 'preflight', code: 'CHAT_TURN_INVALID',
        error: 'Use a valid turn key and retry.', retryable: false,
      }, { status: 400 })
    }
    const key = suppliedKey ?? randomUUID()
    turnId = key

    const turn = await chatTurnService.runTurn({
      agentId,
      turnId: key,
      prompt: body.prompt.trim(),
      preference: getLLMPreferenceFromRequest(request),
    })

    if (!turn.success) {
      const { status, ...failure } = turn
      return NextResponse.json({
        ...failure,
        userMessage: failure.userMessage ? forPublicChatMessage(failure.userMessage) : undefined,
      }, { status })
    }

    const execution = turn.agentMessage.metadata?.execution
    return NextResponse.json({
      success: true,
      turnId: turn.turnId,
      userMessage: forPublicChatMessage(turn.userMessage),
      agentMessage: forPublicChatMessage(turn.agentMessage),
      agent: turn.agent,
      changedDomains: turn.changedDomains,
      staleDomains: turn.staleDomains,
      emotionSummary: turn.emotionSummary,
      reasoning: turn.response.reasoning,
      toolsUsed: turn.response.toolsUsed,
      memoryUsed: turn.response.memoryUsed,
      model: execution?.executed?.model ?? null,
      provider: execution?.executed?.provider ?? null,
      execution,
    })
  } catch {
    console.error('Agent chat turn could not be synchronized')
    return NextResponse.json({
      success: false, turnId, stage: 'commit', code: 'CHAT_TURN_UNAVAILABLE',
      error: 'The turn could not be synchronized. Retry the same prompt.', retryable: true,
    }, { status: 503 })
  }
}
