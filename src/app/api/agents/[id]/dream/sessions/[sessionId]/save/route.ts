import { AttemptConflict } from '@/lib/db/utils'
import { NextRequest, NextResponse } from 'next/server'
import { DreamSaveBlockedError, dreamService } from '@/lib/services/dreamService'

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; sessionId: string }> }
) {
  try {
    const { id: agentId, sessionId } = await params
    const detail = await dreamService.saveSessionDream(agentId, sessionId)
    return NextResponse.json(detail)
  } catch (error) {
    if (error instanceof AttemptConflict) {
      return NextResponse.json({ error: 'Session changed. Refresh before saving.', code: 'attempt_conflict' }, { status: 409 })
    }
    if (error instanceof DreamSaveBlockedError) {
      return NextResponse.json(
        {
          error: error.message,
          ...error.payload,
        },
        { status: 409 }
      )
    }
    console.error('Dream save error:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to save dream' },
      { status: 500 }
    )
  }
}
