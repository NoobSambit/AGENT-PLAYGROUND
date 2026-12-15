import { NextRequest, NextResponse } from 'next/server'
import { MemoryService } from '@/lib/services/memoryService'
import { CreateMemoryData, UpdateMemoryData } from '@/types/database'
import { generateText } from '@/lib/llm/provider'
import { getProviderInfoForRequest, llmRuntimeErrorResponse } from '@/lib/llm/requestPreference'

interface MemoryRequest {
  action: 'get' | 'getRelevant' | 'summarize' | 'delete' | 'getStats' | 'create' | 'update'
  agentId: string
  queryText?: string // For relevance search
  memoryId?: string // For specific memory operations
  maxMemories?: number // For limiting results
}


// GET /api/memory - Retrieve memories for an agent
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const agentId = searchParams.get('agentId')
    const action = searchParams.get('action') as MemoryRequest['action'] || 'get'
    const queryText = searchParams.get('query')
    const maxMemories = parseInt(searchParams.get('maxMemories') || '10')

    if (!agentId) {
      return NextResponse.json(
        { error: 'agentId is required' },
        { status: 400 }
      )
    }

    switch (action) {
      case 'get':
        const memories = await MemoryService.getAllMemoriesForAgent(agentId)
        return NextResponse.json({ memories })

      case 'getRelevant':
        if (!queryText) {
          return NextResponse.json(
            { error: 'queryText is required for relevance search' },
            { status: 400 }
          )
        }
        const relevantMemories = await MemoryService.getRelevantMemories(
          agentId,
          queryText,
          maxMemories
        )
        return NextResponse.json({ memories: relevantMemories })

      case 'getStats':
        const stats = await MemoryService.getMemoryStats(agentId)
        return NextResponse.json({ stats })

      default:
        return NextResponse.json(
          { error: 'Invalid action. Use get, getRelevant, or getStats' },
          { status: 400 }
        )
    }
  } catch (error) {
    console.error('Memory API error:', error)
    return NextResponse.json(
      { error: 'Failed to process memory request' },
      { status: 500 }
    )
  }
}

// POST /api/memory - Create or update memories, or summarize memories
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()

    if (body.action === 'summarize') {
      return await handleSummarize(request, body)
    }

    if (body.action === 'delete') {
      return await handleDelete(body)
    }

    // Create or update memory
    return await handleMemoryOperation(body)
  } catch (error) {
    console.error('Memory API error:', error)
    return NextResponse.json(
      { error: 'Failed to process memory request' },
      { status: 500 }
    )
  }
}

async function handleSummarize(
  request: NextRequest,
  body: { memories: Array<{ content: string; summary: string; importance: number }>, context?: string }
) {
  try {
    if (!body.memories || body.memories.length === 0) {
      return NextResponse.json(
        { error: 'Memories array is required for summarization' },
        { status: 400 }
      )
    }

    const providerInfo = await getProviderInfoForRequest(request)

    const memoriesText = body.memories
      .sort((a, b) => b.importance - a.importance) // Most important first
      .map(m => `Importance ${m.importance}/10: ${m.content}`)
      .join('\n\n')

    const contextPrompt = body.context || 'Summarize these memories for an AI agent to recall key information and patterns.'

    const prompt = `${contextPrompt}

Here are the memories to summarize:

${memoriesText}

Please provide a concise summary that captures the key information, patterns, and insights from these memories. Focus on what would be most relevant for the AI agent to remember about user preferences, interaction patterns, and important facts.`

    const { content: summary, execution } = await generateText({
      messages: [
        { role: 'system', content: 'You are a helpful assistant that summarizes memories for AI agents.' },
        { role: 'user', content: prompt }
      ],
      maxTokens: 500,
      temperature: 0.3,
      providerInfo,
    })

    return NextResponse.json({ summary: summary || 'Unable to generate summary', execution })
  } catch (error) {
    const runtimeError = llmRuntimeErrorResponse(error)
    if (runtimeError) return runtimeError
    console.error('Summarization error:', error)
    return NextResponse.json(
      { error: 'Failed to summarize memories' },
      { status: 500 }
    )
  }
}

async function handleDelete(body: { agentId?: string; memoryId?: string }) {
  try {
    if (!body.memoryId) {
      return NextResponse.json(
        { error: 'memoryId is required' },
        { status: 400 }
      )
    }

    const memory = await MemoryService.getMemoryById(body.memoryId)
    if (!memory) {
      return NextResponse.json(
        { error: 'Memory not found' },
        { status: 404 }
      )
    }

    if (body.agentId && memory.agentId !== body.agentId) {
      return NextResponse.json(
        { error: 'Memory does not belong to the provided agentId' },
        { status: 400 }
      )
    }

    const success = await MemoryService.deleteMemory(body.memoryId)

    if (success) {
      return NextResponse.json({ success: true })
    } else {
      return NextResponse.json(
        { error: 'Failed to delete memory' },
        { status: 500 }
      )
    }
  } catch (error) {
    console.error('Delete memory error:', error)
    return NextResponse.json(
      { error: 'Failed to delete memory' },
      { status: 500 }
    )
  }
}

async function handleMemoryOperation(body: MemoryRequest & { memoryData?: CreateMemoryData | UpdateMemoryData }) {
  try {
    const { action, agentId, memoryId, memoryData } = body

    if (!agentId) {
      return NextResponse.json(
        { error: 'agentId is required' },
        { status: 400 }
      )
    }

    if ((typeof memoryData?.canonicalKey === 'string' && memoryData.canonicalKey.startsWith('chat:'))
      || memoryData?.metadata?.scopedFact !== undefined) {
      return NextResponse.json({ error: 'User-sourced memory fields are managed by Chat' }, { status: 400 })
    }

    switch (action) {
      case 'create':
        if (!memoryData) {
          return NextResponse.json(
            { error: 'memoryData is required for create action' },
            { status: 400 }
          )
        }

        const newMemory = await MemoryService.createMemory({
          ...(memoryData as CreateMemoryData),
          agentId
        })

        if (newMemory) {
          return NextResponse.json({ memory: newMemory })
        } else {
          return NextResponse.json(
            { error: 'Failed to create memory' },
            { status: 500 }
          )
        }

      case 'update':
        if (!memoryId || !memoryData) {
          return NextResponse.json(
            { error: 'memoryId and memoryData are required for update action' },
            { status: 400 }
          )
        }

        const memory = await MemoryService.getMemoryById(memoryId)
        if (memory?.agentId !== agentId) {
          return NextResponse.json({ error: 'Memory not found' }, { status: 404 })
        }
        if (memory.metadata?.scopedFact) {
          return NextResponse.json({ error: 'Correct user-sourced facts through Chat' }, { status: 409 })
        }
        const success = await MemoryService.updateMemory(memoryId, memoryData)

        if (success) {
          const updatedMemory = await MemoryService.getMemoryById(memoryId)
          return NextResponse.json({ memory: updatedMemory })
        } else {
          return NextResponse.json(
            { error: 'Failed to update memory' },
            { status: 500 }
          )
        }

      default:
        return NextResponse.json(
          { error: 'Invalid action for memory operation' },
          { status: 400 }
        )
    }
  } catch (error) {
    console.error('Memory operation error:', error)
    return NextResponse.json(
      { error: 'Failed to process memory operation' },
      { status: 500 }
    )
  }
}
