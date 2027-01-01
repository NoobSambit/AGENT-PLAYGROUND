import { NextResponse } from 'next/server'
import { dreamService } from '@/lib/services/dreamService'

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; dreamId: string }> }
) {
  const { id, dreamId } = await params
  try {
    const dream = await dreamService.getSavedDream(id, dreamId)
    return dream
      ? NextResponse.json({ dream })
      : NextResponse.json({ error: 'Saved dream not found' }, { status: 404 })
  } catch {
    return NextResponse.json({ error: 'Could not load the saved dream' }, { status: 500 })
  }
}
