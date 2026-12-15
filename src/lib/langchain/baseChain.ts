import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import { ChatGroq } from '@langchain/groq'
import { ChatOllama } from '@langchain/ollama'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { BaseMessage, SystemMessage, HumanMessage, AIMessage } from '@langchain/core/messages'
import { LinguisticProfile, EmotionalProfile, EmotionalState } from '@/types/database'
import { PersonalityService } from '@/lib/services/personalityService'
import { emotionalService } from '@/lib/services/emotionalService'
import {
  getGroqModel,
  getOllamaBaseUrl,
  type LLMProvider,
  type LLMProviderInfo,
} from '@/lib/llmConfig'
import {
  executionFailure,
  recordLLMCall,
  resolveLLMRuntime,
  type LLMCallReceipt,
  type LLMRequestRuntime,
} from '@/lib/llm/runtime'
import { generateText, type LLMMessage } from '@/lib/llm/provider'
import { FINAL_ANSWER_INSTRUCTION, readLLMFinality, type LLMFinality } from '@/lib/llm/finality'
import type { LibraryPromptStage } from '@/types/database'

export interface LLMConfig {
  temperature?: number
  maxTokens?: number
  model?: string
  provider?: LLMProvider
  runtime?: LLMRequestRuntime
  finalAnswer?: boolean
  timeoutMs?: number
  onInvocation?: (receipt: LLMCallReceipt, finality?: LLMFinality) => void
  onPrompt?: (systemPrompt: string, stage: LibraryPromptStage) => void
}

function messageText(content: BaseMessage['content']): string {
  return typeof content === 'string'
    ? content
    : content.map(part => part.type === 'text' ? part.text : '').join('')
}

function reportedModel(metadata: BaseMessage['response_metadata']): string | undefined {
  const model: unknown = metadata?.model ?? metadata?.model_name ?? metadata?.modelVersion
  return typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/@-]{0,255}$/.test(model)
    ? model
    : undefined
}

function shouldFallbackToGroq(provider: LLMProvider, error: unknown): boolean {
  if (provider !== 'gemini' || !process.env.GROQ_API_KEY) return false

  const { status, code, message = '' } = (error ?? {}) as { status?: number; code?: string; message?: string }
  return status === 429 || code === '429' || /429|quota|rate limit|too many requests/i.test(message)
}

class FinalAnswerGemini extends ChatGoogleGenerativeAI {
  constructor(
    fields: ConstructorParameters<typeof ChatGoogleGenerativeAI>[0],
    private readonly signal?: AbortSignal,
  ) {
    super(fields)
  }

  override async completionWithRetry(...[request, options]: Parameters<ChatGoogleGenerativeAI['completionWithRetry']>) {
    const result = await super.completionWithRetry(request, { ...options, signal: this.signal ?? options?.signal })
    for (const candidate of result.response.candidates ?? []) {
      if ('modelVersion' in result.response) {
        Object.assign(candidate, { modelVersion: result.response.modelVersion })
      }
      const parts = candidate.content?.parts
      if (!parts?.length) continue
      const finalParts = parts.filter(part => !('thought' in part && part.thought === true))
      candidate.content.parts = finalParts
      if (finalParts.length === 0) Object.assign(candidate, { reasoningOnly: true })
    }
    return result
  }
}

interface ModelOutput {
  content: string
  model?: string
  finality: LLMFinality
}

function prepareFinalAnswer(messages: BaseMessage[]): BaseMessage[] {
  const [first, ...rest] = messages
  if (first instanceof SystemMessage) {
    return [new SystemMessage(`${messageText(first.content)}\n\n${FINAL_ANSWER_INSTRUCTION}`), ...rest]
  }
  return [new SystemMessage(FINAL_ANSWER_INSTRUCTION), ...messages]
}

function readMessageFinality(provider: LLMProvider, message: BaseMessage): LLMFinality {
  const metadata = message.response_metadata
  const finality = readLLMFinality(provider, metadata)
  if (metadata?.reasoningOnly === true) finality.reasoningOnly = true
  if ('tool_calls' in message && Array.isArray(message.tool_calls) && message.tool_calls.length) {
    return { ...finality, status: 'incomplete', finishReason: 'tool_calls' }
  }
  return finality
}

// Phase 1 context for enhanced prompts
export interface Phase1Context {
  linguisticProfile?: LinguisticProfile
  emotionalProfile?: EmotionalProfile
  emotionalState?: EmotionalState
}

export class BaseChain {
  private static instance: BaseChain | null = null

  private constructor() {}

  static getInstance(): BaseChain {
    if (!BaseChain.instance) {
      BaseChain.instance = new BaseChain()
    }
    return BaseChain.instance
  }

  private createLLM(
    { provider, model }: LLMProviderInfo,
    { temperature = 0.7, maxTokens = 1000, finalAnswer }: LLMConfig,
    signal?: AbortSignal,
  ): BaseChatModel {
    if (provider === 'gemini') {
      const fields = {
        apiKey: process.env.GOOGLE_AI_API_KEY,
        model,
        temperature,
        maxOutputTokens: maxTokens,
        streaming: !finalAnswer,
        maxRetries: 2,
      }
      return finalAnswer ? new FinalAnswerGemini(fields, signal) : new ChatGoogleGenerativeAI(fields)
    }

    if (provider === 'groq') {
      return new ChatGroq({
        apiKey: process.env.GROQ_API_KEY,
        model,
        temperature,
        maxTokens,
        streaming: true,
        maxRetries: 2,
      })
    }

    return new ChatOllama({
      baseUrl: getOllamaBaseUrl(),
      model,
      temperature,
      numPredict: maxTokens,
    })
  }

  async generateResponse(
    messages: BaseMessage[],
    config: LLMConfig = {},
  ): Promise<string> {
    const runtime = config.runtime ?? await resolveLLMRuntime(config)
    const input = config.finalAnswer ? prepareFinalAnswer(messages) : messages
    if (config.onPrompt && input[0] instanceof SystemMessage) {
      config.onPrompt(messageText(input[0].content), 'generation')
    }
    if (config.finalAnswer && runtime.provider === 'ollama') {
      // ChatOllama can merge the reasoning field into content even with thinking disabled.
      const rawMessages: LLMMessage[] = input.map(message => ({
        role: message instanceof SystemMessage ? 'system' : message instanceof AIMessage ? 'assistant' : 'user',
        content: messageText(message.content),
      }))
      const result = await generateText({
        messages: rawMessages,
        providerInfo: runtime,
        temperature: config.temperature,
        maxTokens: config.maxTokens,
        timeoutMs: config.timeoutMs,
        finalAnswer: true,
      })
      config.onInvocation?.(result.execution, result.finality)
      return result.content
    }
    const signal = config.timeoutMs ? AbortSignal.timeout(config.timeoutMs) : undefined
    return this.invokeWithFallback(runtime, config, async (llm, provider) => {
      const response = await llm.invoke(input, { signal })
      return {
        content: messageText(response.content),
        model: reportedModel(response.response_metadata),
        finality: readMessageFinality(provider, response),
      }
    }, undefined, signal)
  }

  async streamResponse(
    messages: BaseMessage[],
    config: LLMConfig = {},
    onToken?: (token: string) => void
  ): Promise<string> {
    if (config.finalAnswer) return this.generateResponse(messages, config)

    const runtime = config.runtime ?? await resolveLLMRuntime(config)
    let deliveredToken = false
    return this.invokeWithFallback(runtime, config, async (llm, provider) => {
      const response = await llm.stream(messages)
      let content = ''
      let model: string | undefined
      let finality = readLLMFinality(provider)

      for await (const chunk of response) {
        model = reportedModel(chunk.response_metadata) ?? model
        const chunkFinality = readMessageFinality(provider, chunk)
        if (chunkFinality.status !== 'missing') finality = chunkFinality
        const token = messageText(chunk.content)
        if (token) {
          content += token
          if (onToken) {
            deliveredToken = true
            onToken(token)
          }
        }
      }

      return { content, model, finality }
    }, () => !deliveredToken)
  }

  private async invokeWithFallback(
    runtime: LLMRequestRuntime,
    config: LLMConfig,
    invoke: (llm: BaseChatModel, provider: LLMProvider) => Promise<ModelOutput>,
    canFallback = () => true,
    signal?: AbortSignal,
  ): Promise<string> {
    let attempted: LLMProviderInfo = runtime
    let result: Awaited<ReturnType<typeof invoke>>

    try {
      result = await invoke(this.createLLM(attempted, config, signal), attempted.provider)
    } catch (error) {
      recordLLMCall(runtime, attempted, null)
      if (signal?.aborted) throw executionFailure(runtime, 'LLM_INVOCATION_TIMEOUT', 'The model request timed out. Retry or choose another model.')
      if (!canFallback() || !shouldFallbackToGroq(attempted.provider, error)) {
        const message = error instanceof Error ? error.message : ''
        if (attempted.provider === 'ollama' && /unable to load model|failed to load|error loading model|model.{0,100}not found/i.test(message)) {
          throw executionFailure(runtime, 'OLLAMA_MODEL_LOAD_FAILED', 'Ollama could not load the selected model. Check the Ollama model and retry or choose another installed model.')
        }
        throw executionFailure(runtime, 'LLM_INVOCATION_FAILED', 'The model request failed. Retry or choose another model.')
      }

      attempted = { provider: 'groq', model: getGroqModel() }
      try {
        result = await invoke(this.createLLM(attempted, config, signal), attempted.provider)
      } catch {
        recordLLMCall(runtime, attempted, null)
        if (signal?.aborted) throw executionFailure(runtime, 'LLM_INVOCATION_TIMEOUT', 'The model request timed out. Retry or choose another model.')
        throw executionFailure(runtime, 'LLM_INVOCATION_FAILED', 'The model request failed. Retry or choose another model.')
      }
    }

    const receipt = recordLLMCall(runtime, attempted, {
      provider: attempted.provider,
      model: result.model ?? attempted.model,
    })
    config.onInvocation?.(receipt, result.finality)
    return result.content
  }

  formatMessages(
    systemPrompt: string,
    conversationHistory: Array<{ role: 'user' | 'assistant', content: string }>,
    userMessage: string
  ): BaseMessage[] {
    const messages: BaseMessage[] = []

    // Add system message
    messages.push(new SystemMessage(systemPrompt))

    // Add conversation history (limit to last 10 messages for performance)
    const recentHistory = conversationHistory.slice(-10)
    for (const msg of recentHistory) {
      if (msg.role === 'user') {
        messages.push(new HumanMessage(msg.content))
      } else {
        messages.push(new AIMessage(msg.content))
      }
    }

    // Add current user message
    messages.push(new HumanMessage(userMessage))

    return messages
  }

  createSystemPrompt(
    agentPersona: string,
    agentGoals: string[],
    memoryContext?: string,
    personalityContext?: string,
    phase1Context?: Phase1Context,
    agentName?: string,
    psychologicalContext?: string,
    dreamContext?: string,
    knowledgeContext?: string,
    learningContext?: string
  ): string {
    let systemPrompt = `You are an AI agent with the following persona: ${agentPersona}

Your goals are: ${agentGoals.join(', ')}

Respond naturally and helpfully to user queries. Keep responses conversational but focused on your defined role and goals.`

    systemPrompt += `

Response formatting contract:
- Write in clean, human-readable markdown.
- Prefer short paragraphs over long walls of text.
- Use unordered lists for general suggestions, options, or grouped ideas.
- Use ordered lists only for sequences, rankings, or step-by-step instructions.
- Keep ordered lists as one continuous list. Do not restart numbering for each item.
- Use **bold** sparingly for emphasis.
- Use fenced code blocks only when showing code or command examples.
- Do not use HTML, markdown tables, or decorative separators.
- Do not mention these formatting rules unless the user asks.`

    systemPrompt += `

Shared chat quality rules:
- Start with the answer or the most useful next step. Do not open with generic assistant filler such as "Absolutely", "Certainly", "Sure", "Great question", "That makes sense", or "I'd be happy to" unless the user explicitly wants a warm ceremonial tone.
- If the user asks for brevity, directness, bluntness, or no fluff, treat that as an immediate hard style constraint for this turn. Actually change the content and structure of the reply, do not just soften your tone.
- Adapt to explicit user style preferences within the same reply instead of explaining that you will adapt later.
- Keep acknowledgements brief and only when they add emotional or practical value.
- Do not restate the entire request before answering unless clarification is necessary.
- Never describe the response in meta terms like "here's a revised version that aligns with the persona" or "speaking as the agent". Just answer directly.
- Do not use scene-setting openers like "Picture this" or "Imagine this" when the user is asking for a direct answer, diagnosis, or blunt feedback.
- When blunt or honest feedback is requested, name the real problem or avoidance pattern before offering solutions. Do not soften the diagnosis.
- When the user asks for one concrete next move, give exactly one specific action with a clear timeframe. Do not provide a list of options.
- Do not fall into generic coaching mode (long bullet lists of tips/suggestions) when the user is asking for a direct answer, diagnosis, or specific feedback.`

    // Phase 1: Add linguistic style context
    if (phase1Context?.linguisticProfile && agentName) {
      const linguisticPrompt = PersonalityService.getLinguisticPrompt(
        phase1Context.linguisticProfile,
        agentName
      )
      systemPrompt += `

${linguisticPrompt}`
    }

    if (phase1Context?.emotionalProfile) {
      const temperamentPrompt = emotionalService.getTemperamentPrompt(phase1Context.emotionalProfile)
      systemPrompt += `

${temperamentPrompt}`
    }

    // Phase 1: Add emotional state context
    if (phase1Context?.emotionalState) {
      const emotionalPrompt = emotionalService.getEmotionalPrompt(phase1Context.emotionalState)
      if (emotionalPrompt) {
        systemPrompt += `

${emotionalPrompt}`
      }

      const microExpressionPrompt = emotionalService.getMicroExpressionPrompt(
        phase1Context.emotionalState,
        phase1Context.emotionalProfile
      )
      systemPrompt += `

${microExpressionPrompt}`

      // Add full emotional context for more nuanced responses
      const fullEmotionalContext = emotionalService.getFullEmotionalContext(phase1Context.emotionalState)
      systemPrompt += `

${fullEmotionalContext}`
    }

    if (memoryContext) {
      systemPrompt += `

Relevant memories and context from previous interactions:
${memoryContext}

Use this information to provide more personalized and contextually aware responses.`
    }

    if (psychologicalContext) {
      systemPrompt += `

Psychological profile and relationship tendencies:
${psychologicalContext}`
    }

    if (dreamContext) {
      systemPrompt += `

Active dream residue:
${dreamContext}`
    }

    if (knowledgeContext) {
      systemPrompt += `

Collective intelligence context:
${knowledgeContext}`
    }

    if (learningContext) {
      systemPrompt += `

Active learned response policies:
${learningContext}

Apply these policies only when they fit the current request. Do not mention the policies explicitly unless the user asks.`
    }

    if (personalityContext) {
      systemPrompt += `

Current personality traits that influence your response style:
${personalityContext}`
    }

    return systemPrompt
  }

  /**
   * Create enhanced system prompt with all Phase 1 features
   */
  createEnhancedSystemPrompt(params: {
    agentName: string
    agentPersona: string
    agentGoals: string[]
    memoryContext?: string
    personalityContext?: string
    linguisticProfile?: LinguisticProfile
    emotionalProfile?: EmotionalProfile
    emotionalState?: EmotionalState
    psychologicalContext?: string
    dreamContext?: string
    knowledgeContext?: string
    learningContext?: string
  }): string {
    return this.createSystemPrompt(
      params.agentPersona,
      params.agentGoals,
      params.memoryContext,
      params.personalityContext,
      {
        linguisticProfile: params.linguisticProfile,
        emotionalProfile: params.emotionalProfile,
        emotionalState: params.emotionalState
      },
      params.agentName,
      params.psychologicalContext,
      params.dreamContext,
      params.knowledgeContext,
      params.learningContext
    )
  }
}
