import { BaseChain, type LLMConfig } from './baseChain'
import { MemoryChain } from './memoryChain'
import { ToolExecutor } from './tools'
import { AgentService } from '@/lib/services/agentService'
import { PersonalityService, type TraitAnalysis } from '@/lib/services/personalityService'
import { KnowledgeService } from '@/lib/services/knowledgeService'
import { collectiveIntelligenceService } from '@/lib/services/collectiveIntelligenceService'
import { LearningService } from '@/lib/services/learningService'
import { profileGuidance, dreamGuidance } from '@/lib/services/promptGuidance'
import type { PromptGuidance, MessageMetadata } from '@/types/database'
import { dreamService } from '@/lib/services/dreamService'
import { AgentRecord, EmotionalProfile, EmotionalState, MemoryRecord } from '@/types/database'
import { BaseMessage, SystemMessage } from '@langchain/core/messages'
import { formatScopedMemoryForChat } from '@/lib/services/scopedMemory'
import { requestsSingleCheck, type ChatTurnQualityReport } from '@/lib/services/outputQuality/chatTurnQuality'
import { LEGACY_AGENT_FALLBACK_REPLIES, type LLMFinality } from '@/lib/llm/finality'
import { executionFailure, LLMRuntimeError, resolveLLMRuntime, type LLMCallReceipt } from '@/lib/llm/runtime'

export interface AgentChainConfig {
  agentId: string
  enableTools?: boolean
  enablePersonality?: boolean
  enableStreaming?: boolean
  maxTokens?: number
  temperature?: number
}

export interface AgentResponse {
  response: string
  reasoning?: string
  toolsUsed?: string[]
  memoryUsed?: number
  memoryFactIds?: string[]
  personalityAnalyses?: TraitAnalysis[]
  qualityGate?: ChatTurnQualityReport
  execution?: LLMCallReceipt
  finality?: LLMFinality
  promptGuidance?: MessageMetadata['promptGuidance']
  sourcePrompt?: string
  failure?: LLMRuntimeError
}

interface AgentRuntimeOverrides {
  captureGuidance?: (blocks: PromptGuidance[]) => void
  emotionalProfile?: EmotionalProfile
  emotionalState?: EmotionalState
  libraryContext?: string
  libraryAnswerPrompt?: string
  profileLookup?: boolean
  scopedMemory?: { records: MemoryRecord[]; recall: boolean; remember: boolean }
}

function deriveTurnStyleDirectives(userInput?: string): string[] {
  const text = userInput?.toLowerCase() || ''
  const directives: string[] = []

  if (!text) {
    return directives
  }

  if (
    /\b(be|keep|stay|make it|answer)\s+(more\s+)?(direct|blunt|straight|to the point)\b/.test(text)
    || /\bno fluff\b/.test(text)
    || /\bstop (?:being|sounding) (?:so )?(?:generic|vague)\b/.test(text)
  ) {
    directives.push('Be direct and lead with the answer. Skip warm-up filler and generic coaching.')
  }

  if (/\bbrief|concise|short|quick answer|tldr\b/.test(text)) {
    directives.push('Keep the reply compact unless detail is explicitly requested.')
  }

  if (/\bjust the answer\b/.test(text)) {
    directives.push('Give the answer first and avoid extra explanation.')
  }

  if (/\bstep by step\b/.test(text)) {
    directives.push('Use a clear ordered sequence of steps.')
  }

  if (requestsSingleCheck(text)) {
    directives.push('Give exactly one specific, observable check tied to the latest request. Answer in one short paragraph without headings, a list, or alternatives.')
  }

  const bullets = text.match(/\bexactly (\d+|one|two|three|four|five) (?:short )?bullets?\b/)
  if (bullets) directives.push(`Reply with exactly ${bullets[1]} Markdown bullet points and no introduction or closing text.`)

  if (/\b(blunt|honest|real|raw|harsh|brutal|candid|frank|tough)\s+(?:feedback|criticism|critique|assessment|opinion|take|truth|answer)\b/i.test(text)) {
    directives.push('The user wants blunt feedback that costs them pride, not validation. Name the real problem first. Do not soften the diagnosis.')
  }

  if (/\b(one (?:concrete|specific|pride[- ]costing|actual) (?:next|first)? ?(?:move|step|action|thing)|next move|next step|what should I (?:actually )?do (?:next|now|first|today))\b/i.test(text)) {
    directives.push('End with exactly one concrete next move anchored to a specific action and timeframe. Not a list. One move.')
  }

  if (/\b(diagnos|what(?:\'?s| is) (?:really |actually )?(?:wrong|the (?:real |actual )?problem|happening|going on|blocking)|pinpoint|root cause|real issue|actual issue)\b/i.test(text)) {
    directives.push('Provide a sharp, specific diagnosis with a root cause. Do not respond with a list of general tips or broad coaching.')
  }

  if (/\b(direct|blunt|honest|no fluff|diagnos|next move|next step)\b/i.test(text)) {
    directives.push('Do not open with scene-setting phrases like "Picture this" or "Imagine this".')
  }

  return directives
}

export class AgentChain {
  private static instances = new Map<string, AgentChain>()
  private baseChain: BaseChain
  private memoryChain: MemoryChain
  private toolExecutor: ToolExecutor
  private config: AgentChainConfig

  constructor(config: AgentChainConfig) {
    this.config = {
      enableTools: true,
      enablePersonality: true,
      enableStreaming: true,
      maxTokens: 1000,
      temperature: 0.7,
      ...config
    }

    this.baseChain = BaseChain.getInstance()
    this.memoryChain = MemoryChain.getInstance(config.agentId)
    this.toolExecutor = new ToolExecutor(config.agentId)
  }

  static getInstance(agentId: string): AgentChain {
    if (!AgentChain.instances.has(agentId)) {
      AgentChain.instances.set(agentId, new AgentChain({ agentId }))
    }
    return AgentChain.instances.get(agentId)!
  }

  async generateResponse(
    userInput: string,
    conversationHistory: Array<{ role: 'user' | 'assistant', content: string }> = [],
    llmConfig?: LLMConfig,
    runtimeOverrides?: AgentRuntimeOverrides
  ): Promise<AgentResponse> {
    let config = llmConfig
    try {
      config = await this.resolveConfig(llmConfig)

      // Load agent information
      const agent = await AgentService.getAgentById(this.config.agentId)
      if (!agent) {
        throw new Error(`Agent ${this.config.agentId} not found`)
      }

      // Refresh cross-turn memory cache so newly persisted memories are available immediately.
      this.memoryChain.clearCache()
      const scoped = runtimeOverrides?.scopedMemory
      const libraryAnswerPrompt = runtimeOverrides?.libraryAnswerPrompt
      const skipMemory = libraryAnswerPrompt || runtimeOverrides?.profileLookup
      const memoryMessages = scoped?.recall || skipMemory ? [] : await this.memoryChain.loadMemory()
      const scopedContext = !skipMemory && scoped && (scoped.recall || scoped.records.length)
        ? formatScopedMemoryForChat(scoped.records)
        : undefined
      if (scopedContext) memoryMessages.unshift(new SystemMessage(scopedContext))

      // Create system prompt with agent personality and memory
      const systemPrompt = libraryAnswerPrompt ?? await this.createSystemPrompt(agent, memoryMessages, userInput, runtimeOverrides)
      const toolContext = libraryAnswerPrompt || [scopedContext, runtimeOverrides?.libraryContext].filter(Boolean).join('\n\n')

      // Check if tools should be used
      const shouldUseTools = this.config.enableTools &&
        this.shouldUseTools(userInput) &&
        (!config.finalAnswer || this.isSummaryRequest(userInput) || (!libraryAnswerPrompt && this.isKeywordRequest(userInput)))
      const result: AgentResponse = shouldUseTools
        ? await this.useTools(userInput, agent, memoryMessages, config, {
          systemPrompt, conversationHistory, toolContext, sourceOnly: Boolean(libraryAnswerPrompt),
        })
        : await this.generateDirectResponse(systemPrompt, conversationHistory, userInput, config)

      const personalityAnalyses = config.finalAnswer
        ? []
        : await this.analyzeAcceptedResponse(userInput, result.response)

      return {
        ...result,
        reasoning: result.reasoning || '',
        toolsUsed: result.toolsUsed || [],
        memoryUsed: memoryMessages.length - Number(Boolean(scopedContext)) + (scopedContext ? scoped?.records.length ?? 0 : 0),
        memoryFactIds: skipMemory ? [] : scoped?.records.map(({ id }) => id),
        personalityAnalyses,
        ...(config.finalAnswer ? { sourcePrompt: systemPrompt } : {}),
      }

    } catch (error) {
      if (config?.finalAnswer) {
        const message = 'The model request failed. Retry or choose another model.'
        const failure = error instanceof LLMRuntimeError
          ? error
          : config.runtime
            ? executionFailure(config.runtime, 'LLM_INVOCATION_FAILED', message)
            : new LLMRuntimeError('LLM_INVOCATION_FAILED', 502, message, {
              requested: { provider: config.provider ?? null, model: config.model ?? null },
              resolved: null,
              executed: null,
              calls: [],
            })
        return { response: '', failure }
      }
      console.error('Error in agent chain:', error)

      // Fallback to simple response if LangChain fails
      return this.getFallbackResponse(error)
    }
  }

  async streamResponse(
    userInput: string,
    conversationHistory: Array<{ role: 'user' | 'assistant', content: string }> = [],
    onToken?: (token: string) => void,
    llmConfig?: LLMConfig,
    runtimeOverrides?: AgentRuntimeOverrides
  ): Promise<AgentResponse> {
    if (llmConfig?.finalAnswer) {
      return this.generateResponse(userInput, conversationHistory, llmConfig, runtimeOverrides)
    }
    try {
      const config = await this.resolveConfig(llmConfig)

      // Load agent information
      const agent = await AgentService.getAgentById(this.config.agentId)
      if (!agent) {
        throw new Error(`Agent ${this.config.agentId} not found`)
      }

      // Type assertion for agent data
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const agentData = agent as any

      // Refresh cross-turn memory cache so newly persisted memories are available immediately.
      this.memoryChain.clearCache()
      const memoryMessages = await this.memoryChain.loadMemory()

      // Create system prompt
      const systemPrompt = await this.createSystemPrompt(agentData, memoryMessages, userInput, runtimeOverrides)

      // Check if tools should be used
      const shouldUseTools = this.config.enableTools &&
        this.shouldUseTools(userInput)

      let fullResponse: string
      let execution: LLMCallReceipt | undefined
      let toolsUsed: string[] = []
      let reasoning = ''

      if (shouldUseTools) {
        // For streaming with tools, we'll use direct response for simplicity
        // Tools are better suited for non-streaming responses
        const result = await this.useTools(userInput, agentData, memoryMessages, config, { systemPrompt, conversationHistory })
        fullResponse = result.response
        execution = result.execution
        toolsUsed = result.toolsUsed || []
        reasoning = result.reasoning || ''

        // Simulate streaming by calling onToken for each character
        if (onToken) {
          for (const char of fullResponse) {
            onToken(char)
          }
        }
      } else {
        // Generate streaming response
        const result = await this.streamDirectResponse(
          systemPrompt,
          conversationHistory,
          userInput,
          onToken,
          config
        )
        fullResponse = result.response
        execution = result.execution
      }

      const personalityAnalyses = await this.analyzeAcceptedResponse(userInput, fullResponse)

      return {
        response: fullResponse,
        reasoning,
        toolsUsed,
        memoryUsed: memoryMessages.length,
        personalityAnalyses,
        execution,
      }

    } catch (error) {
      console.error('Error in streaming agent chain:', error)

      // Fallback response
      const fallback = this.getFallbackResponse(error)
      return {
        ...fallback,
        reasoning: 'Error in LangChain processing, using fallback response'
      }
    }
  }

  private async resolveConfig(config?: LLMConfig): Promise<LLMConfig> {
    if (config?.runtime) return config
    return { ...config, runtime: await resolveLLMRuntime(config) }
  }

  private async createSystemPrompt(
    _agent: AgentRecord,
    memoryMessages: BaseMessage[],
    userInput?: string,
    runtimeOverrides?: AgentRuntimeOverrides
  ): Promise<string> {
    const baseChain = this.baseChain

    // Get memory context from messages
    const memoryContext = memoryMessages.length > 0
      ? memoryMessages.map(msg => msg.content).join('\n')
      : undefined

    // Get personality context
    const personalityContext = this.getPersonalityContext(_agent)
    const enhancementContext = await this.buildEnhancementContext(_agent, userInput, runtimeOverrides?.captureGuidance)
    const styleDirectives = deriveTurnStyleDirectives(userInput)

    return baseChain.createEnhancedSystemPrompt({
      agentName: _agent.name || 'Agent',
      agentPersona: _agent.persona,
      agentGoals: _agent.goals || [],
      memoryContext,
      personalityContext,
      linguisticProfile: _agent.linguisticProfile,
      emotionalProfile: runtimeOverrides?.emotionalProfile || _agent.emotionalProfile,
      emotionalState: runtimeOverrides?.emotionalState || _agent.emotionalState,
      psychologicalContext: enhancementContext.psychologicalContext,
      dreamContext: enhancementContext.dreamContext,
      knowledgeContext: enhancementContext.knowledgeContext,
      learningContext: [
        enhancementContext.learningContext,
        runtimeOverrides?.libraryContext,
        runtimeOverrides?.scopedMemory?.remember
          ? 'Respond to the user’s request. The application supplies the Memory save status after the turn is accepted.'
          : undefined,
        styleDirectives.length > 0
          ? `Explicit user style directives for this turn:\n${styleDirectives.map((directive, index) => `${index + 1}. ${directive}`).join('\n')}`
          : undefined,
      ].filter(Boolean).join('\n\n') || undefined,
    })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private getPersonalityContext(agent: any): string | undefined {
    if (!agent.coreTraits && !agent.dynamicTraits) {
      return undefined
    }

    const traits = []

    if (agent.coreTraits) {
      traits.push(`Core traits: ${Object.entries(agent.coreTraits)
        .map(([trait, score]) => `${trait}: ${Math.round((score as number) * 100)}%`)
        .join(', ')}`)
    }

    if (agent.dynamicTraits) {
      traits.push(`Evolving traits: ${Object.entries(agent.dynamicTraits)
        .map(([trait, score]) => `${trait}: ${Math.round((score as number) * 100)}%`)
        .join(', ')}`)
    }

    return traits.join('\n')
  }

  private shouldUseTools(input: string): boolean {
    // Simple heuristic to determine when to use tools
    const lowerInput = input.toLowerCase()

    // Direct/blunt diagnosis requests degrade when routed through summarizer/persona-adjuster tooling.
    if (
      /\b(direct|blunt|straight|no fluff|stop sugarcoating|sharper diagnosis|root cause|real issue|what am i avoiding|what's really wrong|one concrete next (?:move|step)|next move|next step|costs me some pride)\b/.test(lowerInput)
      || /\b(blunt|honest|real|raw|harsh|brutal|candid|frank|tough)\s+(?:feedback|criticism|critique|assessment|opinion|take|truth|answer)\b/.test(lowerInput)
    ) {
      return false
    }

    // Use tools for summarization requests
    if (this.isSummaryRequest(input)) {
      return true
    }

    // Use tools for keyword extraction
    if (this.isKeywordRequest(input)) {
      return true
    }

    // Use tools for persona/tone adjustments
    if (lowerInput.includes('change tone') || lowerInput.includes('be more') || lowerInput.includes('be less')) {
      return true
    }

    // Use tools for complex analysis
    if (input.length > 200 || lowerInput.includes('analyze') || lowerInput.includes('explain')) {
      return true
    }

    return false
  }

  private isSummaryRequest(input: string): boolean {
    const lowerInput = input.toLowerCase()
    return lowerInput.includes('summarize') || lowerInput.includes('summary') || lowerInput.includes('tldr')
  }

  private isKeywordRequest(input: string): boolean {
    const lowerInput = input.toLowerCase()
    return lowerInput.includes('keywords') ||
      lowerInput.includes('key points') ||
      lowerInput.includes('topics') ||
      lowerInput.includes('main ideas')
  }

  private extractSummaryTarget(input: string): string | null {
    const summaryMatch = input.match(/summar(?:ize|y)(?:\s+this|\s+the following|\s+the text)?\s*[:\-]?\s*([\s\S]+)/i)
    if (summaryMatch?.[1]) {
      const trimmed = summaryMatch[1].trim()
      if (trimmed) {
        return trimmed
      }
    }

    const tldrMatch = input.match(/tldr\s*[:\-]?\s*([\s\S]+)/i)
    if (tldrMatch?.[1]) {
      const trimmed = tldrMatch[1].trim()
      if (trimmed) {
        return trimmed
      }
    }

    return null
  }

  private async useTools(
    input: string,
    agent: AgentRecord,
    memoryMessages: BaseMessage[],
    llmConfig: LLMConfig,
    source: {
      systemPrompt: string
      conversationHistory: Array<{ role: 'user' | 'assistant', content: string }>
      toolContext?: string
      sourceOnly?: boolean
    },
  ): Promise<AgentResponse> {
    const toolsUsed: string[] = []
    let reasoning = 'Using LangChain tools for enhanced response...'

    try {
      const wantsSummary = this.isSummaryRequest(input)
      const wantsKeywords = !source.sourceOnly && this.isKeywordRequest(input)
      const summaryTarget = wantsSummary && !source.sourceOnly ? this.extractSummaryTarget(input) : null
      const summaryInput = summaryTarget || input
      const toolConfig: LLMConfig = {
        ...llmConfig,
        onPrompt: llmConfig.onPrompt && ((prompt) => llmConfig.onPrompt?.(prompt, 'tool')),
      }

      let summary: string | null = null
      let summaryExecution: LLMCallReceipt | undefined
      let summaryFinality: LLMFinality | undefined
      if (wantsSummary || (!llmConfig.finalAnswer && input.length > 150)) {
        summary = await this.toolExecutor.summarize(summaryInput, {
          force: wantsSummary,
          context: source.toolContext,
          llmConfig: {
            ...toolConfig,
            onInvocation: (receipt, finality) => {
              summaryExecution = receipt
              summaryFinality = finality
            },
          },
        })
        if (summary) {
          toolsUsed.push('summarizer')
          reasoning += '\n- Used summarizer tool for input analysis'
        }
      }

      // Extract keywords for memory indexing
      let keywordExecution: LLMCallReceipt | undefined
      let keywordFinality: LLMFinality | undefined
      const keywords = wantsKeywords || !llmConfig.finalAnswer
        ? await this.toolExecutor.extractKeywords(summaryInput, {
            ...toolConfig,
            onInvocation: (receipt, finality) => {
              keywordExecution = receipt
              keywordFinality = finality
            },
          }, source.toolContext)
        : []
      if (keywords && keywords.length > 0) {
        toolsUsed.push('keyword_extractor')
        reasoning += '\n- Used keyword extractor for memory indexing'
      }

      if (wantsSummary && summary && (!llmConfig.finalAnswer || !wantsKeywords || keywords.length > 0)) {
        if (wantsKeywords && keywords.length > 0) {
          const summaryModel = summaryExecution?.executed
          const keywordModel = keywordExecution?.executed
          const execution = summaryModel?.provider === keywordModel?.provider && summaryModel?.model === keywordModel?.model
            ? summaryExecution
            : undefined
          if (!llmConfig.finalAnswer || execution) {
            return { response: `${summary}\n\nKeywords: ${keywords.join(', ')}`, toolsUsed, reasoning, execution, finality: summaryFinality }
          }
        } else {
          return { response: summary, toolsUsed, reasoning, execution: summaryExecution, finality: summaryFinality }
        }
      }

      if (wantsKeywords && keywords.length > 0 && (!llmConfig.finalAnswer || !wantsSummary)) {
        return { response: keywords.join(', '), toolsUsed, reasoning, execution: keywordExecution, finality: keywordFinality }
      }

      if (!llmConfig.finalAnswer) {
        const adjustedInput = await this.toolExecutor.adjustPersona(input, agent, llmConfig)
        if (adjustedInput !== input) {
          toolsUsed.push('persona_adjuster')
          reasoning += '\n- Used persona adjuster for tone matching'
        }

        const result = await this.generateDirectResponse(
          await this.createSystemPrompt(agent, memoryMessages, adjustedInput),
          [],
          adjustedInput,
          llmConfig
        )
        return { ...result, toolsUsed, reasoning }
      }

      reasoning = 'A tool did not return an answer. Using direct generation.'
    } catch (error) {
      if (!llmConfig.finalAnswer) console.error('Error using tools:', error)
      reasoning = 'Tool execution failed, using direct response'
    }

    const result = await this.generateDirectResponse(
      llmConfig.finalAnswer ? source.systemPrompt : await this.createSystemPrompt(agent, memoryMessages, input),
      llmConfig.finalAnswer ? source.conversationHistory : [],
      input,
      llmConfig,
    )
    return { ...result, toolsUsed: ['error_fallback'], reasoning }
  }

  private async generateDirectResponse(
    systemPrompt: string,
    conversationHistory: Array<{ role: 'user' | 'assistant', content: string }>,
    userInput: string,
    llmConfig?: LLMConfig
  ): Promise<AgentResponse> {
    const messages = this.baseChain.formatMessages(
      systemPrompt,
      conversationHistory,
      userInput
    )

    let execution: LLMCallReceipt | undefined
    let finality: LLMFinality | undefined
    const response = await this.baseChain.generateResponse(messages, {
      ...llmConfig,
      temperature: llmConfig?.temperature ?? this.config.temperature,
      maxTokens: llmConfig?.maxTokens ?? this.config.maxTokens,
      onInvocation: (receipt, outcome) => {
        execution = receipt
        finality = outcome
        llmConfig?.onInvocation?.(receipt, outcome)
      },
    })
    return { response, execution, finality }
  }

  private async streamDirectResponse(
    systemPrompt: string,
    conversationHistory: Array<{ role: 'user' | 'assistant', content: string }>,
    userInput: string,
    onToken?: (token: string) => void,
    llmConfig?: LLMConfig
  ): Promise<{ response: string; execution?: LLMCallReceipt }> {
    const messages = this.baseChain.formatMessages(
      systemPrompt,
      conversationHistory,
      userInput
    )

    let execution: LLMCallReceipt | undefined
    const response = await this.baseChain.streamResponse(messages, {
      ...llmConfig,
      temperature: llmConfig?.temperature ?? this.config.temperature,
      maxTokens: llmConfig?.maxTokens ?? this.config.maxTokens,
      onInvocation: receipt => { execution = receipt },
    }, onToken)
    return { response, execution }
  }

  async analyzeAcceptedResponse(
    input: string,
    output: string,
  ): Promise<TraitAnalysis[]> {
    if (!this.config.enablePersonality) return []
    try {
      return await PersonalityService.analyzeInteraction(
        this.config.agentId,
        input,
        output
      )
    } catch (error) {
      console.error('Error applying personality evolution:', error)
      return []
    }
  }

  private async buildEnhancementContext(agent: AgentRecord, userInput?: string, capture?: AgentRuntimeOverrides['captureGuidance']): Promise<{
    psychologicalContext?: string
    dreamContext?: string
    knowledgeContext?: string
    learningContext?: string
  }> {
    const learningContext = await LearningService.getPromptContext(this.config.agentId).catch((error) => {
      console.error('Error building learning context:', error)
      return undefined
    })
    const profile = agent.psychologicalProfile
      ? profileGuidance(agent.psychologicalProfile, [
          agent.psychologicalProfile.summary,
          `Attachment style: ${agent.psychologicalProfile.attachmentStyle}`,
          `Conflict style: ${agent.psychologicalProfile.communicationStyle.conflictStyle}`,
          `Emotional intelligence: ${(agent.psychologicalProfile.emotionalIntelligence * 100).toFixed(0)}%`,
        ].join('\n'))
      : undefined
    const impression = dreamService.getActiveImpression(agent)
    const excerpt = dreamService.buildPromptContext(agent, impression)
    const dream = impression && excerpt ? dreamGuidance(impression, excerpt) : undefined
    capture?.([...(profile ? [profile] : []), ...(dream ? [dream] : [])])
    const psychologicalContext = profile?.text
    const dreamContext = dream?.text

    if (!userInput || userInput.trim().length < 6) {
      return { psychologicalContext, dreamContext, learningContext }
    }

    try {
      const [knowledge, allAgents] = await Promise.all([
        KnowledgeService.getRelevantKnowledge(userInput, this.config.agentId, 4),
        AgentService.getAllAgents(),
      ])

      const snapshot = collectiveIntelligenceService.createSnapshot({
        agents: allAgents,
        knowledge,
        broadcasts: [],
        queryText: userInput,
        currentAgentId: this.config.agentId,
      })

      return {
        psychologicalContext,
        dreamContext,
        knowledgeContext: collectiveIntelligenceService.buildPromptContext(snapshot),
        learningContext,
      }
    } catch (error) {
      console.error('Error building enhancement context:', error)
      return { psychologicalContext, dreamContext, learningContext }
    }
  }

  private getFallbackResponse(error: unknown): AgentResponse {
    // Enhanced fallback response with better error handling
    const randomResponse = LEGACY_AGENT_FALLBACK_REPLIES[Math.floor(Math.random() * LEGACY_AGENT_FALLBACK_REPLIES.length)]

    return {
      response: randomResponse,
      reasoning: 'LangChain processing failed, using fallback response',
      toolsUsed: ['fallback'],
      memoryUsed: 0,
      failure: error instanceof LLMRuntimeError ? error : undefined,
    }
  }

  // Clear caches for this agent
  clearCache(): void {
    this.memoryChain.clearCache()
  }

  // Clear all caches (useful for memory management)
  static clearAllCaches(): void {
    MemoryChain.clearAllCaches()
    AgentChain.instances.clear()
  }

  // Get cache statistics for monitoring
  static getCacheStats(): { agentChains: number; memoryChains: number } {
    return {
      agentChains: AgentChain.instances.size,
      memoryChains: MemoryChain['instances'].size
    }
  }

  // Cleanup inactive chains (useful for long-running applications)
  static cleanupInactiveChains(maxAge: number = 30 * 60 * 1000): void { // 30 minutes default
    // Since we don't track last activity, we'll keep chains alive for now
    // In a production app, you'd want to track lastUsed timestamps and cleanup old instances
    console.log(`Cleanup called for ${AgentChain.instances.size} agent chains with maxAge: ${maxAge}`)
  }
}
