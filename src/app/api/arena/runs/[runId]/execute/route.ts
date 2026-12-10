import { NextRequest, NextResponse } from 'next/server'
import { getProviderInfoForRequest, llmRuntimeErrorResponse } from '@/lib/llm/requestPreference'
import { getLLMExecution } from '@/lib/llm/runtime'
import { arenaService } from '@/lib/services/arenaService'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ runId: string }> }
) {
  try {
    const { runId } = await params
    const providerInfo = await getProviderInfoForRequest(request)
    const detail = await arenaService.executeRun(runId, providerInfo)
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
    console.error('Arena execute error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to execute arena run' },
      { status: 500 }
    )
  }
}
