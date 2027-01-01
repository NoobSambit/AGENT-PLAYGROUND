import { briefEvidence, evidencePrompt, evidenceRefs, fieldNoteGuidance, groundEvaluation } from './briefEvidence'
import { profileGuidance, dreamGuidance } from './promptGuidance'
import { desc, eq } from 'drizzle-orm'
import { buildMessageRenderData } from '@/lib/chat/rendering'
import { getDb } from '@/lib/db/client'
import { generateId } from '@/lib/db/utils'
import { memories } from '@/lib/db/schema'
import { isUsableChatMessage, withoutRejectedChatSources } from '@/lib/services/chatHistory'
import { MessageRepository } from '@/lib/repositories/messageRepository'
import type { LLMProviderInfo } from '@/lib/llmConfig'
import { generationBudget } from '@/lib/llm/attempt'
import { generateText } from '@/lib/llm/provider'
import { resolveProviderInfoModel } from '@/lib/llm/runtime'
import { CreativeStudioRepository } from '@/lib/repositories/creativeStudioRepository'
import { FeatureContentRepository } from '@/lib/repositories/featureContentRepository'
import { LibraryCandidateExtractor } from '@/lib/services/libraryCandidateExtractor'
import {
  createPendingTrackedFields,
  syncTrackedQualityState,
} from '@/lib/services/outputQuality/contracts'
import { applyFinalQualityGate } from '@/lib/services/outputQuality/evaluators'
import {
  detectTextLeakage,
  OUTPUT_QUALITY_FLAGS,
} from '@/lib/services/outputQuality/flags'
import {
  createRawModelOutput,
  normalizeSourceRefs,
  normalizeStringList,
  normalizeWhitespace,
  safeParseJsonWithExtraction,
} from '@/lib/services/outputQuality/normalizers'
import {
  createValidationReport,
  validateRequiredTextFields,
  validateSharedArtifactText,
  validateSourceRefs,
} from '@/lib/services/outputQuality/validators'
import type {
  AgentRecord,
  CreativeArtifact,
  CreativeBrief,
  CreativeContextPacket,
  CreativeContextSignal,
  CreativeFormat,
  CreativeLength,
  CreativeLibraryItem,
  CreativePipelineEvent,
  CreativeRubricDimension,
  CreativeRubricEvaluation,
  CreativeSession,
  CreativeTone,
  EmotionType,
  MemoryRecord,
  MessageRecord,
  PromptGuidance,
} from '@/types/database'
import type {
  OutputArtifactRole,
  OutputQualitySourceRef,
  OutputQualityValidationReport,
} from '@/types/outputQuality'
import { AgentService } from './agentService'
import { agentStatsService } from './agentStatsService'
import { emotionalService } from './emotionalService'
import { LearningService } from './learningService'
import {
  libraryContextMetadata,
  recordLibraryConsumerUsage,
  requestLibraryConsumerContext,
} from './libraryConsumerContext'

const DAILY_LIMIT = 20
const RATE_WINDOW_MS = 24 * 60 * 60 * 1000
const CREATIVE_PROMPT_VERSION = 'phase1-creative-contract-v2'
const CREATIVE_VALIDATOR_VERSION = 'phase1-creative-validator-v1'

const CREATIVE_FORMATS: CreativeFormat[] = ['story', 'poem', 'song', 'dialogue', 'essay']
const CREATIVE_TONES: CreativeTone[] = [
  'cinematic',
  'lyrical',
  'playful',
  'intimate',
  'dramatic',
  'philosophical',
  'experimental',
  'hopeful',
  'melancholic',
]
const CREATIVE_LENGTHS: CreativeLength[] = ['short', 'medium', 'long']

const LENGTH_WORD_RANGE: Record<CreativeLength, { min: number; max: number }> = {
  short: { min: 80, max: 220 },
  medium: { min: 180, max: 480 },
  long: { min: 350, max: 900 },
}

function creativeLengthTarget(brief: CreativeBrief) {
  const { min, max } = LENGTH_WORD_RANGE[brief.length]
  return `Length target: ${brief.length} (${min}-${max} words)`
}

const FORMAT_GUIDANCE: Record<CreativeFormat, string> = {
  story: 'Write a complete short narrative with a clear emotional turn and concrete imagery.',
  poem: 'Write a poem in stanzas with deliberate line breaks and a recurring sensory image. Turn persona and profile instructions into actions the speaker takes. Preserve the specific object or evidence through imagery. Avoid quoting directions or writing a checklist. End on a memorable line.',
  song: 'Write structured lyrics with a strong hook and at least one repeated phrase or chorus.',
  dialogue: 'Write a scene driven by spoken exchange, subtext, and character contrast.',
  essay: 'Write a reflective creative essay with a clear throughline and vivid specificity.',
}

function summarizeForLibrary(value: string | undefined, maxLength = 260): string {
  const cleaned = (value || '').replace(/\s+/g, ' ').trim()
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3)}...` : cleaned
}

function updateCreativeLibraryCandidateMetadata(
  session: CreativeSession,
  metadata: Pick<CreativeSession,
    'libraryCandidateStatus' |
    'libraryCandidateIds' |
    'libraryCandidateError' |
    'libraryCandidateCreatedAt' |
    'libraryCandidateExtractor'
  >
): CreativeSession {
  return {
    ...session,
    ...metadata,
    updatedAt: new Date().toISOString(),
  }
}

function buildCreativeLibraryCandidates(agent: AgentRecord, artifact: CreativeArtifact) {
  const evidenceSummary = [
    `Published ${artifact.format} "${artifact.title}" passed creative quality review with score ${artifact.evaluation?.overallScore ?? artifact.qualityScore ?? 'unknown'}.`,
    artifact.summary,
  ].filter(Boolean).join(' ')
  const strongestTheme = artifact.themes[0]
  const strongestEvaluationSignal = artifact.evaluation?.strengths[0]

  return [
    {
      title: `${agent.name} creative style signal`,
      claim: `${agent.name}'s published ${artifact.format} work shows a reusable ${artifact.tone} creative style preference.`,
      body: `The published artifact "${artifact.title}" was accepted after quality gating. ${summarizeForLibrary(artifact.summary || artifact.inspiration, 360)}`,
      category: 'creative_style',
      confidence: 0.64,
      tags: ['creative', artifact.format, artifact.tone],
      evidenceSummary,
      relatedAgentIds: [agent.id],
    },
    strongestTheme && strongestEvaluationSignal ? {
      title: `${agent.name} successful creative motif`,
      claim: `${agent.name} can reuse the motif "${strongestTheme}" when ${strongestEvaluationSignal.toLowerCase()}.`,
      body: `Creative publish evidence from "${artifact.title}" links the motif "${strongestTheme}" to a passing artifact. Reviewer strength: ${strongestEvaluationSignal}`,
      category: 'creative_style',
      confidence: 0.6,
      tags: ['creative', 'motif', artifact.format],
      evidenceSummary,
      relatedAgentIds: [agent.id],
    } : null,
  ].filter(Boolean)
}

function clamp(value: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, value))
}

function isCreativeFormat(value: string | undefined): value is CreativeFormat {
  return Boolean(value && CREATIVE_FORMATS.includes(value as CreativeFormat))
}

function isCreativeTone(value: string | undefined): value is CreativeTone {
  return Boolean(value && CREATIVE_TONES.includes(value as CreativeTone))
}

function isCreativeLength(value: string | undefined): value is CreativeLength {
  return Boolean(value && CREATIVE_LENGTHS.includes(value as CreativeLength))
}

function toSentenceCase(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
}

function splitList(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) => entry.trim()).filter(Boolean)
  }

  if (!value) {
    return []
  }

  return value
    .split(/\n|,/g)
    .map((entry) => entry.trim())
    .filter(Boolean)
}

function normalizeSingleText(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }

  if (Array.isArray(value)) {
    return value.map((entry) => String(entry).trim()).filter(Boolean).join(' ')
  }

  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).map((entry) => String(entry).trim()).filter(Boolean).join(' ')
  }

  return ''
}

function stripDecorativeBreaks(value: string): string {
  return value
    .replace(/^\s*---+\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractSection(value: string, label: string, nextLabels: string[]): string {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const nextPattern = nextLabels
    .map((entry) => `\\*\\*${entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*:`)
    .join('|')
  const pattern = new RegExp(`\\*\\*${escapedLabel}\\*\\*:\\s*([\\s\\S]*?)(?=${nextPattern || '$'}|$)`, 'i')
  const match = value.match(pattern)
  return match?.[1]?.trim() || ''
}

function parseLabeledCreativeResponse(value: string): {
  title?: string
  summary?: string
  content?: string
  themes?: string[]
  inspiration?: string
} | null {
  const title = extractSection(value, 'Title', ['Summary', 'Content', 'Themes', 'Inspiration'])
  const summary = extractSection(value, 'Summary', ['Content', 'Themes', 'Inspiration'])
  const content = extractSection(value, 'Content', ['Themes', 'Inspiration'])
  const themesRaw = extractSection(value, 'Themes', ['Inspiration'])
  const inspiration = extractSection(value, 'Inspiration', [])

  if (!title && !content) {
    return null
  }

  return {
    title: title || undefined,
    summary: summary || undefined,
    content: stripDecorativeBreaks(content || value),
    themes: themesRaw
      ? themesRaw
          .split(/\n|,/g)
          .map((entry) => entry.replace(/^[-*]\s*/, '').trim())
          .filter(Boolean)
      : undefined,
    inspiration: inspiration || undefined,
  }
}

function summarizeText(value: string, limit = 160): string {
  const compact = value.replace(/\s+/g, ' ').trim()
  if (compact.length <= limit) {
    return compact
  }

  return `${compact.slice(0, limit - 1).trimEnd()}…`
}

function deriveFallbackTitle(content: string, format: CreativeFormat): string {
  const headingMatch = content.match(/^(?:#\s+)?([A-Z][^\n]{3,80})/)
  if (headingMatch?.[1]) {
    return headingMatch[1].replace(/[*_#"{}[\]]/g, '').trim()
  }

  const words = content
    .replace(/[*_#".,:;!?()[\]{}-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())

  if (words.length > 0) {
    return words.join(' ')
  }

  return `Untitled ${format}`
}

function countWords(value: string): number {
  return value.trim() ? value.trim().split(/\s+/).length : 0
}

function deriveToneFromEmotion(emotion?: EmotionType | null): CreativeTone {
  switch (emotion) {
    case 'joy':
      return 'hopeful'
    case 'sadness':
      return 'melancholic'
    case 'anger':
      return 'dramatic'
    case 'fear':
      return 'intimate'
    case 'surprise':
      return 'experimental'
    case 'trust':
      return 'lyrical'
    case 'anticipation':
      return 'cinematic'
    case 'disgust':
      return 'philosophical'
    default:
      return 'cinematic'
  }
}

type CreativeBriefInput = Partial<Omit<CreativeBrief, 'tone' | 'unsupportedTone'>> & { tone?: string }

interface BootstrapPayload {
  agent: Pick<AgentRecord, 'id' | 'name' | 'creativeWorks'>
  formats: CreativeFormat[]
  tones: CreativeTone[]
  lengths: CreativeLength[]
  defaults: CreativeBrief
  candidateSignals: CreativeContextSignal[]
  recentSessions: CreativeSession[]
  library: CreativeLibraryItem[]
}

interface CreativeSessionDetail {
  session: CreativeSession
  artifacts: CreativeArtifact[]
  pipelineEvents: CreativePipelineEvent[]
}

interface CreativeDraftPayload {
  title?: string
  summary?: string
  content?: string
  themes?: string[]
  inspiration?: string
}

interface CreativeArtifactBuildResult {
  artifact: CreativeArtifact
  validation: OutputQualityValidationReport
}

interface CreativePublishBlockedPayload {
  code: 'creative_publish_blocked'
  sessionId: string
  artifactId?: string
  blockerReasons: string[]
  qualityStatus: CreativeSession['qualityStatus']
  normalizationStatus?: CreativeArtifact['normalizationStatus']
  validation?: OutputQualityValidationReport
  evaluation?: CreativeRubricEvaluation
}

export class CreativePublishBlockedError extends Error {
  readonly payload: CreativePublishBlockedPayload

  constructor(
    payload: CreativePublishBlockedPayload,
    message = 'Creative artifact is blocked from publish until quality preconditions pass.'
  ) {
    super(message)
    this.name = 'CreativePublishBlockedError'
    this.payload = payload
  }
}

class CreativityService {
  async getBootstrap(agentId: string): Promise<BootstrapPayload> {
    const agent = await AgentService.getAgentById(agentId)
    if (!agent) {
      throw new Error('Agent not found')
    }

    const defaults = this.createSuggestedBrief(agent)
    const contextPacket = await this.buildContextPacket(agent, defaults)
    const recentSessions = (await CreativeStudioRepository.listSessions(agentId, { limit: 6 }))
      .map((session) => this.hydrateSessionQuality(session))
    const library = (await CreativeStudioRepository.listPublishedLibrary(agentId))
      .map((item) => ({
        session: this.hydrateSessionQuality(item.session),
        artifact: this.hydrateArtifactQuality(item.artifact),
      }))

    return {
      agent: {
        id: agent.id,
        name: agent.name,
        creativeWorks: agent.creativeWorks,
      },
      formats: CREATIVE_FORMATS,
      tones: CREATIVE_TONES,
      lengths: CREATIVE_LENGTHS,
      defaults,
      candidateSignals: contextPacket.selectedSignals.slice(0, 8),
      recentSessions,
      library,
    }
  }

  createSuggestedBrief(agent: AgentRecord): CreativeBrief {
    const dominantEmotion = emotionalService.getDominantEmotion(agent.emotionalState, agent.emotionalProfile)

    return {
      format: 'story',
      intent: `Build a piece that sounds unmistakably like ${agent.name} instead of a generic assistant.`,
      audience: 'A curious product builder looking for a distinctive creative piece',
      tone: deriveToneFromEmotion(dominantEmotion),
      length: 'medium',
      mustInclude: [],
      avoid: ['generic motivational filler', 'empty abstractions'],
      referenceNotes: '',
    }
  }

  normalizeBrief(agent: AgentRecord, input: CreativeBriefInput): CreativeBrief {
    const rawPrompt = input.rawPrompt?.trim() || ''
    const inferredIntent = input.intent?.trim() || rawPrompt
    const dominantEmotion = emotionalService.getDominantEmotion(agent.emotionalState, agent.emotionalProfile)

    if (!inferredIntent || inferredIntent.length < 12) {
      throw new Error('Creative intent must be specific enough to guide the piece.')
    }

    const format = isCreativeFormat(input.format) ? input.format : 'story'
    const tone = isCreativeTone(input.tone) ? input.tone : deriveToneFromEmotion(dominantEmotion)
    const length = isCreativeLength(input.length) ? input.length : 'medium'
    const mustInclude = splitList(input.mustInclude)
    const avoid = splitList(input.avoid)
    const referenceNotes = input.referenceNotes?.trim() || ''
    const audience = input.audience?.trim() || 'A thoughtful reader who wants something vivid and specific'

    return {
      format,
      intent: toSentenceCase(inferredIntent),
      audience,
      tone,
      ...(typeof input.tone === 'string' && !isCreativeTone(input.tone)
        ? { unsupportedTone: input.tone.slice(0, 80) } : {}),
      length,
      mustInclude,
      avoid,
      referenceNotes,
      rawPrompt: rawPrompt || undefined,
    }
  }

  async createSession(
    agentId: string,
    input: CreativeBriefInput
  ): Promise<CreativeSession> {
    const agent = await AgentService.getAgentById(agentId)
    if (!agent) {
      throw new Error('Agent not found')
    }

    const usageCount = await CreativeStudioRepository.countSessionsSince(
      agentId,
      new Date(Date.now() - RATE_WINDOW_MS).toISOString()
    )

    if (usageCount >= DAILY_LIMIT) {
      throw new Error('Daily creative limit reached. Try again tomorrow.')
    }

    const normalizedBrief = this.normalizeBrief(agent, input)
    const now = new Date().toISOString()
    const session: CreativeSession = {
      id: generateId('creative_session'),
      agentId,
      status: 'draft',
      ...createPendingTrackedFields({
        promptVersion: CREATIVE_PROMPT_VERSION,
      }),
      brief: normalizedBrief,
      normalizedBrief,
      createdAt: now,
      updatedAt: now,
    }

    const created = await CreativeStudioRepository.createSession(session)
    await CreativeStudioRepository.savePipelineEvent({
      id: generateId('creative_event'),
      sessionId: created.id,
      stage: 'brief_normalized',
      status: 'completed',
      summary: 'Normalized creative brief and created a draft session.',
      payload: {
        brief: created.normalizedBrief,
      },
      createdAt: now,
    })

    return created
  }

  async generateSession(
    agentId: string,
    sessionId: string,
    providerInfo: LLMProviderInfo | null
  ): Promise<CreativeSessionDetail> {
    if (!providerInfo) {
      throw new Error('LLM provider not configured')
    }

    const runtime = await resolveProviderInfoModel(providerInfo)
    providerInfo = runtime

    const agent = await AgentService.getAgentById(agentId)
    if (!agent) {
      throw new Error('Agent not found')
    }

    const existing = await CreativeStudioRepository.getSession(sessionId)
    if (!existing || existing.agentId !== agentId) {
      throw new Error('Creative session not found')
    }

    const contextPacket = await this.buildContextPacket(agent, existing.normalizedBrief)
    let libraryContext = await requestLibraryConsumerContext({
      agentId,
      consumerFeature: 'creative',
      query: [
        existing.normalizedBrief.intent,
        existing.normalizedBrief.referenceNotes,
        existing.normalizedBrief.mustInclude.join(' '),
        existing.normalizedBrief.avoid.join(' '),
        existing.normalizedBrief.format,
        existing.normalizedBrief.tone,
      ].filter(Boolean).join('\n'),
      limit: 2,
      maxChars: 700,
      minConfidence: 0.6,
      category: 'creative_style',
    })
    const { intent, mustInclude, referenceNotes } = existing.normalizedBrief
    contextPacket.evidence = await briefEvidence(agentId, [intent, ...mustInclude, referenceNotes].join(' '), false, libraryContext.packet?.items)
    const draftSources = creativeSources(contextPacket, contextPacket.selectedSignals)
    const { sourceRefs } = draftSources
    const generatingSession: CreativeSession = {
      ...existing,
      status: 'generating',
      contextPacket,
      sourceRefs,
      provider: providerInfo.provider,
      model: providerInfo.model,
      qualityStatus: 'pending',
      promptVersion: CREATIVE_PROMPT_VERSION,
      repairCount: 0,
      failureReason: undefined,
      rawModelOutput: undefined,
      validation: undefined,
      ...libraryContextMetadata(libraryContext),
      updatedAt: new Date().toISOString(),
    }
    await CreativeStudioRepository.updateSession(sessionId, generatingSession)
    await CreativeStudioRepository.savePipelineEvent({
      id: generateId('creative_event'),
      sessionId,
      stage: 'context_selected',
      status: 'completed',
      summary: `Selected ${contextPacket.selectedSignals.length} context signals for the session.`,
      payload: {
        contextPacket,
        ...libraryContextMetadata(libraryContext),
      },
      createdAt: new Date().toISOString(),
    })

    const impression = contextPacket.directives?.find(block => block.kind === 'impression')
    const dreamCue = impression
      ? `\n\nWhen compatible with the brief, use the physical object named in this saved Dream as a recurring image. Name it in the content and show the action it enables. Preserve the brief's constraints and omit source IDs from the prose.\n${impression.text}`
      : ''
    const draftResponse = await generateText({
      providerInfo,
      temperature: fieldNoteGuidance(existing.normalizedBrief) ? 0.35 : 0.95,
      ...generationBudget(providerInfo, 2200),
      messages: [
        { role: 'system', content: this.buildGeneratorSystemPrompt(agent, existing.normalizedBrief, contextPacket) },
        { role: 'user', content: this.buildDraftPrompt(existing.normalizedBrief, contextPacket, libraryContext.promptBlock) + dreamCue },
      ],
    })
    libraryContext = await recordLibraryConsumerUsage({
      agentId,
      context: libraryContext,
      consumerSourceId: sessionId,
    })
    await CreativeStudioRepository.updateSession(sessionId, {
      ...generatingSession,
      ...libraryContextMetadata(libraryContext),
      updatedAt: new Date().toISOString(),
    })

    const draftResult = this.buildValidatedArtifact({
      agentId,
      sessionId,
      format: existing.normalizedBrief.format,
      tone: existing.normalizedBrief.tone,
      audience: existing.normalizedBrief.audience,
      llmResponse: draftResponse.content,
      providerInfo: draftResponse.providerInfo,
      version: 1,
      status: 'draft',
      artifactRole: 'draft',
      ...draftSources,
    })
    let finalArtifact = await CreativeStudioRepository.saveArtifact(draftResult.artifact)
    await CreativeStudioRepository.savePipelineEvent({
      id: generateId('creative_event'),
      sessionId,
      stage: 'draft_generated',
      status: 'completed',
      summary: draftResult.validation.pass
        ? `Generated normalized draft "${finalArtifact.title}".`
        : 'Generated a draft, but normalization or validation blocked it from review.',
      payload: {
        execution: draftResponse.execution,
        artifactId: finalArtifact.id,
        wordCount: finalArtifact.wordCount,
        normalization: finalArtifact.normalization,
        validation: finalArtifact.validation,
      },
      createdAt: new Date().toISOString(),
    })

    const draftEvaluationStart = runtime.calls.length
    let evaluation = draftResult.validation.pass
      ? await this.evaluateArtifact(agent, existing.normalizedBrief, contextPacket, finalArtifact, providerInfo)
      : this.createBlockedEvaluation(finalArtifact.validation)
    evaluation = groundEvaluation(evaluation, contextPacket.evidence, finalArtifact)
    await CreativeStudioRepository.savePipelineEvent({
      id: generateId('creative_event'),
      sessionId,
      stage: 'draft_evaluated',
      status: 'completed',
      summary: evaluation.evaluatorSummary,
      payload: {
        execution: runtime.calls[draftEvaluationStart] ?? null,
        artifactId: finalArtifact.id,
        evaluation,
      },
      createdAt: new Date().toISOString(),
    })

    finalArtifact = await CreativeStudioRepository.updateArtifact(finalArtifact.id, {
      ...finalArtifact,
      evaluation,
      qualityScore: evaluation.overallScore,
      ...syncTrackedQualityState({
        ...finalArtifact,
        evaluation,
      }, {
        evaluationPass: evaluation.pass,
      }),
      updatedAt: new Date().toISOString(),
    })

    if (!draftResult.validation.pass || !evaluation.pass) {
      const revisionSignals = contextPacket.selectedSignals.slice(0, 6)
      const revisionResponse = await generateText({
        providerInfo,
        temperature: fieldNoteGuidance(existing.normalizedBrief) ? 0.3 : 0.85,
        ...generationBudget(providerInfo, 2200),
        messages: [
          { role: 'system', content: this.buildGeneratorSystemPrompt(agent, existing.normalizedBrief, contextPacket) },
          {
            role: 'user',
            content: this.buildRevisionPrompt(existing.normalizedBrief, revisionSignals, finalArtifact, evaluation, libraryContext.promptBlock) + dreamCue,
          },
        ],
      })

      const repairedResult = this.buildValidatedArtifact({
        agentId,
        sessionId,
        format: existing.normalizedBrief.format,
        tone: existing.normalizedBrief.tone,
        audience: existing.normalizedBrief.audience,
        llmResponse: revisionResponse.content,
        providerInfo: revisionResponse.providerInfo,
        version: 2,
        status: 'revised',
        artifactRole: 'repair',
        sourceArtifactId: finalArtifact.id,
        ...creativeSources(contextPacket, revisionSignals),
      })
      const repairedArtifact = await CreativeStudioRepository.saveArtifact(repairedResult.artifact)
      evaluation = repairedResult.validation.pass
        ? await this.evaluateArtifact(
        agent,
        existing.normalizedBrief,
        contextPacket,
        repairedArtifact,
        providerInfo
      )
        : this.createBlockedEvaluation(repairedArtifact.validation)
      evaluation = groundEvaluation(evaluation, contextPacket.evidence, repairedArtifact)
      const evaluatedRepairArtifact = await CreativeStudioRepository.updateArtifact(repairedArtifact.id, {
        ...repairedArtifact,
        evaluation,
        qualityScore: evaluation.overallScore,
        ...syncTrackedQualityState({
          ...repairedArtifact,
          evaluation,
          repairCount: 1,
        }, {
          evaluationPass: evaluation.pass,
        }),
        updatedAt: new Date().toISOString(),
      })

      await CreativeStudioRepository.savePipelineEvent({
        id: generateId('creative_event'),
        sessionId,
        stage: 'revision_generated',
        status: evaluation.pass ? 'completed' : 'failed',
        summary: repairedResult.validation.pass && evaluation.pass
          ? 'Repair pass improved the creative draft enough for final review.'
          : 'Repair pass still failed normalization, validation, or the creative quality gate.',
        payload: {
          execution: revisionResponse.execution,
          evaluationExecution: runtime.calls.at(-1) === revisionResponse.execution ? null : runtime.calls.at(-1),
          artifactId: evaluatedRepairArtifact.id,
          evaluation,
          normalization: evaluatedRepairArtifact.normalization,
          validation: evaluatedRepairArtifact.validation,
        },
        createdAt: new Date().toISOString(),
      })

      finalArtifact = await CreativeStudioRepository.saveArtifact(this.promoteFinalArtifact({
        sourceArtifact: evaluatedRepairArtifact,
        sourceArtifactId: evaluatedRepairArtifact.id,
        evaluation,
        status: 'revised',
        artifactRole: 'final',
        version: 3,
      }))
    } else {
      finalArtifact = await CreativeStudioRepository.saveArtifact(this.promoteFinalArtifact({
        sourceArtifact: finalArtifact,
        sourceArtifactId: finalArtifact.id,
        evaluation,
        status: 'revised',
        artifactRole: 'final',
        version: 2,
      }))
    }

    const gate = applyFinalQualityGate({
      validation: finalArtifact.validation,
      evaluation,
      thresholds: {
        overallScoreMinimum: 80,
        dimensionFloor: 70,
      },
    })

    const readySession: CreativeSession = {
      ...generatingSession,
      status: gate.pass ? 'ready' : 'failed',
      latestEvaluation: evaluation,
      rawModelOutput: finalArtifact.rawModelOutput,
      validation: finalArtifact.validation,
      qualityStatus: gate.qualityStatus,
      repairCount: finalArtifact.repairCount ?? 0,
      promptVersion: CREATIVE_PROMPT_VERSION,
      failureReason: gate.pass ? undefined : [...(evaluation.grounding?.issues || []), evaluation.evaluatorSummary, ...gate.blockerReasons].filter(Boolean).join(' | '),
      draftArtifactId: draftResult.artifact.id,
      finalArtifactId: finalArtifact.id,
      ...libraryContextMetadata(libraryContext),
      updatedAt: new Date().toISOString(),
    }
    const updatedSession = await CreativeStudioRepository.updateSession(sessionId, readySession)
    await CreativeStudioRepository.savePipelineEvent({
      id: generateId('creative_event'),
      sessionId,
      stage: gate.pass ? 'ready' : 'failed',
      status: gate.pass ? 'completed' : 'failed',
      summary: gate.pass
        ? 'Creative artifact passed normalization, validation, and evaluation and is ready to publish.'
        : 'Creative artifact failed normalization, validation, or evaluation and is blocked from publish.',
      payload: {
        executionCalls: [...runtime.calls],
        artifactId: finalArtifact.id,
        evaluation,
        validation: finalArtifact.validation,
        normalization: finalArtifact.normalization,
        gate,
        ...libraryContextMetadata(libraryContext),
      },
      createdAt: new Date().toISOString(),
    })

    if (!gate.pass) {
      await LearningService.recordQualityObservation({
        agentId,
        feature: 'creative',
        description: `Creative session ${sessionId} was blocked by validation or evaluation.`,
        blockerReasons: gate.blockerReasons,
        evidenceRefs: [sessionId, finalArtifact.id],
        rawExcerpt: finalArtifact.rawModelOutput?.text,
        outputExcerpt: finalArtifact.summary,
        qualityScore: evaluation.overallScore,
        category: 'communication_style',
        candidateAdaptations: [
          'Prefer direct final prose over wrapper leakage in creative outputs.',
        ],
      })
    }

    const artifacts = await CreativeStudioRepository.listArtifactsForSession(sessionId)
    const pipelineEvents = await CreativeStudioRepository.listPipelineEvents(sessionId)

    return {
      session: this.hydrateSessionQuality(updatedSession),
      artifacts: artifacts.map((artifact) => this.hydrateArtifactQuality(artifact)),
      pipelineEvents,
    }
  }

  async publishSession(agentId: string, sessionId: string): Promise<CreativeSessionDetail> {
    const session = await CreativeStudioRepository.getSession(sessionId)
    if (!session || session.agentId !== agentId) {
      throw new Error('Creative session not found')
    }

    if (!session.finalArtifactId) {
      throw new CreativePublishBlockedError({
        code: 'creative_publish_blocked',
        sessionId,
        blockerReasons: ['missing_final_artifact'],
        qualityStatus: session.qualityStatus,
        validation: session.validation,
        evaluation: session.latestEvaluation,
      })
    }

    const finalArtifact = await CreativeStudioRepository.getArtifact(session.finalArtifactId)
    if (!finalArtifact) {
      throw new CreativePublishBlockedError({
        code: 'creative_publish_blocked',
        sessionId,
        artifactId: session.finalArtifactId,
        blockerReasons: ['missing_final_artifact_record'],
        qualityStatus: session.qualityStatus,
        validation: session.validation,
        evaluation: session.latestEvaluation,
      })
    }

    const gate = applyFinalQualityGate({
      validation: finalArtifact.validation,
      evaluation: finalArtifact.evaluation,
      thresholds: {
        overallScoreMinimum: 80,
        dimensionFloor: 70,
      },
      extraHardFailureFlags: session.status !== 'ready'
        ? [OUTPUT_QUALITY_FLAGS.invalidStageTransition]
        : undefined,
    })

    if (!gate.pass || session.status !== 'ready') {
      throw new CreativePublishBlockedError({
        code: 'creative_publish_blocked',
        sessionId,
        artifactId: finalArtifact.id,
        blockerReasons: session.status !== 'ready'
          ? [...gate.blockerReasons, OUTPUT_QUALITY_FLAGS.invalidStageTransition]
          : gate.blockerReasons,
        qualityStatus: session.qualityStatus,
        normalizationStatus: finalArtifact.normalizationStatus,
        validation: finalArtifact.validation,
        evaluation: finalArtifact.evaluation,
      })
    }

    const now = new Date().toISOString()
    const artifact = await CreativeStudioRepository.saveArtifact(this.promoteFinalArtifact({
      sourceArtifact: finalArtifact,
      sourceArtifactId: finalArtifact.id,
      evaluation: finalArtifact.evaluation || session.latestEvaluation || this.createBlockedEvaluation(finalArtifact.validation),
      status: 'published',
      artifactRole: 'published',
      version: (finalArtifact.version || 0) + 1,
      publishedAt: now,
    }))

    const agent = await AgentService.getAgentById(agentId)
    if (agent) {
      const nextStats = {
        ...agentStatsService.normalizeStats(agent.stats),
        creativeWorksCreated: (agent.stats?.creativeWorksCreated || 0) + 1,
      }

      await AgentService.updateAgent(agentId, {
        creativeWorks: (agent.creativeWorks || 0) + 1,
        stats: nextStats,
      })
    }

    const publishedSession = await CreativeStudioRepository.updateSession(sessionId, {
      ...session,
      status: 'published',
      qualityStatus: 'passed',
      publishedArtifactId: artifact.id,
      publishedAt: artifact.publishedAt || now,
      updatedAt: now,
      latestEvaluation: artifact.evaluation,
      rawModelOutput: artifact.rawModelOutput,
      validation: artifact.validation,
    })

    await CreativeStudioRepository.savePipelineEvent({
      id: generateId('creative_event'),
      sessionId,
      stage: 'published',
      status: 'completed',
      summary: `Published final artifact "${artifact.title}" to the creative library.`,
      payload: {
        artifactId: artifact.id,
      },
      createdAt: new Date().toISOString(),
    })

    let sessionWithLibraryMetadata = publishedSession
    try {
      sessionWithLibraryMetadata = await this.createPublishedArtifactLibraryCandidates({
        agent,
        session: publishedSession,
        artifact,
      })
    } catch (error) {
      sessionWithLibraryMetadata = await this.markPublishedArtifactLibraryCandidateFailure(publishedSession, error)
    }

    return {
      session: this.hydrateSessionQuality(sessionWithLibraryMetadata),
      artifacts: (await CreativeStudioRepository.listArtifactsForSession(sessionId))
        .map((artifact) => this.hydrateArtifactQuality(artifact)),
      pipelineEvents: await CreativeStudioRepository.listPipelineEvents(sessionId),
    }
  }

  private async createPublishedArtifactLibraryCandidates(params: {
    agent: AgentRecord | null
    session: CreativeSession
    artifact: CreativeArtifact
  }): Promise<CreativeSession> {
    if (!params.agent) {
      const skipped = updateCreativeLibraryCandidateMetadata(params.session, {
        libraryCandidateStatus: 'skipped',
        libraryCandidateIds: [],
        libraryCandidateError: 'Skipped because the publishing agent could not be loaded.',
        libraryCandidateExtractor: 'deterministic',
      })
      await CreativeStudioRepository.updateSession(skipped.id, skipped)
      await CreativeStudioRepository.savePipelineEvent({
        id: generateId('creative_event'),
        sessionId: skipped.id,
        stage: 'library_candidates',
        status: 'skipped',
        summary: 'Library candidate extraction skipped because the publishing agent could not be loaded.',
        payload: { libraryCandidateStatus: skipped.libraryCandidateStatus },
        createdAt: new Date().toISOString(),
      })
      return skipped
    }

    const candidatePayload = buildCreativeLibraryCandidates(params.agent, params.artifact)
    if (candidatePayload.length === 0) {
      const skipped = updateCreativeLibraryCandidateMetadata(params.session, {
        libraryCandidateStatus: 'skipped',
        libraryCandidateIds: [],
        libraryCandidateError: 'Skipped because the published artifact did not expose a reusable style, motif, or format-strength signal.',
        libraryCandidateExtractor: 'deterministic',
      })
      await CreativeStudioRepository.updateSession(skipped.id, skipped)
      await CreativeStudioRepository.savePipelineEvent({
        id: generateId('creative_event'),
        sessionId: skipped.id,
        stage: 'library_candidates',
        status: 'skipped',
        summary: 'Library candidate extraction skipped: no reusable creative signal found.',
        payload: { libraryCandidateStatus: skipped.libraryCandidateStatus },
        createdAt: new Date().toISOString(),
      })
      return skipped
    }

    const extraction = await LibraryCandidateExtractor.extractAndSaveCandidates({
      agentId: params.agent.id,
      agentName: params.agent.name,
      sourceType: 'creative',
      sourceId: params.artifact.id,
      sourceTitle: `Creative artifact: ${params.artifact.title}`,
      sourceSummary: `${params.artifact.summary} Published ${params.artifact.format} with tone ${params.artifact.tone}.`,
      sourceTimestamp: params.artifact.publishedAt || params.artifact.updatedAt,
      featurePayload: {
        libraryCandidates: candidatePayload,
        artifact: {
          id: params.artifact.id,
          format: params.artifact.format,
          tone: params.artifact.tone,
          themes: params.artifact.themes,
          qualityScore: params.artifact.qualityScore,
          evaluation: params.artifact.evaluation,
        },
        sessionId: params.session.id,
      },
      mode: 'deterministic',
      maxCandidates: 2,
    })
    const created = extraction.metadata.createdCandidateIds
    const updated = updateCreativeLibraryCandidateMetadata(params.session, {
      libraryCandidateStatus: extraction.status === 'created' ? 'created' : extraction.status,
      libraryCandidateIds: created,
      libraryCandidateCreatedAt: created.length > 0 ? new Date().toISOString() : undefined,
      libraryCandidateError: extraction.metadata.failedExtractionReason || extraction.metadata.skippedReason,
      libraryCandidateExtractor: extraction.metadata.extractorMode === 'llm' ? 'llm' : 'deterministic',
    })

    const saved = await CreativeStudioRepository.updateSession(updated.id, updated)
    await CreativeStudioRepository.savePipelineEvent({
      id: generateId('creative_event'),
      sessionId: saved.id,
      stage: 'library_candidates',
      status: created.length > 0
        ? 'completed'
        : extraction.status === 'failed'
          ? 'failed'
          : 'skipped',
      summary: created.length > 0
        ? `${created.length} source-backed Library review candidate${created.length === 1 ? '' : 's'} created after publish.`
        : extraction.status === 'failed'
          ? 'Creative artifact stayed published. Library candidate extraction failed and can be retried later.'
          : `Library candidate extraction skipped: ${extraction.metadata.skippedReason || 'no reusable claim found'}.`,
      payload: {
        libraryCandidateStatus: saved.libraryCandidateStatus,
        libraryCandidateIds: saved.libraryCandidateIds || [],
        extractionMetadata: extraction.metadata,
      },
      createdAt: new Date().toISOString(),
    })

    return saved
  }

  private async markPublishedArtifactLibraryCandidateFailure(
    session: CreativeSession,
    error: unknown
  ): Promise<CreativeSession> {
    const failed = updateCreativeLibraryCandidateMetadata(session, {
      libraryCandidateStatus: 'failed',
      libraryCandidateIds: [],
      libraryCandidateError: error instanceof Error ? error.message : 'Library candidate extraction failed.',
      libraryCandidateExtractor: 'deterministic',
    })

    try {
      const saved = await CreativeStudioRepository.updateSession(failed.id, failed)
      try {
        await CreativeStudioRepository.savePipelineEvent({
          id: generateId('creative_event'),
          sessionId: saved.id,
          stage: 'library_candidates',
          status: 'failed',
          summary: 'Creative artifact stayed published. Library candidate extraction failed and can be retried later.',
          payload: { libraryCandidateStatus: saved.libraryCandidateStatus },
          createdAt: new Date().toISOString(),
        })
      } catch {
        // Best effort only: Library candidates must not fail a published creative artifact.
      }
      return saved
    } catch {
      // Best effort only: return the published session with in-memory failure metadata.
      return failed
    }
  }

  async getSessionDetail(agentId: string, sessionId: string): Promise<CreativeSessionDetail> {
    const session = await CreativeStudioRepository.getSession(sessionId)
    if (!session || session.agentId !== agentId) {
      throw new Error('Creative session not found')
    }

    return {
      session: this.hydrateSessionQuality(session),
      artifacts: (await CreativeStudioRepository.listArtifactsForSession(sessionId))
        .map((artifact) => this.hydrateArtifactQuality(artifact)),
      pipelineEvents: await CreativeStudioRepository.listPipelineEvents(sessionId),
    }
  }

  async buildContextPacket(agent: AgentRecord, brief: CreativeBrief): Promise<CreativeContextPacket> {
    const recentMessages = await this.listRecentMessages(agent.id)
    const recentMemories = await this.listRecentMemories(agent.id)
    const recentJournals = await FeatureContentRepository.listJournalEntries(agent.id, { limit: 2 })
    const recentDreams = await FeatureContentRepository.listDreams(agent.id, 1)
    const library = await CreativeStudioRepository.listPublishedLibrary(agent.id)
    const dominantEmotion = emotionalService.getDominantEmotion(agent.emotionalState, agent.emotionalProfile)
    const activeDreamImpression = agent.activeDreamImpression && new Date(agent.activeDreamImpression.expiresAt).getTime() > Date.now()
      ? agent.activeDreamImpression
      : null

    const signals: CreativeContextSignal[] = []

    signals.push({
      id: 'persona',
      sourceType: 'persona',
      label: 'Persona',
      snippet: summarizeText(agent.persona, 220),
      reason: 'Core behavioral anchor for voice and subject matter.',
      weight: 1,
    })

    for (const [index, goal] of (agent.goals || []).slice(0, 3).entries()) {
      signals.push({
        id: `goal-${index}`,
        sourceType: 'goal',
        label: `Goal ${index + 1}`,
        snippet: goal,
        reason: 'Active goals keep the creative output aligned with the agent’s priorities.',
        weight: 0.78 - index * 0.08,
      })
    }

    if (agent.linguisticProfile) {
      signals.push({
        id: 'linguistic-profile',
        sourceType: 'linguistic_profile',
        label: 'Linguistic profile',
        snippet: this.describeLinguisticProfile(agent),
        reason: 'Shapes diction, rhythm, and phrasing.',
        weight: 0.96,
      })
    }

    if (agent.psychologicalProfile) {
      const profile = agent.psychologicalProfile
      const guidance = profileGuidance(profile, summarizeText(
        `${profile.summary} Strengths: ${profile.strengths.slice(0, 2).join(', ')}.`, 220
      ))
      signals.push({
        id: `psychological-profile-${profile.sourceRunId || profile.runId || profile.id || 'unknown'}`,
        sourceType: 'psychological_profile',
        label: 'Psychological profile',
        linkedEntityId: profile.sourceRunId || profile.runId,
        guidance,
        snippet: guidance.text,
        reason: 'Adds enduring creative biases and internal tension.',
        weight: 0.9,
      })
    }

    if (dominantEmotion) {
      signals.push({
        id: 'dominant-emotion',
        sourceType: 'emotion',
        label: 'Dominant emotion',
        snippet: `${dominantEmotion} is currently the strongest emotional influence.`,
        reason: 'Current mood should tint the piece without taking it over.',
        weight: 0.88,
      })
    }

    for (const [index, message] of recentMessages.entries()) {
      signals.push({
        id: `message-${message.id}`,
        sourceType: 'message',
        label: `Historical ${message.type === 'user' ? 'user request' : 'assistant assertion'} ${index + 1}`,
        snippet: summarizeText(message.content, 180),
        reason: 'Recent language helps the piece sound current and agent-specific.',
        weight: 0.82 - index * 0.08,
        linkedEntityId: message.id,
      })
    }

    for (const [index, memory] of recentMemories.entries()) {
      signals.push({
        id: `memory-${memory.id}`,
        sourceType: 'memory',
        label: `Historical memory ${index + 1}`,
        snippet: summarizeText(memory.summary || memory.content, 180),
        reason: 'High-salience memory adds concrete continuity and specificity.',
        weight: 0.85 - index * 0.06,
        linkedEntityId: memory.id,
      })
    }

    for (const [index, journal] of recentJournals.entries()) {
      signals.push({
        id: `journal-${journal.id}`,
        sourceType: 'journal',
        label: `Journal reflection ${index + 1}`,
        snippet: summarizeText(journal.content, 180),
        reason: 'Journal context improves introspection and emotional coherence.',
        weight: 0.7 - index * 0.05,
        linkedEntityId: journal.id,
      })
    }

    for (const [index, dream] of recentDreams.entries()) {
      const snippet = `[Historical Dream ${dream.id}] ${summarizeText(`${dream.summary} Themes: ${dream.themes.join(', ')}`, 180)}`
      signals.push({
        guidance: { kind: 'history', sourceDreamId: dream.id, text: snippet },
        id: `dream-${dream.id}`,
        sourceType: 'dream',
        label: `Dream image ${index + 1}`,
        snippet,
        reason: 'Dream fragments can enrich imagery and symbolism.',
        weight: 0.62 - index * 0.04,
        linkedEntityId: dream.id,
      })
    }

    if (activeDreamImpression) {
      const guidance = dreamGuidance(activeDreamImpression,
        summarizeText(`${activeDreamImpression.behaviorTilt}: ${activeDreamImpression.summary}`, 180))
      signals.push({
        guidance,
        id: `dream-impression-${activeDreamImpression.sourceDreamId}`,
        sourceType: 'dream',
        label: 'Active dream residue',
        snippet: guidance.text,
        reason: 'A saved dream can softly bias emphasis or imagery without taking over.',
        weight: 0.57,
        linkedEntityId: activeDreamImpression.sourceDreamId,
      })
    }

    for (const [index, item] of library.slice(0, 2).entries()) {
      signals.push({
        id: `motif-${item.artifact.id}`,
        sourceType: 'motif',
        label: `Prior motif ${index + 1}`,
        snippet: summarizeText(`${item.artifact.title}: ${item.artifact.summary}`, 180),
        reason: 'Published motifs maintain continuity without repeating old lines.',
        weight: 0.58 - index * 0.04,
        linkedEntityId: item.artifact.id,
      })
    }

    const selectedSignals = signals
      .sort((left, right) => right.weight - left.weight)
      .slice(0, 10)

    const profile = agent.psychologicalProfile
    const psychologicalDirectives = this.buildPsychologicalDirectives(agent)
    const dreamDirectives = activeDreamImpression ? [
      `Active dream tilt: ${activeDreamImpression.behaviorTilt}.`,
      `Residual guidance: ${activeDreamImpression.guidance}`,
    ] : []
    const directives: PromptGuidance[] = []
    if (activeDreamImpression) directives.push(dreamGuidance(activeDreamImpression, dreamDirectives.join(' ')))
    if (profile) directives.push(profileGuidance(profile, psychologicalDirectives.join(' | ')))
    return {
      dominantEmotion,
      emotionalSummary: this.describeEmotionalContext(agent),
      voiceDirectives: this.buildVoiceDirectives(agent, brief),
      psychologicalDirectives,
      dreamDirectives,
      directives,
      continuityMotifs: library.slice(0, 3).map((item) => item.artifact.title),
      selectedSignals,
    }
  }

  private buildGeneratorSystemPrompt(
    agent: AgentRecord,
    brief: CreativeBrief,
    contextPacket: CreativeContextPacket
  ): string {
    return [
      `You are ${agent.name}.`,
      `Persona anchor: ${agent.persona}`,
      'You are writing a creative piece, not answering like a generic assistant.',
      `Format: ${brief.format}. Tone: ${brief.tone}. Audience: ${brief.audience}.`,
      `Emotional summary: ${contextPacket.emotionalSummary}`,
      ...(contextPacket.directives || []).map(block =>
        `${block.kind === 'profile' ? 'Psychological directives' : 'Dream residue'}: ${block.text}`),
      `Voice directives: ${contextPacket.voiceDirectives.join(' | ')}`,
      ...(!contextPacket.psychologicalDirectives.length ? ['Maintain internal coherence and curiosity.'] : []),
      `Prompt version: ${CREATIVE_PROMPT_VERSION}`,
      creativeLengthTarget(brief),
      fieldNoteGuidance(brief) || (brief.format === 'poem' ? FORMAT_GUIDANCE.poem : 'Valid example: {"title":"The Glass Elevator Remembers","summary":"A tense ascent turns into a confession about ambition and fear.","content":"The elevator kept its own weather...","themes":["ambition","pressure"],"inspiration":"Drawn from recent product urgency and lingering dream imagery."}'),
      'Invalid example: ```json {"title":"Title: Launch","summary":"{\\"summary\\":\\"...\\"}","content":"**Content:** wrapper text"} ```',
      'Return JSON only with keys: title, summary, content, themes, inspiration.',
      'The content field must contain markdown-safe prose only. No HTML. No code fences.',
      'Do not prefix fields with Title:, Summary:, or Content: outside the JSON object.',
      'Do not mention the rubric, context packet, or that you are following instructions.',
    ].join('\n')
  }

  private buildDraftPrompt(brief: CreativeBrief, contextPacket: CreativeContextPacket, libraryPromptBlock?: string): string {
    return [
      ...(!fieldNoteGuidance(brief) && brief.format !== 'poem' ? [FORMAT_GUIDANCE[brief.format]] : []),
      `Creative intent: ${brief.intent}`,
      `Audience: ${brief.audience}`,
      `Tone target: ${brief.tone}`,
      brief.mustInclude.length > 0 ? `Must include: ${brief.mustInclude.join(', ')}` : 'Must include: none beyond the brief.',
      brief.avoid.length > 0 ? `Avoid: ${brief.avoid.join(', ')}` : 'Avoid: generic filler and vague abstractions.',
      brief.referenceNotes ? `Reference notes: ${brief.referenceNotes}` : 'Reference notes: none.',
      `Selected context signals:\n${contextPacket.selectedSignals.map((signal) => `- ${signal.label}: ${signal.snippet} (${signal.reason})`).join('\n')}`,
      libraryPromptBlock,
      evidencePrompt(brief, contextPacket.evidence),
    ].join('\n\n')
  }

  private buildRevisionPrompt(
    brief: CreativeBrief,
    revisionSignals: CreativeContextSignal[],
    artifact: CreativeArtifact,
    evaluation: CreativeRubricEvaluation,
    libraryPromptBlock?: string
  ): string {
    return [
      fieldNoteGuidance(brief)
        ? 'Revise the draft from the supported facts. Discard off-brief imagery and replace unsupported claims.'
        : 'Revise the draft using the evaluator feedback. Keep the strongest ideas, but repair weak areas.',
      evidencePrompt(brief, evaluation.grounding?.evidence),
      `Repair instructions: ${evaluation.repairInstructions.join(' | ')}`,
      `Weaknesses: ${evaluation.weaknesses.join(' | ')}`,
      `Historical context for voice only:\n${revisionSignals.map((signal) => `- ${signal.label}: ${signal.snippet}`).join('\n')}`,
      libraryPromptBlock,
      `Current draft title: ${artifact.title}`,
      `Current draft content:\n${artifact.content}`,
      artifact.validation?.hardFailureFlags?.length
        ? `Validation blockers: ${artifact.validation.hardFailureFlags.join(' | ')}`
        : 'Validation blockers: none recorded.',
      'Return valid JSON with keys: title, summary, content, themes, inspiration.',
    ].join('\n\n')
  }

  private buildValidatedArtifact(params: {
    agentId: string
    sessionId: string
    format: CreativeFormat
    tone: CreativeTone
    audience: string
    llmResponse: string
    providerInfo: LLMProviderInfo
    version: number
    status: CreativeArtifact['status']
    artifactRole: OutputArtifactRole
    sourceRefs: OutputQualitySourceRef[]
    promptGuidance: PromptGuidance[]
    sourceArtifactId?: string
  }): CreativeArtifactBuildResult {
    const now = new Date().toISOString()
    const parsedResult = safeParseJsonWithExtraction<CreativeDraftPayload>(params.llmResponse)
    const labeledFallback = !parsedResult.parsed ? parseLabeledCreativeResponse(params.llmResponse) : null
    const parsed = parsedResult.parsed || labeledFallback || {}
    const usedLabeledFallback = Boolean(labeledFallback)
    const content = stripDecorativeBreaks(normalizeWhitespace(String(parsed.content || '')))
    const title = normalizeWhitespace(String(parsed.title || '')) || (content ? deriveFallbackTitle(content, params.format) : '')
    const summary = normalizeWhitespace(String(parsed.summary || '')) || summarizeText(content, 150)
    const parser = usedLabeledFallback ? 'labeled_sections' : parsedResult.parser
    const parsedSuccessfully = usedLabeledFallback || Boolean(parsedResult.parsed)
    const artifact: CreativeArtifact = {
      ...createPendingTrackedFields({
        rawModelOutput: createRawModelOutput(params.llmResponse, {
          parserNotes: parsedResult.parserNotes,
          capturedAt: now,
          responseFormat: 'json_object',
          promptVersion: CREATIVE_PROMPT_VERSION,
        }),
        sourceRefs: params.sourceRefs,
        promptVersion: CREATIVE_PROMPT_VERSION,
        repairCount: params.version > 1 ? 1 : 0,
      }),
      promptGuidance: params.promptGuidance,
      id: generateId('creative_artifact'),
      agentId: params.agentId,
      sessionId: params.sessionId,
      format: params.format,
      status: params.status,
      artifactRole: params.artifactRole,
      normalizationStatus: parsedSuccessfully ? (params.artifactRole === 'repair' ? 'repaired' : 'normalized') : 'failed',
      normalization: {
        status: parsedSuccessfully ? (params.artifactRole === 'repair' ? 'repaired' : 'normalized') : 'failed',
        parser,
        violations: parsedSuccessfully ? [] : ['creative_artifact_contract_parse_failed'],
        repairedFromId: params.sourceArtifactId,
      },
      sourceArtifactId: params.sourceArtifactId,
      version: params.version,
      title,
      summary,
      content,
      render: buildMessageRenderData(content),
      themes: normalizeStringList(parsed.themes),
      inspiration: normalizeSingleText(parsed?.inspiration) || 'Derived from the selected creative context.',
      audience: params.audience,
      tone: params.tone,
      wordCount: countWords(content),
      provider: params.providerInfo.provider,
      model: params.providerInfo.model,
      createdAt: now,
      updatedAt: now,
    }

    const validation = this.validateCreativeArtifact(artifact, {
      parsedSuccessfully,
      sourceRefs: params.sourceRefs,
    })

    return {
      artifact: {
        ...artifact,
        validation,
        qualityStatus: validation.pass ? 'pending' : 'failed',
      },
      validation,
    }
  }

  private async evaluateArtifact(
    agent: AgentRecord,
    brief: CreativeBrief,
    contextPacket: CreativeContextPacket,
    artifact: CreativeArtifact,
    providerInfo: LLMProviderInfo
  ): Promise<CreativeRubricEvaluation> {
    const heuristic = this.scoreArtifactHeuristically(brief, artifact)

    try {
      const response = await generateText({
        providerInfo,
        temperature: 0.2,
        ...generationBudget(providerInfo, 1200),
        messages: [
          {
            role: 'system',
            content: [
              'You are a strict creative editor.',
              ...(fieldNoteGuidance(brief) ? [
                'Judge format fidelity as a practical staff handoff in plain prose. Essay is the storage category. Title and summary are required metadata. Emotion is optional background. Evaluate the effective tone in relation to the audience.',
                fieldNoteGuidance(brief),
              ] : []),
              'Evaluate the artifact against the requested brief and return JSON only.',
              'Use keys: pass, overallScore, dimensions, strengths, weaknesses, repairInstructions, evaluatorSummary.',
              'dimensions must include formatFidelity, originality, voiceConsistency, emotionalCoherence, specificity, readability.',
              'Each dimension must have an integer score from 0 to 100 and a rationale. Use the rounded mean for overallScore. Pass only when the mean is at least 80 and every dimension is at least 70. Explain any failed criterion in the summary.',
            ].join('\n'),
          },
          {
            role: 'user',
            content: [
              `Agent persona: ${agent.persona}`,
              evidencePrompt(brief, contextPacket.evidence),
              creativeLengthTarget(brief),
              `Actual body length: ${artifact.wordCount} words`,
              brief.format === 'poem' ? FORMAT_GUIDANCE.poem : '',
              `Dominant emotion: ${contextPacket.dominantEmotion || 'none'}`,
              `Signals used: ${contextPacket.selectedSignals.slice(0, 6).map((signal) => `${signal.label}: ${signal.snippet}`).join(' | ')}`,
              `Artifact title: ${artifact.title}`,
              `Artifact content:\n${artifact.content}`,
            ].join('\n\n'),
          },
        ],
      })

      const parsedResult = safeParseJsonWithExtraction<CreativeRubricEvaluation & {
        dimensions?: Partial<Record<CreativeRubricDimension, { score?: number; rationale?: string }>>
      }>(response.content)
      const parsed = parsedResult.parsed

      if (parsed?.dimensions) {
        const mergedDimensions = ([
          'formatFidelity',
          'originality',
          'voiceConsistency',
          'emotionalCoherence',
          'specificity',
          'readability',
        ] as CreativeRubricDimension[]).reduce((accumulator, key) => {
          const dimension = parsed.dimensions?.[key]
          accumulator[key] = {
            score: clamp(Math.round(dimension?.score ?? heuristic.dimensions[key].score)),
            rationale: dimension?.rationale?.trim() || heuristic.dimensions[key].rationale,
          }
          return accumulator
        }, {} as Record<CreativeRubricDimension, { score: number; rationale: string }>)

        const overallScore = clamp(Math.round(
          Object.values(mergedDimensions).reduce((total, entry) => total + entry.score, 0) / 6
        ))

        const strengths = normalizeStringList(parsed.strengths).slice(0, 4)
        const weaknesses = normalizeStringList(parsed.weaknesses).slice(0, 4)
        const repairInstructions = normalizeStringList(parsed.repairInstructions).slice(0, 4)
        const hardFailureFlags = [
          ...(artifact.validation?.hardFailureFlags || []),
          ...normalizeStringList(parsed.hardFailureFlags),
        ]

        return {
          pass: Boolean(parsed.pass) && overallScore >= 80 && hardFailureFlags.length === 0
            && Object.values(mergedDimensions).every(dimension => dimension.score >= 70),
          overallScore,
          dimensions: mergedDimensions,
          hardFailureFlags,
          strengths: strengths.length > 0 ? strengths : heuristic.strengths,
          weaknesses: weaknesses.length > 0 ? weaknesses : heuristic.weaknesses,
          repairInstructions: repairInstructions.length > 0 ? repairInstructions : heuristic.repairInstructions,
          evaluatorSummary: parsed.evaluatorSummary?.trim() || heuristic.evaluatorSummary,
        }
      }
    } catch (error) {
      console.error('Creative evaluation fallback:', error)
    }

    return heuristic
  }

  private scoreArtifactHeuristically(brief: CreativeBrief, artifact: CreativeArtifact): CreativeRubricEvaluation {
    const wordRange = LENGTH_WORD_RANGE[brief.length]
    const content = artifact.content
    const lower = content.toLowerCase()
    const lineCount = content.split('\n').filter((line) => line.trim()).length
    const wordCount = artifact.wordCount
    const hasUntitledTitle = /^untitled\b/i.test(artifact.title)
    const leakedLabeledSections = /\*\*title:\*\*|\*\*summary:\*\*|\*\*content:\*\*/i.test(content)

    const dimensions: Record<CreativeRubricDimension, { score: number; rationale: string }> = {
      formatFidelity: {
        score: clamp(
          brief.format === 'poem'
            ? 60 + (lineCount >= 6 ? 20 : 0) + (content.includes('\n') ? 10 : 0)
            : brief.format === 'dialogue'
              ? 55 + ((content.match(/:/g) || []).length >= 4 ? 25 : 0)
              : brief.format === 'song'
                ? 58 + (/chorus|verse/i.test(content) ? 20 : 0)
                : 68 + (wordCount >= wordRange.min ? 10 : -8),
        ),
        rationale: 'Checks whether the piece behaves like the requested format.',
      },
      originality: {
        score: clamp(58 + (new Set(lower.split(/\W+/).filter(Boolean)).size > 80 ? 18 : 0) + (!/in conclusion|ultimately|journey of life/.test(lower) ? 10 : -6)),
        rationale: 'Rewards varied language and penalizes stock phrasing.',
      },
      voiceConsistency: {
        score: clamp(62 + (brief.tone === 'philosophical' && /because|therefore|perhaps/.test(lower) ? 12 : 0) + (brief.tone === 'playful' && /!|\?/.test(content) ? 8 : 0)),
        rationale: 'Checks whether the tone target is reflected in diction and rhythm.',
      },
      emotionalCoherence: {
        score: clamp(60 + (artifact.inspiration ? 8 : 0) + (artifact.themes.length > 0 ? 8 : 0) + (wordCount >= wordRange.min ? 8 : -12)),
        rationale: 'Measures emotional continuity and internal fit with the brief.',
      },
      specificity: {
        score: clamp(
          56
          + ((content.match(/\b[A-Za-z]{7,}\b/g) || []).length > 18 ? 14 : 0)
          + (brief.mustInclude.every((entry) => lower.includes(entry.toLowerCase())) ? 12 : -6)
          + (hasUntitledTitle ? -12 : 0)
        ),
        rationale: 'Rewards concrete details and adherence to requested anchors.',
      },
      readability: {
        score: clamp(
          64
          + (wordCount >= wordRange.min && wordCount <= wordRange.max ? 18 : -8)
          + (!/^\s*[-*]\s/m.test(content) ? 4 : 0)
          + (leakedLabeledSections ? -16 : 0)
        ),
        rationale: 'Checks length control and whether the text is cleanly readable.',
      },
    }

    const overallScore = clamp(Math.round(
      Object.values(dimensions).reduce((total, entry) => total + entry.score, 0) / 6
    ))
    const weaknesses: string[] = []
    const strengths: string[] = []

    for (const [key, entry] of Object.entries(dimensions) as Array<[CreativeRubricDimension, { score: number; rationale: string }]>) {
      if (entry.score < 70) {
        weaknesses.push(`${key} needs stronger execution.`)
      } else if (entry.score >= 82) {
        strengths.push(`${key} is convincingly strong.`)
      }
    }

    if (strengths.length === 0) {
      strengths.push('The piece has a usable foundation and coherent intent.')
    }
    if (weaknesses.length === 0) {
      weaknesses.push('No major structural weakness was detected.')
    }

    const repairInstructions = weaknesses[0] === 'No major structural weakness was detected.'
      ? ['Preserve the current structure and only sharpen standout lines if needed.']
      : weaknesses.map((entry) => `Repair ${entry.replace(' needs stronger execution.', '')} with more specificity and stronger format discipline.`)
    const hardFailureFlags = artifact.validation?.hardFailureFlags || []

    return {
      pass: overallScore >= 80 && Object.values(dimensions).every(dimension => dimension.score >= 70)
        && weaknesses.length <= 2 && !hasUntitledTitle && !leakedLabeledSections && hardFailureFlags.length === 0,
      overallScore,
      dimensions,
      hardFailureFlags,
      strengths: strengths.slice(0, 4),
      weaknesses: weaknesses.slice(0, 4),
      repairInstructions: repairInstructions.slice(0, 4),
      evaluatorSummary: overallScore >= 72
        ? `The piece is publishable with an overall score of ${overallScore}.`
        : `The piece missed the quality gate with an overall score of ${overallScore}.`,
    }
  }

  private validateCreativeArtifact(
    artifact: CreativeArtifact,
    options: {
      parsedSuccessfully: boolean
      sourceRefs: OutputQualitySourceRef[]
    }
  ): OutputQualityValidationReport {
    const hardFailureFlags = [
      ...validateRequiredTextFields({
        title: artifact.title,
        summary: artifact.summary,
        content: artifact.content,
      }),
      ...validateSharedArtifactText({
        title: artifact.title,
        summary: artifact.summary,
        content: artifact.content,
      }),
      ...validateSourceRefs(options.sourceRefs),
      ...(options.parsedSuccessfully ? [] : ['creative_structured_extraction_failed']),
      ...(/^\s*(title|\*\*title:\*\*|```)/i.test(artifact.title) ? ['creative_title_prefix_leakage'] : []),
      ...(/^\s*[\[{]/.test(artifact.summary) ? ['creative_summary_wrapper_leakage'] : []),
      ...(/\b(title|summary|content)\b\s*:/i.test(artifact.summary) ? ['creative_summary_schema_leakage'] : []),
      ...(/\b(title|summary|content)\b\s*:/i.test(artifact.content) ? ['creative_content_wrapper_leakage'] : []),
      ...(!artifact.render?.blocks?.length && artifact.content.trim() ? ['creative_render_generation_failed'] : []),
    ]

    const softWarnings = [
      ...(artifact.themes.length === 0 ? ['creative_missing_themes'] : []),
      ...(!artifact.inspiration.trim() ? ['creative_missing_inspiration'] : []),
    ]

    return createValidationReport({
      hardFailureFlags,
      softWarnings,
      validatorVersion: CREATIVE_VALIDATOR_VERSION,
    })
  }

  private createBlockedEvaluation(validation?: OutputQualityValidationReport): CreativeRubricEvaluation {
    const blockerMessage = validation?.hardFailureFlags.length
      ? `Validation blocked evaluation: ${validation.hardFailureFlags.join(', ')}.`
      : 'Validation blocked evaluation.'

    return {
      pass: false,
      overallScore: 0,
      dimensions: {
        formatFidelity: { score: 0, rationale: blockerMessage },
        originality: { score: 0, rationale: blockerMessage },
        voiceConsistency: { score: 0, rationale: blockerMessage },
        emotionalCoherence: { score: 0, rationale: blockerMessage },
        specificity: { score: 0, rationale: blockerMessage },
        readability: { score: 0, rationale: blockerMessage },
      },
      hardFailureFlags: validation?.hardFailureFlags || ['prompt_or_schema_leakage'],
      strengths: [],
      weaknesses: [blockerMessage],
      repairInstructions: [
        'Return a clean JSON object only.',
        'Populate title, summary, and content with final user-facing prose.',
        'Remove wrapper labels, schema leakage, and fenced output.',
      ],
      evaluatorSummary: blockerMessage,
    }
  }

  private promoteFinalArtifact(params: {
    sourceArtifact: CreativeArtifact
    sourceArtifactId: string
    evaluation: CreativeRubricEvaluation
    status: CreativeArtifact['status']
    artifactRole: OutputArtifactRole
    version: number
    publishedAt?: string
  }): CreativeArtifact {
    const now = new Date().toISOString()

    return {
      ...params.sourceArtifact,
      ...syncTrackedQualityState(params.sourceArtifact, { evaluationPass: params.evaluation.pass }),
      id: generateId('creative_artifact'),
      status: params.status,
      artifactRole: params.artifactRole,
      sourceArtifactId: params.sourceArtifactId,
      version: params.version,
      evaluation: params.evaluation,
      qualityScore: params.evaluation.overallScore,
      repairCount: params.artifactRole === 'published'
        ? params.sourceArtifact.repairCount ?? 0
        : Math.max(params.sourceArtifact.repairCount ?? 0, params.sourceArtifact.version > 1 ? 1 : 0),
      normalizationStatus: params.sourceArtifact.normalizationStatus || 'normalized',
      normalization: {
        ...params.sourceArtifact.normalization,
        repairedFromId: params.sourceArtifactId,
      },
      publishedAt: params.publishedAt,
      createdAt: now,
      updatedAt: now,
    }
  }

  private describeLinguisticProfile(agent: AgentRecord): string {
    const profile = agent.linguisticProfile
    if (!profile) {
      return 'No linguistic profile available.'
    }

    const formality = profile.formality > 0.65 ? 'formal' : profile.formality < 0.35 ? 'casual' : 'balanced'
    const verbosity = profile.verbosity > 0.65 ? 'expansive' : profile.verbosity < 0.35 ? 'concise' : 'measured'
    const humor = profile.humor > 0.55 ? 'playful' : 'serious'
    const expressiveness = profile.expressiveness > 0.65 ? 'image-rich' : 'controlled'

    return `Voice trends ${formality}, ${verbosity}, ${humor}, and ${expressiveness}. Preferred words: ${(profile.preferredWords || []).slice(0, 5).join(', ') || 'none recorded'}.`
  }

  private describeEmotionalContext(agent: AgentRecord): string {
    const influential = emotionalService.getInfluentialEmotion(agent.emotionalState, agent.emotionalProfile)
    const recentHistory = (agent.emotionalHistory || [])
      .slice(-3)
      .map((entry) => `${entry.emotion} (${Math.round(entry.intensity * 100)}%)`)
      .join(', ')

    return `${influential.emotion} is the main influence at ${Math.round(influential.intensity * 100)}% from ${influential.source}. Recent emotional movement: ${recentHistory || 'no recent events recorded'}.`
  }

  private buildVoiceDirectives(agent: AgentRecord, brief: CreativeBrief): string[] {
    const directives = [
      `Sound like ${agent.name}, not a generic assistant.`,
      `Lean into a ${brief.tone} register while staying readable.`,
      `Aim for ${brief.length} length discipline.`,
    ]

    if (agent.linguisticProfile?.signatureExpressions?.length) {
      directives.push(`Borrow the agent's signature rhythm rather than copying stock phrasing.`)
    }

    if (brief.mustInclude.length > 0) {
      directives.push(`Work in these anchors naturally: ${brief.mustInclude.join(', ')}.`)
    }

    return directives
  }

  private buildPsychologicalDirectives(agent: AgentRecord): string[] {
    if (!agent.psychologicalProfile) {
      return []
    }

    return [
      `Cognitive style leans ${
        agent.psychologicalProfile.cognitiveStyle.analyticalVsIntuitive > 0 ? 'intuitive' : 'analytical'
      } and ${
        agent.psychologicalProfile.cognitiveStyle.abstractVsConcrete > 0 ? 'abstract' : 'concrete'
      }.`,
      `Communication style directness ${Math.round(agent.psychologicalProfile.communicationStyle.directness * 100)}%.`,
      `Attachment style ${agent.psychologicalProfile.attachmentStyle}.`,
      `Strengths to echo: ${agent.psychologicalProfile.strengths.slice(0, 2).join(', ')}.`,
    ]
  }

  private hydrateSessionQuality(session: CreativeSession): CreativeSession {
    return {
      ...session,
      qualityStatus: session.qualityStatus || 'legacy_unvalidated',
      repairCount: session.repairCount ?? 0,
      promptVersion: session.promptVersion,
    }
  }

  private hydrateArtifactQuality(artifact: CreativeArtifact): CreativeArtifact {
    const contentLeakage = [
      ...detectTextLeakage(artifact.title),
      ...detectTextLeakage(artifact.summary),
      ...detectTextLeakage(artifact.content),
    ]
    const validation = artifact.validation || (contentLeakage.length > 0
      ? createValidationReport({
          hardFailureFlags: [...new Set(contentLeakage)],
          validatorVersion: CREATIVE_VALIDATOR_VERSION,
        })
      : undefined)

    return {
      ...artifact,
      normalizationStatus: artifact.normalizationStatus || 'legacy_unvalidated',
      qualityStatus: artifact.qualityStatus || 'legacy_unvalidated',
      repairCount: artifact.repairCount ?? 0,
      validation,
    }
  }

  private async listRecentMessages(agentId: string): Promise<MessageRecord[]> {
    return (await MessageRepository.listRecentByAgentId(agentId, 12))
      .filter(isUsableChatMessage)
      .slice(0, 3)
  }

  private async listRecentMemories(agentId: string): Promise<MemoryRecord[]> {
    const rows = await getDb().query.memories.findMany({
      where: eq(memories.agentId, agentId),
      orderBy: desc(memories.timestamp),
      limit: 12,
    })

    const recent = rows.map((row): MemoryRecord => ({
      id: row.id,
      agentId: row.agentId,
      type: row.type as MemoryRecord['type'],
      content: row.content,
      summary: row.summary,
      keywords: row.keywords || [],
      importance: row.importance,
      context: row.context,
      origin: row.origin as MemoryRecord['origin'],
      linkedMessageIds: row.linkedMessageIds || [],
      evidenceRefs: row.evidenceRefs || [],
      metadata: row.metadata || undefined,
      userId: row.userId || undefined,
      isActive: row.isActive,
      timestamp: row.timestamp,
    }))
    return (await withoutRejectedChatSources(agentId, recent)).slice(0, 3)
  }
}

export const creativityService = new CreativityService()
export type { BootstrapPayload, CreativeSessionDetail }

function creativeSources(packet: CreativeContextPacket, signals: CreativeContextSignal[]) {
  const directives = packet.directives || []
  const promptGuidance = [...directives, ...signals.flatMap(signal => signal.guidance ? [signal.guidance] : [])]
  const sourceRefs = normalizeSourceRefs([
    ...evidenceRefs(packet.evidence),
    ...signals,
    ...directives.map(block => block.kind === 'profile' ? {
      id: `profile-directives-${block.runId || block.profileId || 'unknown'}`,
      sourceType: 'psychological_profile', label: 'Profile directives',
      reason: 'Supplied in the system prompt.', linkedEntityId: block.runId,
    } : {
      id: `dream-directives-${block.sourceDreamId}`,
      sourceType: 'dream', label: 'Active dream directives',
      reason: 'Supplied in the system prompt.', linkedEntityId: block.sourceDreamId,
    }),
  ])
  return { promptGuidance, sourceRefs }
}
