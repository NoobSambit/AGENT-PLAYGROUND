import { hasChatScratch, isLegacyChatFallback } from '@/lib/llm/finality'
import { MessageService } from '@/lib/services/messageService'
import type { MemoryRecord, MessageRecord } from '@/types/database'

export function isUsableChatMessage(message: MessageRecord): boolean {
  if (message.type === 'user') {
    return !message.metadata?.chatTurn || message.metadata.chatTurn.status === 'completed'
  }
  if (message.type !== 'agent') return false

  const quality = message.metadata?.responseQuality as { validation?: { pass?: boolean } } | undefined
  return !hasChatScratch(message.content)
    && quality?.validation?.pass !== false
    && !message.metadata?.toolsUsed?.includes('fallback')
    && !isLegacyChatFallback(message.content)
    && !/fallback response used after generation error|langchain processing failed, using fallback response/i.test(message.metadata?.reasoning ?? '')
}

export function forPublicChatMessage(message: MessageRecord): MessageRecord {
  if (!message.metadata && (message.type !== 'agent' || isUsableChatMessage(message))) return message
  const metadata = { ...message.metadata }
  if (metadata.chatTurn) {
    const { attemptId, ...publicState } = metadata.chatTurn
    void attemptId
    metadata.chatTurn = publicState
  }
  if (metadata.responseQuality && typeof metadata.responseQuality === 'object') {
    const publicQuality = { ...metadata.responseQuality } as Record<string, unknown>
    delete publicQuality.rawModelOutput
    metadata.responseQuality = publicQuality
  }
  if (message.type === 'agent' && !isUsableChatMessage(message)) {
    delete metadata.render
    delete metadata.reasoning
    metadata.chatOutputWithheld = true
    return { ...message, metadata, content: 'This archived reply failed final-answer checks.' }
  }
  if (metadata.reasoning && hasChatScratch(metadata.reasoning)) delete metadata.reasoning
  return { ...message, metadata }
}

export async function withoutRejectedChatSources(agentId: string, memories: MemoryRecord[]): Promise<MemoryRecord[]> {
  const references = (memory: MemoryRecord) => [...(memory.linkedMessageIds ?? []), ...(memory.evidenceRefs ?? [])]
  const linked = await MessageService.getMessagesByIds([...new Set(memories.flatMap(references))])
  const rejected = new Set(linked
    .filter((message) => message.agentId === agentId && !isUsableChatMessage(message))
    .map((message) => message.id))
  return memories.filter((memory) => {
    if (references(memory).some((id) => rejected.has(id))) return false
    const isConversationDerived = memory.type === 'artifact_summary'
      || memory.type === 'conversation_episode'
      || memory.type === 'conversation'
      || memory.origin === 'conversation'
    return !isConversationDerived || !hasChatScratch(memory.summary) && !hasChatScratch(memory.content)
  })
}
