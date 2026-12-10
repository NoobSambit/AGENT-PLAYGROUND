import { NextRequest, NextResponse } from 'next/server'
import { getProviderInfoForRequest, llmRuntimeErrorResponse } from '@/lib/llm/requestPreference'
import { getLLMExecution } from '@/lib/llm/runtime'
import { challengeLabService } from '@/lib/services/challengeLabService'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ runId: string }> }
) {
  try {
    const { runId } = await params
    const providerInfo = await getProviderInfoForRequest(request)
    const detail = await challengeLabService.executeRun(runId, providerInfo)
    return NextResponse.json({
      ...detail,
      execution: getLLMExecution(providerInfo),
      staleDomains: detail.run.payload?.libraryCandidateStatus === 'created'
        ? ['knowledge-library']
        : [],
    })
  } catch (error) {
    const runtimeError = llmRuntimeErrorResponse(error)
    if (runtimeError) return runtimeError
    console.error('Challenge Lab execute error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to execute challenge run' },
      { status: 500 }
    )
  }
}
