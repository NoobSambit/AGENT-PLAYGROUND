import { createHash, randomUUID } from 'node:crypto'
import type { LLMProviderPreference } from '@/lib/llmConfig'
import {
  getLLMExecution,
  LLMRuntimeError,
  resolveLLMRuntime,
  type LLMExecutionReceipt,
  type LLMRequestRuntime,
} from '@/lib/llm/runtime'
import { getPersistenceMode, readsFromPostgres } from '@/lib/db/persistence'
import { MessageRepository } from '@/lib/repositories/messageRepository'
import { isUsableChatMessage } from './chatHistory'
import { type LLMConfig } from '@/lib/langchain/baseChain'
import { AgentChain, type AgentResponse } from '@/lib/langchain/agentChain'
import {
  AgentRecord,
  AgentStats,
  MessageRecord,
  type PromptGuidance,
  type ChatPromptState,
  type ChatTurnStage,
  type CreateMessageData,
} from '@/types/database'
import { AgentService } from './agentService'
import { agentStatsService } from './agentStatsService'
import { emotionalService } from './emotionalService'
import { MemoryService } from './memoryService'
import {
  extractScopedChatFacts, isRememberRequest, isScopedRecall, selectScopedChatFacts,
  type ScopedMemoryInput,
} from './scopedMemory'
import { MessageService } from './messageService'
import { PersonalityEventService } from './personalityEventService'
import { PersonalityService } from './personalityService'
import { LearningService } from './learningService'
import { buildMessageRenderData } from '@/lib/chat/rendering'
import { MemoryGraphService } from './memoryGraphService'
import { applyChatTurnQualityGate, type ChatTurnQualityReport } from './outputQuality/chatTurnQuality'
import type { MemoryRecord } from '@/types/database'
import {
  libraryContextMetadata,
  recordLibraryConsumerUsage,
  requestLibraryConsumerContext,
  shouldRequestLibraryContextForChat,
  type LibraryConsumerContext,
} from './libraryConsumerContext'
import { buildLibraryAnswerPrompt, libraryAnswerRequest, libraryPromptSource } from './libraryAnswer'
import { LibraryService } from './libraryService'

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'that', 'with', 'this', 'from',
  'have', 'will', 'your', 'about', 'what', 'when', 'where', 'which', 'who', 'why',
  'how', 'can', 'could', 'should', 'would', 'there', 'their', 'they', 'them', 'then',
  'than', 'into', 'onto', 'here', 'just', 'like', 'some', 'more', 'most', 'much',
  'been', 'being', 'also', 'able', 'make', 'made', 'does', 'did', 'done', 'want',
])

const QUESTION_PREFIXES = new Set([
  'what', 'why', 'how', 'when', 'where', 'who', 'which',
  'can', 'could', 'should', 'would', 'do', 'does', 'did', 'is', 'are', 'will', 'may', 'might',
])

const TURN_LEASE_MS = 5 * 60_000
const legacyLocks = new Map<string, Promise<void>>()

function messageIdForTurn(agentId: string, turnId: string, role: 'user' | 'agent'): string {
  const hash = createHash('sha256').update(JSON.stringify([agentId, turnId, role])).digest('hex')
  return `message_${hash.slice(0, 32)}`
}

async function withChatLock<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
  if (readsFromPostgres(getPersistenceMode())) return MessageRepository.withChatLock(agentId, operation)

  // The Firestore migration paths retain their primary store and use a local
  // guard until all accepted effects can share a canonical transaction.
  const previous = legacyLocks.get(agentId)
  let release!: () => void
  const ready = new Promise<void>((resolve) => { release = resolve })
  legacyLocks.set(agentId, ready)
  if (previous) await previous
  try {
    return await operation()
  } finally {
    release()
    if (legacyLocks.get(agentId) === ready) legacyLocks.delete(agentId)
  }
}

function extractTopicsFromText(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
  const words = cleaned.split(/\s+/).filter(Boolean)
  const topics: string[] = []

  for (const word of words) {
    if (word.length < 4) continue
    if (STOP_WORDS.has(word)) continue
    if (!topics.includes(word)) {
      topics.push(word)
    }
    if (topics.length >= 6) break
  }

  return topics
}

// Earlier answers and their memory summaries may describe a superseded run.
function asksForCurrentProfile(prompt: string) {
  return /\byour (?:current |active )?(?:psychological )?profile\b/i.test(prompt)
    && /\b(current(?:ly)?|active|right now|today)\b/i.test(prompt)
    && !/\b(previous|earlier|before|compare|changed?|history|used to)\b/i.test(prompt)
}

function isLikelyQuestion(text: string): boolean {
  if (text.includes('?')) return true
  const firstWord = text.trim().split(/\s+/)[0]?.toLowerCase()
  return Boolean(firstWord && QUESTION_PREFIXES.has(firstWord))
}

function normalizeStats(stats?: AgentStats): AgentStats {
  return agentStatsService.normalizeStats(stats)
}

export interface ChatTurnParams {
  agentId: string
  turnId: string
  prompt: string
  preference: LLMProviderPreference
}

interface ChatTurnSuccess {
  success: true
  turnId: string
  userMessage: MessageRecord
  agentMessage: MessageRecord
  agent: AgentRecord | null
  changedDomains: string[]
  staleDomains: string[]
  emotionSummary: {
    summary: string
    status: 'dormant' | 'active'
    dominantEmotion: string | null
    eventCount: number
  }
  response: AgentResponse
}

interface ChatTurnFailure {
  success: false
  turnId: string
  status: number
  stage: ChatTurnStage
  code: string
  error: string
  retryable: boolean
  repairCount: number
  userMessage?: MessageRecord
  execution?: LLMExecutionReceipt
}

type ChatTurnResult = ChatTurnSuccess | ChatTurnFailure
type NewFailure = Omit<ChatTurnFailure, 'success' | 'turnId' | 'userMessage' | 'retryable' | 'repairCount'> & {
  retryable?: boolean
  repairCount?: number
}

function rejected(turnId: string, failure: NewFailure, userMessage?: MessageRecord): ChatTurnFailure {
  return { success: false, turnId, retryable: true, repairCount: 0, ...failure, userMessage }
}

function inProgress(turnId: string, userMessage?: MessageRecord): ChatTurnFailure {
  return rejected(turnId, {
    stage: 'commit',
    status: 409,
    code: 'CHAT_TURN_IN_PROGRESS',
    error: 'This turn is still running. Check its status and retry if needed.',
  }, userMessage)
}

export class ChatTurnService {
  async runTurn({ agentId, turnId, prompt, preference }: ChatTurnParams): Promise<ChatTurnResult> {
    const userId = messageIdForTurn(agentId, turnId, 'user')
    const assistantId = messageIdForTurn(agentId, turnId, 'agent')
    const attemptId = randomUUID()
    const reservation = await withChatLock(agentId, async () => {
      const saved = await MessageService.getMessageById(userId)
      if (saved && (saved.content !== prompt || saved.agentId !== agentId || saved.type !== 'user')) {
        return rejected(turnId, {
          stage: 'preflight',
          status: 409,
          code: 'CHAT_TURN_CONFLICT',
          error: 'This turn key already belongs to another prompt. Start a new turn for different text.',
          retryable: false,
        })
      }
      if (saved?.metadata?.chatTurn?.status === 'completed') {
        const assistant = await MessageService.getMessageById(assistantId)
        if (assistant) return this.readAcceptedTurn(agentId, turnId, saved, assistant)
        return rejected(turnId, {
          stage: 'commit',
          status: 409,
          code: 'CHAT_TURN_UNAVAILABLE',
          error: 'The completed reply is no longer available.',
          retryable: false,
        }, saved)
      }
      const state = saved?.metadata?.chatTurn
      if (state?.status === 'pending' && Date.parse(state.leaseExpiresAt ?? '') > Date.now()) {
        return inProgress(turnId, saved ?? undefined)
      }
      const agent = await AgentService.getAgentById(agentId)
      if (!agent) {
        return rejected(turnId, {
          stage: 'preflight', status: 404, code: 'CHAT_AGENT_NOT_FOUND', error: 'Agent not found.', retryable: false,
        })
      }
      const pending: ChatPromptState = {
        id: turnId,
        status: 'pending',
        attemptId,
        leaseExpiresAt: new Date(Date.now() + TURN_LEASE_MS).toISOString(),
      }
      const userMessage = saved
        ? await this.updatePrompt(saved, pending)
        : await this.createMessage({ agentId, content: prompt, type: 'user', metadata: { chatTurn: pending } }, userId)
      return { agent, userMessage }
    })

    if ('success' in reservation) return reservation
    const { agent, userMessage } = reservation
    const fail = (failure: NewFailure) => this.failPrompt(agentId, userMessage, attemptId, failure)
    let providerInfo: LLMRequestRuntime
    try {
      providerInfo = await resolveLLMRuntime(preference)
    } catch (error) {
      if (error instanceof LLMRuntimeError) {
        return fail({ stage: 'preflight', status: error.status, code: error.code, error: error.message, execution: error.execution })
      }
      return fail({ stage: 'preflight', status: 503, code: 'CHAT_PREFLIGHT_FAILED', error: 'Model selection could not be checked. Retry the turn.' })
    }

    const sourceRequest = libraryAnswerRequest(prompt)
    let libraryContext: LibraryConsumerContext | undefined
    let blocks: PromptGuidance[] = []
    const promptGuidance: NonNullable<AgentResponse['promptGuidance']> = []
    const promptSources: NonNullable<LibraryConsumerContext['metadata']['libraryPromptSources']> = []
    const llmConfig: LLMConfig = {
      provider: providerInfo.provider,
      model: providerInfo.model,
      runtime: providerInfo,
      finalAnswer: true,
      timeoutMs: 45_000,
      onPrompt: (system, stage) => {
        promptGuidance.push({ stage, blocks: blocks.filter(block => system.includes(block.text)) })
        if (!libraryContext) return
        const sources = (libraryContext.packet?.items ?? [])
          .filter(item => system.includes(item.promptText))
          .map(libraryPromptSource)
        promptSources.push({ stage, sources })
      },
    }
    let conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>
    let scopedFacts: ScopedMemoryInput[]
    let response: AgentResponse
    const agentChain = AgentChain.getInstance(agentId)
    try {
      const [previous, memories] = await Promise.all([
        MessageService.getRecentMessagesByAgentId(agentId, 30),
        MemoryService.getScopedChatMemories(agentId),
      ])
      scopedFacts = extractScopedChatFacts(prompt, memories)
      const profileLookup = Boolean(agent.psychologicalProfile) && asksForCurrentProfile(prompt)
      const recalled = profileLookup ? [] : selectScopedChatFacts(prompt, memories)
      const scopedRecall = isScopedRecall(prompt, recalled) || scopedFacts.some(({ scope }) => scope === 'hypothetical')
      conversationHistory = previous
        .filter((message) => message.id !== userId && isUsableChatMessage(message))
        .slice(0, 10)
        .reverse()
        .map((message) => ({ role: message.type === 'user' ? 'user' : 'assistant', content: message.content }))

      if (scopedRecall || profileLookup || sourceRequest) conversationHistory = []
      const appraisal = emotionalService.appraiseConversationTurn({
        agent, userMessage: prompt, recentMessages: conversationHistory, linkedMessageId: userId,
      })
      if (sourceRequest || shouldRequestLibraryContextForChat(prompt)) {
        libraryContext = await requestLibraryConsumerContext({
          agentId,
          consumerFeature: 'chat',
          query: prompt,
          limit: 2,
          maxChars: 700,
          minConfidence: 0.6,
        })
      }
      response = await agentChain.generateResponse(prompt, conversationHistory, llmConfig, {
        captureGuidance: supplied => { blocks = supplied },
        emotionalProfile: agent.emotionalProfile,
        emotionalState: appraisal.emotionalState,
        libraryContext: libraryContext?.promptBlock,
        libraryAnswerPrompt: sourceRequest ? buildLibraryAnswerPrompt(sourceRequest, libraryContext?.packet?.promptText) : undefined,
        profileLookup,
        scopedMemory: { records: recalled, recall: scopedRecall, remember: isRememberRequest(prompt) },
      })
    } catch {
      return fail({
        stage: 'generation', status: 502, code: 'CHAT_GENERATION_FAILED',
        error: 'The model could not complete this turn. Retry the prompt.',
        execution: getLLMExecution(providerInfo, null),
      })
    }

    if (response.failure || response.toolsUsed?.includes('fallback')) {
      return fail({
        stage: 'generation',
        status: response.failure?.status ?? 502,
        code: response.failure?.code ?? 'CHAT_GENERATION_FAILED',
        error: response.failure?.message ?? 'The model could not complete this turn. Retry the prompt.',
        execution: getLLMExecution(providerInfo, null),
      })
    }

    let qualityGate: ChatTurnQualityReport
    try {
      qualityGate = await applyChatTurnQualityGate({
        prompt,
        response: response.response,
        execution: response.execution,
        finality: response.finality,
        sourcePrompt: response.sourcePrompt,
        llmConfig,
        conversationHistory,
        libraryAnswer: sourceRequest ? {
          request: sourceRequest,
          suppliedItems: () => (libraryContext?.packet?.items ?? []).filter(({ id }) =>
            promptSources.at(-1)?.sources.some(({ itemId }) => itemId === id)),
        } : undefined,
      })
    } catch {
      return fail({
        stage: 'validation', status: 502, code: 'CHAT_VALIDATOR_ERROR',
        error: 'The final answer could not be validated. Retry the prompt.',
        execution: getLLMExecution(providerInfo, null),
      })
    }
    if (!qualityGate.accepted) {
      return fail({
        stage: qualityGate.repairCount ? 'repair' : 'validation',
        status: 502,
        code: qualityGate.failureCode ?? 'CHAT_OUTPUT_BLOCKED',
        error: 'The model did not produce a complete final answer. Retry the prompt.',
        repairCount: qualityGate.repairCount,
        execution: getLLMExecution(providerInfo, null),
      })
    }

    try {
      return await withChatLock(agentId, async () => {
        const current = await MessageService.getMessageById(userId)
        if (current?.metadata?.chatTurn?.attemptId !== attemptId) return inProgress(turnId, current ?? undefined)
        const currentAgent = await AgentService.getAgentById(agentId)
        if (!currentAgent) throw new Error('Chat agent disappeared before acceptance')
        if (sourceRequest && qualityGate.libraryCitation &&
          !await LibraryService.isCurrentChatCitation(agentId, qualityGate.libraryCitation)) {
          qualityGate = { ...qualityGate, libraryCitation: undefined,
            finalResponse: sourceRequest.abstention, rawModelOutput: sourceRequest.abstention }
        }
        if (libraryContext) {
          libraryContext.metadata.libraryPromptSources = promptSources
          if (sourceRequest) {
            const citation = qualityGate.libraryCitation
            libraryContext.metadata.libraryCitations = citation ? [libraryPromptSource(citation)] : []
            libraryContext.metadata.libraryAnswerStatus = citation ? 'supported' : 'abstained'
          }
        }
        const accepted: AgentResponse = {
          ...response,
          promptGuidance,
          response: qualityGate.finalResponse,
          execution: qualityGate.execution,
          finality: qualityGate.finality,
          qualityGate,
          personalityAnalyses: await agentChain.analyzeAcceptedResponse(prompt, qualityGate.finalResponse),
        }
        return this.commitAcceptedTurn({
          agent: currentAgent, assistantId, turnId, prompt, userMessage: current,
          response: accepted, conversationHistory, libraryContext, providerInfo, scopedFacts,
        })
      })
    } catch {
      return fail({
        stage: 'commit', status: 503, code: 'CHAT_COMMIT_FAILED',
        error: 'The accepted turn could not be saved. Retry the prompt.',
        execution: getLLMExecution(providerInfo, null),
      })
    }
  }

  private async failPrompt(
    agentId: string,
    userMessage: MessageRecord,
    attemptId: string,
    failure: NewFailure,
  ): Promise<ChatTurnFailure> {
    const turnId = userMessage.metadata!.chatTurn!.id
    return withChatLock(agentId, async () => {
      const current = await MessageService.getMessageById(userMessage.id)
      if (current?.metadata?.chatTurn?.attemptId !== attemptId) return inProgress(turnId, current ?? undefined)
      const result = rejected(turnId, failure)
      const saved = await this.updatePrompt(current, {
        id: turnId,
        status: 'failed',
        stage: result.stage,
        code: result.code,
        error: result.error,
        retryable: result.retryable,
        repairCount: result.repairCount,
        execution: result.execution,
      })
      return { ...result, userMessage: saved }
    })
  }

  private async updatePrompt(message: MessageRecord, chatTurn: ChatPromptState): Promise<MessageRecord> {
    const metadata = { ...message.metadata, chatTurn }
    if (!await MessageService.updateMessage(message.id, { metadata })) {
      throw new Error('Chat prompt status could not be saved')
    }
    return { ...message, metadata }
  }

  private async readAcceptedTurn(
    agentId: string, turnId: string, userMessage: MessageRecord, agentMessage: MessageRecord,
  ): Promise<ChatTurnSuccess> {
    const agent = await AgentService.getAgentById(agentId)
    const metadata = agentMessage.metadata
    const outcome = metadata?.chatTurnOutcome
    return {
      success: true, turnId, userMessage, agentMessage, agent,
      changedDomains: outcome?.changedDomains ?? ['chat'],
      staleDomains: outcome?.staleDomains ?? [],
      response: {
        response: agentMessage.content,
        reasoning: metadata?.reasoning,
        toolsUsed: metadata?.toolsUsed,
        memoryUsed: metadata?.memoryUsed,
        memoryFactIds: metadata?.memoryFactIds,
      },
      emotionSummary: outcome?.emotionSummary ?? {
        summary: typeof metadata?.emotionSummary === 'string' ? metadata.emotionSummary : '',
        status: agent?.emotionalState?.status ?? 'dormant',
        dominantEmotion: agent?.emotionalState?.dominantEmotion ?? null,
        eventCount: metadata?.emotionEvents?.length ?? 0,
      },
    }
  }

  private async commitAcceptedTurn({
    agent, assistantId, turnId, prompt, userMessage, response, conversationHistory, providerInfo, libraryContext, scopedFacts,
  }: {
    agent: AgentRecord
    assistantId: string
    turnId: string
    prompt: string
    userMessage: MessageRecord
    response: AgentResponse
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>
    providerInfo: LLMRequestRuntime
    libraryContext?: LibraryConsumerContext
    scopedFacts: ScopedMemoryInput[]
  }): Promise<ChatTurnSuccess> {
    const agentId = agent.id
    const storedFacts = await MemoryService.storeScopedChatFacts(userMessage, scopedFacts)
    const semanticMemories = await this.persistSemanticMemories({
      agentId,
      prompt,
      response: response.response,
      linkedMessageIds: [userMessage.id, assistantId],
      qualityBlockers: response.qualityGate?.blockerReasons || [],
      scopedFacts,
    })
    if (isRememberRequest(prompt) && !libraryContext?.metadata.libraryAnswerStatus) {
      const saved = storedFacts.length || semanticMemories.some((memory) => memory.metadata?.extractionSource === 'user_prompt')
      const receipt = saved ? 'Saved to Memory.'
        : response.memoryFactIds?.length ? 'Already saved in Memory.' : 'No new detail was saved to Memory.'
      response = { ...response, response: `${response.response.trimEnd()}

${receipt}` }
    }

    const activeDreamImpression = response.promptGuidance?.flatMap(call => call.blocks).find(block => block.kind === 'impression')
    const appraisal = emotionalService.appraiseConversationTurn({
      agent, userMessage: prompt, recentMessages: conversationHistory, linkedMessageId: userMessage.id,
    })
    const finalizedEmotion = await emotionalService.finalizeConversationTurn({
      agent,
      userMessage: prompt,
      agentResponse: response.response,
      provisionalState: appraisal.emotionalState,
      emotionalHistory: appraisal.emotionalHistory,
      providerInfo,
      linkedMessageId: assistantId,
      shouldReflect: appraisal.shouldReflect,
    })

    const execution = getLLMExecution(providerInfo, response.execution?.executed ?? null)
    let agentMessage = await this.createMessage({
      agentId,
      content: response.response,
      type: 'agent',
      metadata: {
        langchain: true,
        reasoning: response.reasoning,
        toolsUsed: response.toolsUsed,
        memoryUsed: response.memoryUsed,
        memoryFactIds: response.memoryFactIds,
        model: execution?.executed?.model,
        provider: execution?.executed?.provider,
        execution,
        chatTurn: { id: turnId, status: 'completed' },
        ...libraryContextMetadata(libraryContext),
        responseQuality: response.qualityGate ? {
          promptVersion: response.qualityGate.promptVersion,
          repaired: response.qualityGate.repaired,
          repairCount: response.qualityGate.repairCount,
          blockerReasons: response.qualityGate.blockerReasons,
          warnings: response.qualityGate.warnings,
          styleSignals: response.qualityGate.styleSignals,
          validation: response.qualityGate.validation,
          finality: response.qualityGate.finality,
        } : undefined,
        emotionSummary: emotionalService.getEmotionalSummary(
          finalizedEmotion.emotionalState,
          agent.emotionalProfile
        ),
        emotionEvents: finalizedEmotion.events.map((event) => ({
          emotion: event.emotion,
          delta: event.delta,
          phase: event.phase,
          source: event.source,
        })),
        promptGuidance: response.promptGuidance,
        ...(activeDreamImpression ? {
          dreamImpression: {
            sourceDreamId: activeDreamImpression.sourceDreamId,
            behaviorTilt: activeDreamImpression.behaviorTilt,
            expiresAt: activeDreamImpression.expiresAt,
          },
        } : {}),
      },
    }, assistantId)

    if (libraryContext?.promptBlock) {
      const { libraryCitations, libraryPromptSources } = libraryContext.metadata
      const supplied = [...new Map(libraryPromptSources?.flatMap(({ sources }) =>
        sources.map((source) => [source.itemId, source] as const))).values()]
      libraryContext = await recordLibraryConsumerUsage({
        agentId,
        context: libraryContext,
        consumerSourceId: agentMessage.id,
        promptSources: libraryCitations ?? supplied,
        citedItemIds: libraryCitations?.map(({ itemId }) => itemId),
      })
      agentMessage = {
        ...agentMessage,
        metadata: {
          ...(agentMessage.metadata || {}),
          ...libraryContextMetadata(libraryContext),
        },
      }
      await MessageService.updateMessage(agentMessage.id, { metadata: agentMessage.metadata })
    }

    const createdMemory = await MemoryService.createMemory({
      agentId,
      type: 'conversation_episode',
      content: `User: ${prompt}\nAssistant: ${response.response}`,
      summary: this.generateConversationMemorySummary(prompt, scopedFacts),
      keywords: this.extractConversationKeywords(prompt, response.response),
      importance: this.calculateConversationMemoryImportance(prompt, response.response),
      context: 'Regular conversation',
      origin: 'conversation',
      linkedMessageIds: [userMessage.id, agentMessage.id],
      evidenceRefs: [userMessage.id, agentMessage.id],
      metadata: {
        inputLength: prompt.length,
        outputLength: response.response.length,
        toolsUsed: response.toolsUsed?.length ? response.toolsUsed : undefined,
        reasoning: response.reasoning?.substring(0, 200),
      },
    })

    if (!createdMemory) throw new Error('Accepted conversation episode could not be saved')
    await this.updateMemoryGraph([createdMemory, ...storedFacts, ...semanticMemories])

    if (finalizedEmotion.events.length > 0) {
      const semanticThemes = semanticMemories
        .map((memory) => memory.canonicalValue || memory.summary)
        .filter(Boolean)
        .slice(0, 4)

      finalizedEmotion.events.forEach((event) => {
        event.metadata = {
          ...(event.metadata || {}),
          semanticThemes,
          semanticMemoryIds: semanticMemories.map((memory) => memory.id),
          qualityBlockers: response.qualityGate?.blockerReasons || [],
        }
      })
    }

    const updatedStats = this.updateStatsForTurn(
      agent,
      prompt,
      response.response,
      appraisal.events.length + finalizedEmotion.events.length
    )
    const nextInteractionCount = (agent.totalInteractions || 0) + 1
    const personalityUpdate = response.personalityAnalyses?.length
      ? PersonalityService.preparePersonalityUpdate(agent, response.personalityAnalyses)
      : null

    const updated = await AgentService.updateAgent(agentId, {
      emotionalProfile: agent.emotionalProfile,
      emotionalState: finalizedEmotion.emotionalState,
      emotionalHistory: finalizedEmotion.emotionalHistory,
      stats: updatedStats,
      dynamicTraits: personalityUpdate?.traitUpdates,
      totalInteractions: personalityUpdate?.interactionCount ?? nextInteractionCount,
    })

    if (!updated) throw new Error('Accepted agent state could not be saved')

    if (personalityUpdate) {
      await PersonalityEventService.createEvent({
        agentId,
        source: 'conversation',
        trigger: 'chat_turn',
        summary: personalityUpdate.summary,
        traitDeltas: this.buildTraitDeltas(personalityUpdate),
        beforeTraits: personalityUpdate.previousTraitUpdates,
        afterTraits: personalityUpdate.traitUpdates,
        linkedMessageIds: [userMessage.id, agentMessage.id],
        metadata: {
          analyses: personalityUpdate.analysis,
        },
      })
    }

    const learningResult = await LearningService.processChatTurn({
      agentId,
      prompt,
      response: response.response,
      userMessage,
      agentMessage,
      toolsUsed: response.toolsUsed,
      memoryUsed: response.memoryUsed,
      emotionalContext: finalizedEmotion.emotionalState.dominantEmotion || 'trust',
    })

    const updatedAgent = await AgentService.getAgentById(agentId)
    const changedDomains = [
      'chat',
      'emotion',
      'stats',
      ...(learningResult ? ['learning'] : []),
      ...(createdMemory || storedFacts.length > 0 || semanticMemories.length > 0 ? ['memory'] : []),
      ...(personalityUpdate ? ['profile_traits'] : []),
      ...(libraryContext?.metadata.libraryUsageRecordedAt ? ['library'] : []),
    ]
    const staleDomains = [
      ...(createdMemory || storedFacts.length > 0 || semanticMemories.length > 0 ? ['memory', 'timeline'] : []),
      ...(personalityUpdate ? ['profile_analysis'] : []),
      ...(libraryContext?.metadata.libraryUsageRecordedAt ? ['library'] : []),
    ]
    const emotionSummary = {
      summary: emotionalService.getEmotionalSummary(
        finalizedEmotion.emotionalState,
        updatedAgent?.emotionalProfile || agent.emotionalProfile
      ),
      status: finalizedEmotion.emotionalState.status,
      dominantEmotion: finalizedEmotion.emotionalState.dominantEmotion,
      eventCount: appraisal.events.length + finalizedEmotion.events.length,
    }

    agentMessage = {
      ...agentMessage,
      metadata: {
        ...(agentMessage.metadata || {}),
        chatTurnOutcome: {
          version: 1,
          changedDomains,
          staleDomains,
          completedAt: new Date().toISOString(),
          emotionSummary,
        },
      },
    }
    if (!await MessageService.updateMessage(agentMessage.id, { metadata: agentMessage.metadata })) {
      throw new Error('Accepted turn metadata could not be saved')
    }
    const completedPrompt = await this.updatePrompt(userMessage, { id: turnId, status: 'completed' })

    return {
      success: true,
      turnId,
      userMessage: completedPrompt,
      agentMessage,
      agent: updatedAgent,
      changedDomains,
      staleDomains,
      emotionSummary,
      response,
    }
  }

  private async createMessage(messageData: CreateMessageData, id: string): Promise<MessageRecord> {
    const metadata = {
      ...messageData.metadata,
      format: messageData.type === 'agent' || messageData.type === 'system'
        ? 'markdown-v1' as const
        : 'plain-text-v1' as const,
      render: messageData.type === 'agent' || messageData.type === 'system'
        ? buildMessageRenderData(messageData.content)
        : undefined,
    }

    const message = await MessageService.createMessage({ ...messageData, metadata }, id)
    if (!message) throw new Error(`Failed to create ${messageData.type} message`)
    return message
  }

  private async updateMemoryGraph(memories: MemoryRecord[]): Promise<void> {
    for (const memory of memories) {
      try {
        await MemoryGraphService.processNewMemory(memory)
      } catch (error) {
        console.error('Memory graph update failed:', error)
      }
    }
  }

  private updateStatsForTurn(
    agent: AgentRecord,
    userPrompt: string,
    agentResponse: string,
    emotionalEventsCreated: number
  ): AgentStats {
    const baseStats = normalizeStats(agent.stats)
    const hadMessages = baseStats.totalMessages > 0
    const previousLastActive = baseStats.lastActiveDate
    const today = new Date().toISOString().split('T')[0]

    let stats = agentStatsService.updateStatsFromInteraction(baseStats, {
      messageContent: userPrompt,
      isUserMessage: true,
      topics: extractTopicsFromText(userPrompt),
      isQuestion: isLikelyQuestion(userPrompt),
      emotionsDetected: emotionalEventsCreated,
    })

    if (!hadMessages || previousLastActive !== today) {
      stats = agentStatsService.startConversation(stats)
    }

    stats = agentStatsService.updateStatsFromInteraction(stats, {
      messageContent: agentResponse,
      isUserMessage: false,
      topics: extractTopicsFromText(agentResponse),
      isHelpful: agentResponse.trim().length >= 40,
    })

    return agentStatsService.updateLongestConversation(stats, stats.totalMessages)
  }

  private generateConversationMemorySummary(input: string, facts: ScopedMemoryInput[]): string {
    if (facts.length) return facts.map((fact) => `${fact.subject}: ${fact.value}`).join(' • ').slice(0, 140)
    const keyPhrases = input.trim().replace(/\s+/g, ' ')

    return keyPhrases.length > 100
      ? `${keyPhrases.substring(0, 97)}...`
      : keyPhrases
  }

  private extractConversationKeywords(input: string, output: string): string[] {
    const text = `${input} ${output}`.toLowerCase()
    const keywords: string[] = []
    const questionWords = ['what', 'how', 'why', 'when', 'where', 'who', 'which']

    questionWords.forEach((word) => {
      if (text.includes(word)) {
        keywords.push(word)
      }
    })

    const sentences = text.split(/[.!?]+/)
    sentences.forEach((sentence) => {
      const words = sentence
        .split(' ')
        .filter((word) => (
          word.length > 3
          && !['the', 'and', 'for', 'are', 'but', 'not', 'you', 'that', 'with', 'they', 'have', 'this', 'will', 'from']
            .includes(word.toLowerCase())
        ))

      keywords.push(...words.slice(0, 3))
    })

    return [...new Set(keywords)].slice(0, 10)
  }

  private calculateConversationMemoryImportance(input: string, output: string): number {
    let importance = 5

    if (input.length > 100 || output.length > 200) {
      importance += 2
    }

    if (input.includes('?')) {
      importance += 1
    }

    return Math.min(10, importance)
  }

  private async persistSemanticMemories(params: {
    agentId: string
    prompt: string
    response: string
    linkedMessageIds: string[]
    qualityBlockers: string[]
    scopedFacts: ScopedMemoryInput[]
  }): Promise<MemoryRecord[]> {
    const abstractions = this.extractSemanticMemories(params.prompt, params.response, params.scopedFacts)
    if (abstractions.length === 0) {
      return []
    }

    const stored: MemoryRecord[] = []

    for (const abstraction of abstractions) {
      const sourceIds = abstraction.source === 'user_prompt' ? params.linkedMessageIds.slice(0, 1) : params.linkedMessageIds
      const memory = await MemoryService.upsertSemanticMemory({
        agentId: params.agentId,
        type: abstraction.type,
        canonicalKey: abstraction.canonicalKey,
        canonicalValue: abstraction.canonicalValue,
        content: abstraction.content,
        summary: abstraction.summary,
        keywords: abstraction.keywords,
        importance: abstraction.importance,
        confidence: abstraction.confidence,
        context: abstraction.context,
        linkedMessageIds: sourceIds,
        evidenceRefs: sourceIds,
        metadata: {
          semanticCategory: abstraction.type,
          extractionSource: abstraction.source,
          qualityBlockers: params.qualityBlockers,
        },
      })

      if (memory) {
        stored.push(memory)
      }
    }

    return stored
  }

  private extractSemanticMemories(prompt: string, response: string, scopedFacts: ScopedMemoryInput[]): Array<{
    type: Extract<MemoryRecord['type'], 'preference' | 'project' | 'relationship' | 'identity' | 'operating_constraint' | 'artifact_summary' | 'tension_snapshot'>
    canonicalKey: string
    canonicalValue: string
    content: string
    summary: string
    keywords: string[]
    importance: number
    confidence: number
    context: string
    source: 'user_prompt' | 'assistant_response'
  }> {
    const abstractions: Array<{
      type: Extract<MemoryRecord['type'], 'preference' | 'project' | 'relationship' | 'identity' | 'operating_constraint' | 'artifact_summary' | 'tension_snapshot'>
      canonicalKey: string
      canonicalValue: string
      content: string
      summary: string
      keywords: string[]
      importance: number
      confidence: number
      context: string
      source: 'user_prompt' | 'assistant_response'
    }> = []

    const normalizedPrompt = prompt.trim()
    const promptLower = normalizedPrompt.toLowerCase()
    if (scopedFacts.some((fact) => fact.scope === 'hypothetical') && !scopedFacts.some((fact) => fact.scope !== 'hypothetical')) {
      return []
    }
    const scopedPreferences = scopedFacts.filter((fact) => fact.scope === 'preference')
    const overlapsScopedPreference = (match: RegExpMatchArray) => scopedPreferences.some((fact) => {
      const start = match.index ?? 0
      return start < fact.start + fact.text.length && fact.start < start + match[0].length
    })

    const pushAbstraction = (entry: typeof abstractions[number]) => {
      if (!entry.canonicalValue) return
      if (abstractions.some((existing) => existing.canonicalKey === entry.canonicalKey)) return
      abstractions.push(entry)
    }

    const splitPreferenceSegments = (value: string) => value
      .split(/\s*,\s*|\s+(?:and|but)\s+/i)
      .map((entry) => this.normalizeFactValue(entry))
      .filter((entry) => entry.length >= 4 && entry.length <= 100)

    const isPositivePreferenceClause = (value: string) => /\bi\s+(?:respond|prefer|need|want|work|write|create|focus)\b/i.test(value)
    const isNarrativePreference = (value: string) => (
      value.length > 80
      || /\b(?:but|when|while|although|because|even though|instead of)\b/i.test(value)
    )
    const creativePreferenceContext = /\b(?:creative work|fiction|story|stories|art|artistic|aesthetic|theme|themes|motif|motifs|character|characters|novel|poem|film|redemption arcs|cliches|imagery)\b/i.test(normalizedPrompt)

    const nameMatch = normalizedPrompt.match(/\bmy name is\s+([A-Za-z][A-Za-z'-]+(?:\s+[A-Za-z][A-Za-z'-]+){0,2})/i)
    if (nameMatch) {
      const name = this.normalizeFactValue(nameMatch[1])
      pushAbstraction({
        type: 'identity',
        canonicalKey: 'identity:user_name',
        canonicalValue: name,
        content: `The user identifies themself as ${name}.`,
        summary: `Identity: user name is ${name}`,
        keywords: [name.toLowerCase(), 'identity', 'name'],
        importance: 10,
        confidence: 0.96,
        context: 'User identity',
        source: 'user_prompt',
      })
    }

    const roleMatch = normalizedPrompt.match(/\b(?:i am|i'm|im)\s+(?:a|an)\s+([^.!?\n]+)/i)
    if (roleMatch) {
      const role = this.normalizeFactValue(roleMatch[1])
      pushAbstraction({
        type: 'identity',
        canonicalKey: `identity:role:${this.slugify(role)}`,
        canonicalValue: role,
        content: `The user describes themself as ${role}.`,
        summary: `Identity: ${role}`,
        keywords: [...extractTopicsFromText(role), 'identity'],
        importance: 8,
        confidence: 0.78,
        context: 'User self-description',
        source: 'user_prompt',
      })
    }

    const projectPatterns = [
      /\b(?:i am|i'm|im)?\s*(?:building|working on|creating|launching|developing|shipping)\s+([^.!?\n]+)/i,
      /\bmy project is\s+([^.!?\n]+)/i,
    ]
    for (const pattern of projectPatterns) {
      const match = normalizedPrompt.match(pattern)
      if (!match) continue
      const project = this.normalizeFactValue(match[1].replace(/\b(today|right now|currently)\b/gi, '').trim())
      pushAbstraction({
        type: 'project',
        canonicalKey: `project:${this.slugify(project)}`,
        canonicalValue: project,
        content: `The user is working on ${project}.`,
        summary: `Project: ${project}`,
        keywords: [...extractTopicsFromText(project), 'project'],
        importance: 9,
        confidence: 0.86,
        context: 'Current user project',
        source: 'user_prompt',
      })
      break
    }

    const preferencePatterns: Array<{ regex: RegExp; prefix: string }> = [
      { regex: /\bi\s+prefer\s+([^.!?\n]{3,100})/i, prefix: 'preference' },
      { regex: /\b(?:be|keep|stay|make it|answer)\s+(more\s+)?(direct|brief|concise|blunt|to the point)/i, prefix: 'style' },
      { regex: /\bno fluff\b/i, prefix: 'style' },
    ]
    for (const { regex, prefix } of preferencePatterns) {
      const match = normalizedPrompt.match(regex)
      if (!match || overlapsScopedPreference(match)) continue
      const preference = this.normalizeFactValue((match[2] || match[1] || match[0]).replace(/^more\s+/i, ''))
      if (prefix === 'preference' && isNarrativePreference(preference)) continue
      pushAbstraction({
        type: 'preference',
        canonicalKey: `${prefix}:${this.slugify(preference)}`,
        canonicalValue: preference,
        content: `The user prefers ${preference}.`,
        summary: `Preference: ${preference}`,
        keywords: [...extractTopicsFromText(preference), 'preference', 'style'],
        importance: prefix === 'style' ? 9 : 7,
        confidence: 0.9,
        context: 'User preference',
        source: 'user_prompt',
      })
    }

    // Feedback style preferences (blunt feedback, honest criticism, etc.)
    const feedbackStylePatterns: Array<{ regex: RegExp; style: string; antiStyle: string }> = [
      { regex: /\b(?:i want|give me|i need|i prefer)\s+(?:blunt|honest|real|raw|harsh|brutal|candid|frank|tough)\s+(?:feedback|criticism|critique|assessment|truth)/i, style: 'blunt feedback over encouragement', antiStyle: 'soft encouragement' },
      { regex: /\bdon'?t\s+(?:sugarcoat|soften|coddle|be nice about)\b/i, style: 'unfiltered directness', antiStyle: 'sugarcoating' },
      { regex: /\b(?:calm accountability|not hype)\b/i, style: 'calm accountability over hype', antiStyle: 'hype' },
      { regex: /\b(?:i want|give me|i need)\s+(?:encouragement|validation|support|reassurance)\b/i, style: 'encouragement and reassurance', antiStyle: 'harsh criticism' },
    ]
    for (const { regex, style, antiStyle } of feedbackStylePatterns) {
      const match = normalizedPrompt.match(regex)
      if (!match || overlapsScopedPreference(match)) continue
      const content = style.includes(' over ') || style.includes(antiStyle)
        ? `The user explicitly prefers ${style}.`
        : `The user explicitly prefers ${style} over ${antiStyle}.`
      pushAbstraction({
        type: 'preference',
        canonicalKey: `style:feedback-style:${this.slugify(style)}`,
        canonicalValue: style,
        content,
        summary: `Feedback preference: ${style}`,
        keywords: ['feedback', 'style', 'preference', ...extractTopicsFromText(style)],
        importance: 9,
        confidence: 0.94,
        context: 'User feedback style preference',
        source: 'user_prompt',
      })
    }

    // Anti-preferences (things the user explicitly dislikes)
    const antiPreferencePatterns: Array<{ regex: RegExp; extractGroup: number }> = [
      { regex: /\b(?:i (?:hate|dislike|can't stand|detest|loathe|despise))\s+([^.!?\n]{3,100})/i, extractGroup: 1 },
      { regex: /\b(?:don'?t (?:like|want|give me|use))\s+([^.!?\n]{3,80})/i, extractGroup: 1 },
      { regex: /\b(?:sick of|tired of|fed up with|bored (?:of|by|with))\s+([^.!?\n]{3,80})/i, extractGroup: 1 },
      { regex: /\b(?:stop|quit|enough with|no more)\s+([^.!?\n]{3,80})/i, extractGroup: 1 },
    ]
    for (const { regex, extractGroup } of antiPreferencePatterns) {
      const match = normalizedPrompt.match(regex)
      if (!match) continue
      const rawDislike = this.normalizeFactValue(match[extractGroup])
      const dislikeSegments = splitPreferenceSegments(rawDislike)
        .filter((entry) => !isPositivePreferenceClause(entry))
      const normalizedDislikes = dislikeSegments.length > 0
        ? dislikeSegments
        : (isPositivePreferenceClause(rawDislike) ? [] : [rawDislike])

      for (const dislike of normalizedDislikes) {
        if (dislike.length < 4 || dislike.length > 100) continue
        const antiPreferenceContext = creativePreferenceContext ? 'Creative/aesthetic anti-preference' : 'User anti-preference'
        const antiPreferenceSummary = creativePreferenceContext
          ? `Aesthetic anti-preference: dislikes ${dislike}`
          : `Anti-preference: dislikes ${dislike}`
        pushAbstraction({
          type: 'preference',
          canonicalKey: `anti-preference:${this.slugify(dislike)}`,
          canonicalValue: `dislikes ${dislike}`,
          content: `The user explicitly dislikes ${dislike}.`,
          summary: antiPreferenceSummary,
          keywords: [
            ...extractTopicsFromText(dislike),
            'anti-preference',
            'dislike',
            ...(creativePreferenceContext ? ['aesthetic', 'creative', 'taste'] : []),
          ],
          importance: 8,
          confidence: 0.88,
          context: antiPreferenceContext,
          source: 'user_prompt',
        })
      }
    }

    // Work-style and productivity patterns (best writing time, work habits)
    const workStylePatterns: Array<{ regex: RegExp; extractGroup: number; context: string }> = [
      { regex: /\b(?:i (?:write|work|code|think|create|focus) best)\s+(?:at|in|during|late at)\s+([^.!?\n]{3,60})/i, extractGroup: 1, context: 'Best working time' },
      { regex: /\b(?:my best (?:writing|working|creative|focus) (?:time|hours?))\s+(?:is|are)\s+([^.!?\n]{3,60})/i, extractGroup: 1, context: 'Best working time' },
      { regex: /\b(?:late at night|early morning|in the evening|after midnight)\b/i, extractGroup: 0, context: 'Preferred work schedule' },
    ]
    for (const { regex, extractGroup, context } of workStylePatterns) {
      const match = normalizedPrompt.match(regex)
      if (!match) continue
      const workStyle = this.normalizeFactValue(match[extractGroup])
      pushAbstraction({
        type: 'preference',
        canonicalKey: `work-style:${this.slugify(workStyle)}`,
        canonicalValue: workStyle,
        content: `${context}: ${workStyle}.`,
        summary: `Work style: ${workStyle}`,
        keywords: [...extractTopicsFromText(workStyle), 'work-style', 'productivity'],
        importance: 7,
        confidence: 0.82,
        context,
        source: 'user_prompt',
      })
    }

    // Aesthetic preferences (writing taste, creative values)
    const aestheticPatterns: Array<{ regex: RegExp; extractGroup: number }> = [
      { regex: /\bfor\s+(?:creative|writing|artistic)\s+work,\s*i am drawn to\s+([^.!?\n]{3,160})/i, extractGroup: 1 },
      { regex: /\b(?:i (?:love|value|admire|appreciate|enjoy|am drawn to))\s+(?:writing|stories|fiction|art|music|design|work)\s+(?:that|which|where)\s+([^.!?\n]{3,120})/i, extractGroup: 1 },
      { regex: /\b(?:my (?:writing|creative|artistic|aesthetic) (?:taste|preference|style|sensibility))\s+(?:is|leans|favors)\s+([^.!?\n]{3,100})/i, extractGroup: 1 },
      { regex: /\b(?:i (?:like|prefer|lean toward|gravitate to))\s+(?:dark|messy|raw|gritty|ambiguous|quiet|loud|clean|sparse|dense)\s+([^.!?\n]{3,80})/i, extractGroup: 0 },
    ]
    for (const { regex, extractGroup } of aestheticPatterns) {
      const match = normalizedPrompt.match(regex)
      if (!match) continue
      const aesthetic = this.normalizeFactValue(match[extractGroup])
      if (aesthetic.length < 4) continue
      pushAbstraction({
        type: 'preference',
        canonicalKey: `aesthetic:${this.slugify(aesthetic)}`,
        canonicalValue: aesthetic,
        content: `Aesthetic preference: ${aesthetic}.`,
        summary: `Aesthetic: ${aesthetic}`,
        keywords: [...extractTopicsFromText(aesthetic), 'aesthetic', 'creative', 'taste'],
        importance: 8,
        confidence: 0.84,
        context: 'Creative/aesthetic preference',
        source: 'user_prompt',
      })
    }

    const motifMatch = normalizedPrompt.match(/\b(?:drawn to|obsessed with|keep returning to|always come back to)\s+([^.!?\n]{8,180})/i)
    if (motifMatch) {
      const motifs = motifMatch[1]
        .split(/\s*,\s*|\s+and\s+/i)
        .map((entry) => this.normalizeFactValue(entry))
        .filter((entry) => entry.length >= 3 && entry.length <= 60)

      const summarizedMotifs = motifs.slice(0, 5)
      if (summarizedMotifs.length > 1) {
        const motifValue = summarizedMotifs.join(', ')
        pushAbstraction({
          type: 'preference',
          canonicalKey: `aesthetic:${this.slugify(motifValue)}`,
          canonicalValue: motifValue,
          content: `Recurring creative motifs: ${motifValue}.`,
          summary: `Creative themes: ${motifValue}`,
          keywords: [...summarizedMotifs.flatMap((entry) => extractTopicsFromText(entry)), 'aesthetic', 'motifs', 'creative'],
          importance: 8,
          confidence: 0.9,
          context: 'Recurring creative motifs',
          source: 'user_prompt',
        })
      }
    }

    const relationshipMatch = normalizedPrompt.match(/\bmy\s+(manager|wife|husband|partner|friend|boss|client|cofounder|co-founder|teammate|team|mentor)\b([^.!?\n]*)/i)
    if (relationshipMatch) {
      const counterpart = this.normalizeFactValue(`${relationshipMatch[1]}${relationshipMatch[2] || ''}`)
      pushAbstraction({
        type: 'relationship',
        canonicalKey: `relationship:${this.slugify(counterpart)}`,
        canonicalValue: counterpart,
        content: `The user referenced an active relationship with ${counterpart}.`,
        summary: `Relationship: ${counterpart}`,
        keywords: [...extractTopicsFromText(counterpart), 'relationship'],
        importance: 7,
        confidence: 0.72,
        context: 'Relevant counterpart in the user context',
        source: 'user_prompt',
      })
    }

    const constraintMatch = normalizedPrompt.match(/\b(?:can\'t|cannot|must|need to|only have|within|without)\s+([^.!?\n]{4,120})/i)
    if (constraintMatch && !overlapsScopedPreference(constraintMatch)) {
      const constraint = this.normalizeFactValue(constraintMatch[1])
      pushAbstraction({
        type: 'operating_constraint',
        canonicalKey: `constraint:${this.slugify(constraint)}`,
        canonicalValue: constraint,
        content: `The user is operating under this constraint: ${constraint}.`,
        summary: `Constraint: ${constraint}`,
        keywords: [...extractTopicsFromText(constraint), 'constraint'],
        importance: 8,
        confidence: 0.74,
        context: 'User-stated operating constraint',
        source: 'user_prompt',
      })
    }

    const tensionPatterns = [
      /\b(?:a real tension for me|the real tension for me|the real tension is)\s*:\s*([^.!?\n]+)/i,
      /\b(?:i'm|i am)\s+(stuck|torn|conflicted)\s+between\s+([^.!?\n]+)/i,
      /\b(?:worried|anxious|torn)\s+about\s+([^.!?\n]+)/i,
      /\b(?:the tension between|caught between|torn between)\s+([^.!?\n]+)/i,
      /\b(?:i want to (?:be|seem|look))\s+([^.!?\n]{3,80})\s+(?:but|yet|while|even though)\s+([^.!?\n]{3,80})/i,
    ]
    for (const pattern of tensionPatterns) {
      const match = normalizedPrompt.match(pattern)
      if (!match) continue
      const tension = this.normalizeFactValue(match[2] || match[1] || '')
      pushAbstraction({
        type: 'tension_snapshot',
        canonicalKey: `tension:${this.slugify(tension)}`,
        canonicalValue: tension,
        content: `Current tension: ${tension}.`,
        summary: `Tension: ${tension}`,
        keywords: [...extractTopicsFromText(tension), 'tension'],
        importance: 8,
        confidence: 0.76,
        context: 'Current user tension or tradeoff',
        source: 'user_prompt',
      })
      break
    }

    if (
      !isScopedRecall(prompt, [])
      && /\b(build|create|write|draft|outline|plan|ship|design|refactor)\b/.test(promptLower)
      && response.trim().length >= 80
    ) {
      const artifactSummary = response
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180)
      pushAbstraction({
        type: 'artifact_summary',
        canonicalKey: `artifact:${this.slugify(prompt.slice(0, 80))}`,
        canonicalValue: artifactSummary,
        content: `Assistant output summary: ${artifactSummary}`,
        summary: `Artifact summary: ${artifactSummary.slice(0, 80)}${artifactSummary.length > 80 ? '...' : ''}`,
        keywords: [...extractTopicsFromText(prompt), ...extractTopicsFromText(artifactSummary), 'artifact'],
        importance: 6,
        confidence: 0.68,
        context: 'Summary of assistant-produced artifact or plan',
        source: 'assistant_response',
      })
    }

    return abstractions
  }

  private normalizeFactValue(value: string): string {
    return value
      .replace(/\s+/g, ' ')
      .replace(/^[,.\s]+|[,.\s]+$/g, '')
      .trim()
  }

  private slugify(value: string): string {
    return value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80)
  }

  private buildTraitDeltas(personalityUpdate: NonNullable<ReturnType<typeof PersonalityService.preparePersonalityUpdate>>) {
    return personalityUpdate.analysis.map((analysis) => {
      const before = personalityUpdate.previousTraitUpdates[analysis.trait]
      const after = personalityUpdate.traitUpdates[analysis.trait]

      return {
        trait: analysis.trait,
        before,
        after,
        delta: Math.round((after - before) * 100) / 100,
        confidence: analysis.confidence,
        score: analysis.score,
        indicators: analysis.indicators,
      }
    })
  }
}

export const chatTurnService = new ChatTurnService()
