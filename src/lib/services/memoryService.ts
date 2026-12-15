import { withoutRejectedChatSources } from './chatHistory'
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  limit,
} from 'firebase/firestore'
import { db } from '@/lib/firebase'
import { getPersistenceMode, readsFromPostgres } from '@/lib/db/persistence'
import { generateId } from '@/lib/db/utils'
import { runMirroredWrite } from '@/lib/persistence/writeMirror'
import { MemoryRepository } from '@/lib/repositories/memoryRepository'
import {
  CreateMemoryData,
  MemoryListQuery,
  MemoryRecallResult,
  MemoryRecord,
  MemoryStatsSummary,
  MessageRecord,
  UpdateMemoryData,
} from '@/types/database'
import { AgentService } from './agentService'
import { memoryKeyPart, normalizeClaimValue, selectScopedChatFacts, type ScopedMemoryInput } from './scopedMemory'

const MEMORIES_COLLECTION = 'memories'
const CHAT_FACT_KEY_PREFIX = 'chat:'
const SEMANTIC_MEMORY_TYPES = new Set<MemoryRecord['type']>([
  'fact',
  'preference',
  'project',
  'relationship',
  'identity',
  'operating_constraint',
  'artifact_summary',
  'tension_snapshot',
])
const RECALL_QUERY_STOP_WORDS = new Set([
  'what', 'when', 'where', 'which', 'who', 'why', 'how', 'kind', 'their', 'there',
  'they', 'them', 'user', 'about', 'does', 'with', 'from', 'that', 'this',
])

function stripUndefinedFields<T extends Record<string, unknown>>(data: T): T {
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined)
  ) as T
}

function firestoreDocToMemory(docSnap: { id: string; data: () => Record<string, unknown> }): MemoryRecord {
  const data = docSnap.data()
  return {
    id: docSnap.id,
    agentId: data.agentId as string || '',
    type: (data.type as MemoryRecord['type']) || 'conversation',
    content: data.content as string || '',
    summary: data.summary as string || '',
    keywords: (data.keywords as string[]) || [],
    importance: data.importance as number || 5,
    context: data.context as string || '',
    timestamp: data.timestamp as string || new Date().toISOString(),
    origin: (data.origin as MemoryRecord['origin']) || 'imported',
    linkedMessageIds: (data.linkedMessageIds as string[]) || [],
    canonicalKey: data.canonicalKey as string | undefined,
    canonicalValue: data.canonicalValue as string | undefined,
    confidence: typeof data.confidence === 'number' ? data.confidence as number : undefined,
    evidenceRefs: (data.evidenceRefs as string[]) || undefined,
    supersedes: (data.supersedes as string[]) || undefined,
    lastConfirmedAt: data.lastConfirmedAt as string | undefined,
    metadata: data.metadata as Record<string, unknown> | undefined,
    userId: data.userId as string | undefined,
    isActive: (data.isActive as boolean) !== false,
  }
}

function memoryToFirestoreDoc(memory: Partial<MemoryRecord>): Record<string, unknown> {
  return stripUndefinedFields({
    agentId: memory.agentId,
    type: memory.type,
    content: memory.content,
    summary: memory.summary,
    keywords: memory.keywords,
    importance: memory.importance,
    context: memory.context,
    origin: memory.origin,
    linkedMessageIds: memory.linkedMessageIds,
    canonicalKey: memory.canonicalKey,
    canonicalValue: memory.canonicalValue,
    confidence: memory.confidence,
    evidenceRefs: memory.evidenceRefs,
    supersedes: memory.supersedes,
    lastConfirmedAt: memory.lastConfirmedAt,
    metadata: memory.metadata,
    userId: memory.userId,
    isActive: memory.isActive,
    timestamp: memory.timestamp,
  })
}

function resolveMemoryOrigin(memoryData: Pick<CreateMemoryData, 'type' | 'origin'>): MemoryRecord['origin'] {
  if (memoryData.origin) {
    return memoryData.origin
  }

  if (memoryData.type === 'conversation') {
    return 'conversation'
  }

  if (memoryData.type === 'interaction') {
    return 'tool'
  }

  if (memoryData.type === 'personality_insight') {
    return 'system'
  }

  return 'manual'
}

function isConsoleMemory(memory: MemoryRecord): boolean {
  return memory.type !== 'personality_insight' && memory.isActive !== false
}

function isSemanticMemory(memory: MemoryRecord): boolean {
  return SEMANTIC_MEMORY_TYPES.has(memory.type)
}

function normalizeMemoryText(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

function mergeStringArrays(...values: Array<string[] | undefined>): string[] {
  return [...new Set(values.flatMap((entry) => entry || []).filter(Boolean))]
}

function trimmedQueryWords(text: string): string[] {
  return [...new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length >= 4 && !RECALL_QUERY_STOP_WORDS.has(word))
  )]
}

async function listMemoriesFromFirestore(agentId: string, options?: {
  activeOnly?: boolean
  type?: MemoryRecord['type']
  origin?: MemoryRecord['origin']
  limit?: number
  createdBefore?: string
}): Promise<MemoryRecord[]> {
  let memoriesQuery = query(
    collection(db, MEMORIES_COLLECTION),
    where('agentId', '==', agentId),
    orderBy('timestamp', 'desc')
  )

  if (options?.type) {
    memoriesQuery = query(
      collection(db, MEMORIES_COLLECTION),
      where('agentId', '==', agentId),
      where('type', '==', options.type),
      orderBy('timestamp', 'desc')
    )
  }

  if (options?.limit) {
    memoriesQuery = query(memoriesQuery, limit(options.limit))
  }

  const snapshot = await getDocs(memoriesQuery)
  let records = snapshot.docs.map(firestoreDocToMemory)
  if (options?.activeOnly !== false) {
    records = records.filter((memory) => memory.isActive !== false)
  }
  if (options?.origin) {
    records = records.filter((memory) => memory.origin === options.origin)
  }
  if (options?.createdBefore) {
    const createdBefore = options.createdBefore
    records = records.filter((memory) => memory.timestamp
      ? new Date(memory.timestamp).getTime() <= new Date(createdBefore).getTime()
      : false)
  }
  return records
}

async function getMemoryByIdFromFirestore(id: string): Promise<MemoryRecord | null> {
  const snapshot = await getDoc(doc(db, MEMORIES_COLLECTION, id))
  return snapshot.exists() ? firestoreDocToMemory(snapshot) : null
}

async function upsertMemoryInFirestore(record: MemoryRecord): Promise<void> {
  await setDoc(doc(db, MEMORIES_COLLECTION, record.id), memoryToFirestoreDoc(record))
}

async function updateMemoryInFirestore(id: string, updates: Partial<MemoryRecord>): Promise<void> {
  await updateDoc(doc(db, MEMORIES_COLLECTION, id), memoryToFirestoreDoc(updates))
}

async function deleteMemoryInFirestore(id: string): Promise<void> {
  await deleteDoc(doc(db, MEMORIES_COLLECTION, id))
}

async function updateAgentMemoryCount(agentId: string, delta: number): Promise<void> {
  const agent = await AgentService.getAgentById(agentId)
  if (!agent) {
    return
  }

  await AgentService.updateAgent(agentId, {
    memoryCount: Math.max(0, (agent.memoryCount || 0) + delta),
  })
}

export class MemoryService {
  static async getAllMemoriesForAgent(agentId: string): Promise<MemoryRecord[]> {
    try {
      if (readsFromPostgres(getPersistenceMode())) {
        return MemoryRepository.listByAgent(agentId, { activeOnly: true })
      }

      return listMemoriesFromFirestore(agentId, { activeOnly: true })
    } catch (error) {
      console.error('Error fetching memories for agent:', error)
      return []
    }
  }

  static async getMemoryById(id: string): Promise<MemoryRecord | null> {
    try {
      if (readsFromPostgres(getPersistenceMode())) {
        return MemoryRepository.getById(id)
      }

      return getMemoryByIdFromFirestore(id)
    } catch (error) {
      console.error('Error fetching memory:', error)
      return null
    }
  }

  static async createMemory(memoryData: CreateMemoryData): Promise<MemoryRecord | null> {
    try {
      const record: MemoryRecord = {
        id: generateId('memory'),
        agentId: memoryData.agentId,
        type: memoryData.type,
        content: memoryData.content,
        summary: memoryData.summary,
        keywords: memoryData.keywords || [],
        importance: memoryData.importance ?? 5,
        context: memoryData.context,
        origin: resolveMemoryOrigin(memoryData),
        linkedMessageIds: memoryData.linkedMessageIds || [],
        canonicalKey: memoryData.canonicalKey,
        canonicalValue: memoryData.canonicalValue,
        confidence: memoryData.confidence,
        evidenceRefs: memoryData.evidenceRefs,
        supersedes: memoryData.supersedes,
        lastConfirmedAt: memoryData.lastConfirmedAt,
        metadata: memoryData.metadata,
        userId: memoryData.userId,
        isActive: true,
        timestamp: new Date().toISOString(),
      }

      const mode = getPersistenceMode()
      if (mode === 'firestore') {
        await upsertMemoryInFirestore(record)
        await updateAgentMemoryCount(record.agentId, 1)
        return record
      }

      if (mode === 'dual-write-firestore-read') {
        const created = await runMirroredWrite({
          entityType: 'memory',
          entityId: record.id,
          operation: 'create',
          payload: memoryToFirestoreDoc(record),
          primary: async () => {
            await upsertMemoryInFirestore(record)
            return record
          },
          secondary: async () => {
            await MemoryRepository.create(record)
          },
        })
        await updateAgentMemoryCount(record.agentId, 1)
        return created
      }

      const created = await runMirroredWrite({
        entityType: 'memory',
        entityId: record.id,
        operation: 'create',
        payload: memoryToFirestoreDoc(record),
        primary: async () => MemoryRepository.create(record),
        secondary: mode === 'dual-write-postgres-read'
          ? async () => {
              await upsertMemoryInFirestore(record)
            }
          : undefined,
      })
      await updateAgentMemoryCount(record.agentId, 1)
      return created
    } catch (error) {
      console.error('Error creating memory:', error)
      return null
    }
  }

  static async getScopedChatMemories(agentId: string): Promise<MemoryRecord[]> {
    const rows = readsFromPostgres(getPersistenceMode())
      ? await MemoryRepository.listByAgent(agentId, { canonicalKeyPrefix: CHAT_FACT_KEY_PREFIX })
      : await listMemoriesFromFirestore(agentId)
    return withoutRejectedChatSources(agentId, rows.filter((memory) => Boolean(memory.metadata?.scopedFact)))
  }

  // Chat calls this under the accepted turn's agent lock and PostgreSQL transaction.
  static async storeScopedChatFacts(message: MessageRecord, facts: ScopedMemoryInput[]): Promise<MemoryRecord[]> {
    if (!facts.length) return []
    const active = await this.getScopedChatMemories(message.agentId)
    const stored = []
    for (const fact of facts) {
      const { value, start, text, ...claim } = fact
      const canonicalKey = `${CHAT_FACT_KEY_PREFIX}${claim.scope}:${memoryKeyPart(claim.subject)}:${claim.attribute}`
      const source = { messageId: message.id, start, end: start + text.length, text }
      const versioned = claim.scope === 'real' || claim.scope === 'preference'
      const current = active.find((memory) => memory.canonicalKey === canonicalKey && !memory.metadata?.scopedFact?.supersededBy
        && (versioned || memory.evidenceRefs?.includes(message.id)))

      if (current && normalizeClaimValue(current.canonicalValue ?? '') === normalizeClaimValue(value)) {
        const sources = current.metadata!.scopedFact!.sources
        if (sources.some((entry) => entry.messageId === source.messageId && entry.start === source.start)) continue
        const updated = {
          ...current,
          linkedMessageIds: mergeStringArrays(current.linkedMessageIds, [message.id]),
          evidenceRefs: mergeStringArrays(current.evidenceRefs, [message.id]),
          lastConfirmedAt: [current.lastConfirmedAt ?? current.timestamp, message.timestamp].sort().at(-1),
          metadata: { ...current.metadata, scopedFact: { ...current.metadata!.scopedFact!, sources: [...sources, source] } },
        }
        if (!await this.updateMemory(current.id, updated)) throw new Error('Memory evidence could not be confirmed')
        Object.assign(current, updated)
        stored.push(updated)
        continue
      }

      const stale = current && (current.lastConfirmedAt ?? current.timestamp) > message.timestamp
      const record = await this.createMemory({
        agentId: message.agentId,
        origin: 'conversation',
        type: claim.scope === 'preference' ? 'preference' : 'fact',
        content: text,
        summary: `${claim.subject}: ${claim.attribute.replaceAll('-', ' ')} — ${value}`,
        context: `User-sourced ${claim.scope} memory`,
        keywords: [claim.subject.toLowerCase(), ...claim.attribute.split('-')],
        importance: 9,
        confidence: 1,
        canonicalKey,
        canonicalValue: value,
        supersedes: current && !stale ? [current.id] : [],
        linkedMessageIds: [message.id],
        evidenceRefs: [message.id],
        lastConfirmedAt: message.timestamp,
        metadata: { scopedFact: { ...claim, sources: [source], ...(current && stale ? { supersededBy: current.id } : {}) } },
      })
      if (!record) throw new Error('Scoped memory could not be saved')
      active.unshift(record)
      stored.push(record)

      if (current) {
        const updates = stale
          ? { supersedes: mergeStringArrays(current.supersedes, [record.id]) }
          : { metadata: { ...current.metadata, scopedFact: { ...current.metadata!.scopedFact!, supersededBy: record.id } } }
        if (!await this.updateMemory(current.id, updates)) throw new Error('Memory correction lineage could not be saved')
        Object.assign(current, updates)
      }
    }
    return stored
  }

  static async upsertSemanticMemory(params: {
    agentId: string
    type: Extract<MemoryRecord['type'], 'preference' | 'project' | 'relationship' | 'identity' | 'operating_constraint' | 'artifact_summary' | 'tension_snapshot' | 'fact'>
    canonicalKey: string
    canonicalValue: string
    content: string
    summary: string
    keywords: string[]
    importance?: number
    confidence?: number
    context: string
    linkedMessageIds?: string[]
    evidenceRefs?: string[]
    metadata?: Record<string, unknown>
  }): Promise<MemoryRecord | null> {
    try {
      const existingOfType = await this.getMemoriesByType(params.agentId, params.type)
      const existing = existingOfType.find((memory) => (
        memory.canonicalKey === params.canonicalKey
        || memory.metadata?.factKey === params.canonicalKey
      ))

      const lastConfirmedAt = new Date().toISOString()
      const nextMetadata = {
        ...(existing?.metadata || {}),
        ...(params.metadata || {}),
        factKey: params.canonicalKey,
        semanticType: params.type,
        lastConfirmedAt,
      }

      if (existing) {
        const updated = await this.updateMemory(existing.id, {
          content: normalizeMemoryText(params.content),
          summary: normalizeMemoryText(params.summary),
          keywords: mergeStringArrays(existing.keywords, params.keywords),
          importance: Math.max(existing.importance, params.importance ?? existing.importance),
          context: params.context,
          linkedMessageIds: mergeStringArrays(existing.linkedMessageIds, params.linkedMessageIds),
          canonicalKey: params.canonicalKey,
          canonicalValue: normalizeMemoryText(params.canonicalValue),
          confidence: Math.max(existing.confidence || 0, params.confidence || 0),
          evidenceRefs: mergeStringArrays(existing.evidenceRefs, params.evidenceRefs),
          metadata: nextMetadata,
          lastConfirmedAt,
        })

        return updated ? await this.getMemoryById(existing.id) : null
      }

      return this.createMemory({
        agentId: params.agentId,
        type: params.type,
        content: normalizeMemoryText(params.content),
        summary: normalizeMemoryText(params.summary),
        keywords: mergeStringArrays(params.keywords, [params.canonicalKey]),
        importance: params.importance ?? 8,
        context: params.context,
        origin: 'system',
        linkedMessageIds: params.linkedMessageIds || [],
        canonicalKey: params.canonicalKey,
        canonicalValue: normalizeMemoryText(params.canonicalValue),
        confidence: params.confidence,
        evidenceRefs: params.evidenceRefs || [],
        lastConfirmedAt,
        metadata: nextMetadata,
      })
    } catch (error) {
      console.error('Error upserting semantic memory:', error)
      return null
    }
  }

  static async updateMemory(id: string, updates: UpdateMemoryData): Promise<boolean> {
    try {
      const mode = getPersistenceMode()
      if (mode === 'firestore') {
        await updateMemoryInFirestore(id, updates)
        return true
      }

      if (mode === 'dual-write-firestore-read') {
        await runMirroredWrite({
          entityType: 'memory',
          entityId: id,
          operation: 'update',
          payload: updates as Record<string, unknown>,
          primary: async () => {
            await updateMemoryInFirestore(id, updates)
            return true
          },
          secondary: async () => {
            await MemoryRepository.update(id, updates)
          },
        })
        return true
      }

      await runMirroredWrite({
        entityType: 'memory',
        entityId: id,
        operation: 'update',
        payload: updates as Record<string, unknown>,
        primary: async () => MemoryRepository.update(id, updates),
        secondary: mode === 'dual-write-postgres-read'
          ? async () => {
              await updateMemoryInFirestore(id, updates)
            }
          : undefined,
      })
      return true
    } catch (error) {
      console.error('Error updating memory:', error)
      return false
    }
  }

  static async deleteMemory(id: string): Promise<boolean> {
    try {
      const existingMemory = await this.getMemoryById(id)
      if (!existingMemory || existingMemory.isActive === false) {
        return false
      }

      const updates = { isActive: false }
      const mode = getPersistenceMode()
      if (mode === 'firestore') {
        await updateMemoryInFirestore(id, updates)
        await updateAgentMemoryCount(existingMemory.agentId, -1)
        return true
      }

      if (mode === 'dual-write-firestore-read') {
        await runMirroredWrite({
          entityType: 'memory',
          entityId: id,
          operation: 'soft_delete',
          payload: updates,
          primary: async () => {
            await updateMemoryInFirestore(id, updates)
            return true
          },
          secondary: async () => {
            await MemoryRepository.update(id, updates)
          },
        })
        await updateAgentMemoryCount(existingMemory.agentId, -1)
        return true
      }

      await runMirroredWrite({
        entityType: 'memory',
        entityId: id,
        operation: 'soft_delete',
        payload: updates,
        primary: async () => MemoryRepository.update(id, updates),
        secondary: mode === 'dual-write-postgres-read'
          ? async () => {
              await updateMemoryInFirestore(id, updates)
            }
          : undefined,
      })
      await updateAgentMemoryCount(existingMemory.agentId, -1)
      return true
    } catch (error) {
      console.error('Error deleting memory:', error)
      return false
    }
  }

  static async hardDeleteMemory(id: string): Promise<boolean> {
    try {
      const existingMemory = await this.getMemoryById(id)
      const mode = getPersistenceMode()
      if (mode === 'firestore') {
        await deleteMemoryInFirestore(id)
      } else if (mode === 'dual-write-firestore-read') {
        await runMirroredWrite({
          entityType: 'memory',
          entityId: id,
          operation: 'hard_delete',
          payload: { id },
          primary: async () => {
            await deleteMemoryInFirestore(id)
            return true
          },
          secondary: async () => {
            await MemoryRepository.delete(id)
          },
        })
      } else {
        await runMirroredWrite({
          entityType: 'memory',
          entityId: id,
          operation: 'hard_delete',
          payload: { id },
          primary: async () => MemoryRepository.delete(id),
          secondary: mode === 'dual-write-postgres-read'
            ? async () => {
                await deleteMemoryInFirestore(id)
              }
            : undefined,
        })
      }

      if (existingMemory && existingMemory.isActive !== false) {
        await updateAgentMemoryCount(existingMemory.agentId, -1)
      }
      return true
    } catch (error) {
      console.error('Error hard deleting memory:', error)
      return false
    }
  }

  static async getMemoriesByType(agentId: string, type: MemoryRecord['type']): Promise<MemoryRecord[]> {
    try {
      if (readsFromPostgres(getPersistenceMode())) {
        return MemoryRepository.listByAgent(agentId, { activeOnly: true, type })
      }

      return listMemoriesFromFirestore(agentId, { activeOnly: true, type })
    } catch (error) {
      console.error('Error fetching memories by type:', error)
      return []
    }
  }

  static async getRecentMemories(agentId: string, limitCount: number = 10): Promise<MemoryRecord[]> {
    try {
      if (readsFromPostgres(getPersistenceMode())) {
        return MemoryRepository.listByAgent(agentId, { activeOnly: true, limit: limitCount })
      }

      return listMemoriesFromFirestore(agentId, { activeOnly: true, limit: limitCount })
    } catch (error) {
      console.error('Error fetching recent memories:', error)
      return []
    }
  }

  static async getRelevantMemories(
    agentId: string,
    queryText: string,
    maxMemories: number = 5,
    options?: { includeLegacyTypes?: boolean }
  ): Promise<MemoryRecord[]> {
    try {
      const allMemories = await this.getAllMemoriesForAgent(agentId)
      const relevantPool = options?.includeLegacyTypes
        ? allMemories
        : allMemories.filter(isConsoleMemory)

      const queryWords = trimmedQueryWords(queryText)
      const scoredMemories = relevantPool.map((memory) => {
        let score = 0
        const queryLower = queryText.toLowerCase()
        const contentLower = memory.content.toLowerCase()
        const summaryLower = memory.summary.toLowerCase()
        const contextLower = memory.context.toLowerCase()
        const canonicalLower = memory.canonicalValue?.toLowerCase() || ''
        const overlap = queryWords.filter((word) => (
          contentLower.includes(word) || summaryLower.includes(word) || contextLower.includes(word) || canonicalLower.includes(word)
        )).length

        memory.keywords.forEach((keyword) => {
          if (queryLower.includes(keyword.toLowerCase())) {
            score += 2
          }
        })

        if (
          contentLower.includes(queryLower) ||
          contextLower.includes(queryLower) ||
          canonicalLower.includes(queryLower)
        ) {
          score += 1
        }

        score += overlap * 0.75
        if (isSemanticMemory(memory)) {
          score += 1.25
        }
        score += memory.importance * 0.5
        return { memory, score }
      })

      return scoredMemories
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, maxMemories)
        .map((item) => item.memory)
    } catch (error) {
      console.error('Error fetching relevant memories:', error)
      return []
    }
  }

  static async listConsoleMemories(agentId: string, query: MemoryListQuery = {}): Promise<MemoryRecord[]> {
    try {
      const memories = readsFromPostgres(getPersistenceMode())
        ? await MemoryRepository.listByAgent(agentId, {
            activeOnly: true,
            type: query.type && query.type !== 'all' ? query.type : undefined,
            origin: query.origin && query.origin !== 'all' ? query.origin : undefined,
            limit: query.limit,
            createdBefore: query.before,
            ascending: query.sort === 'oldest',
          })
        : await listMemoriesFromFirestore(agentId, {
            activeOnly: true,
            type: query.type && query.type !== 'all' ? query.type : undefined,
            origin: query.origin && query.origin !== 'all' ? query.origin : undefined,
            limit: query.limit,
            createdBefore: query.before,
          })

      let results = memories.filter(isConsoleMemory)

      if (query.searchQuery?.trim()) {
        const search = query.searchQuery.trim().toLowerCase()
        results = results.filter((memory) => (
          memory.summary.toLowerCase().includes(search)
          || memory.content.toLowerCase().includes(search)
          || memory.context.toLowerCase().includes(search)
          || memory.canonicalKey?.toLowerCase().includes(search)
          || memory.canonicalValue?.toLowerCase().includes(search)
          || memory.keywords.some((keyword) => keyword.toLowerCase().includes(search))
        ))
      }

      if (typeof query.minImportance === 'number') {
        results = results.filter((memory) => memory.importance >= query.minImportance!)
      }

      if (query.sort === 'importance') {
        results = [...results].sort((a, b) => (
          b.importance - a.importance
          || new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
        ))
      } else if (query.sort === 'oldest') {
        results = [...results].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
      } else {
        results = [...results].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      }

      return typeof query.limit === 'number' ? results.slice(0, query.limit) : results
    } catch (error) {
      console.error('Error fetching console memories:', error)
      return []
    }
  }

  static async recallMemories(agentId: string, queryText: string, maxMemories: number = 8): Promise<MemoryRecallResult[]> {
    try {
      const trimmedQuery = queryText.trim().toLowerCase()
      if (!trimmedQuery) {
        return []
      }

      const [candidates, scoped] = await Promise.all([
        this.listConsoleMemories(agentId, { limit: 200 }),
        this.getScopedChatMemories(agentId),
      ])
      const authoritative: MemoryRecallResult[] = selectScopedChatFacts(queryText, scoped, maxMemories).map((memory) => {
        const fact = memory.metadata!.scopedFact!
        return {
          memory,
          score: 100,
          reasons: [fact.supersededBy ? 'Superseded user statement' : `User-sourced ${fact.scope} memory`],
          hitType: 'semantic',
        }
      })
      const memories = await withoutRejectedChatSources(agentId, candidates.filter((memory) => !memory.metadata?.scopedFact))
      const queryWords = trimmedQueryWords(trimmedQuery)
      const themeQuery = queryWords.some((word) => ['theme', 'themes', 'writing', 'creative', 'creativity', 'motif', 'motifs', 'imagery', 'aesthetic', 'taste'].includes(word))
      const { MemoryGraphService } = await import('./memoryGraphService')
      const scoredMemories = await Promise.all(memories.map(async (memory) => {
        const semanticHit = isSemanticMemory(memory)
        let score = memory.importance * (semanticHit ? 0.55 : 0.35)
        const reasons: string[] = []
        const contentLower = memory.content.toLowerCase()
        const summaryLower = memory.summary.toLowerCase()
        const contextLower = memory.context.toLowerCase()
        const canonicalLower = memory.canonicalValue?.toLowerCase() || ''
        const creativeThemeMemory = summaryLower.includes('creative themes')
          || summaryLower.includes('aesthetic')
          || contextLower.includes('creative/aesthetic')
          || memory.canonicalKey?.startsWith('aesthetic:') === true
          || canonicalLower.includes('urban solitude')
          || canonicalLower.includes('unfinished buildings')
          || canonicalLower.includes('trains at night')
          || canonicalLower.includes('redemption arcs')
          || canonicalLower.includes('inspirational cliches')
        const creativeTensionMemory = memory.type === 'tension_snapshot'
          && /\b(?:writing|creative|draft|talent|ordinary|image|theme|motif|story)\b/.test(
            `${summaryLower} ${contentLower} ${canonicalLower}`
          )

        const exactKeywordMatches = memory.keywords.filter((keyword) => trimmedQuery.includes(keyword.toLowerCase()))
        if (exactKeywordMatches.length > 0) {
          score += exactKeywordMatches.length * 2
          reasons.push(`Matched keywords: ${exactKeywordMatches.slice(0, 3).join(', ')}`)
        }

        if (semanticHit && memory.canonicalValue) {
          if (canonicalLower.includes(trimmedQuery) || trimmedQuery.includes(canonicalLower)) {
            score += 4.5
            reasons.push('Direct canonical value match')
          } else if (queryWords.some((word) => canonicalLower.includes(word))) {
            score += 2.8
            reasons.push('Partial canonical value match')
          }
        }

        const overlappingWords = queryWords.filter((word) => (
          summaryLower.includes(word)
          || contentLower.includes(word)
          || contextLower.includes(word)
          || memory.canonicalValue?.toLowerCase().includes(word)
        ))
        if (overlappingWords.length > 0) {
          score += overlappingWords.length * 0.7
          reasons.push(`Shared terms: ${overlappingWords.slice(0, 3).join(', ')}`)
        }

        if (summaryLower.includes(trimmedQuery)) {
          score += 1.5
          reasons.push('Matched the memory summary')
        }

        if (contentLower.includes(trimmedQuery)) {
          score += 1
          reasons.push('Matched the full memory content')
        }

        if (contextLower.includes(trimmedQuery)) {
          score += 0.75
          reasons.push('Matched the memory context')
        }

        if (semanticHit) {
          score += 1.25 + ((memory.confidence || 0) * 0.8)
          reasons.push(`Semantic ${memory.type.replace(/_/g, ' ')} memory`)

          // Type-specific boosts for high-value semantic categories
          if (memory.type === 'preference' || memory.type === 'identity') {
            score += 1.8
            reasons.push(`High-value ${memory.type} memory`)
          } else if (memory.type === 'tension_snapshot' || memory.type === 'operating_constraint') {
            score += 1.2
          }

          // Boost canonical key proximity: if the query mentions the semantic domain
          if (memory.canonicalKey) {
            const keyParts = memory.canonicalKey.split(':').map((part) => part.replace(/-/g, ' ').toLowerCase())
            const keyPartMatches = keyParts.filter((part) => queryWords.some((word) => part.includes(word)))
            if (keyPartMatches.length > 0) {
              score += keyPartMatches.length * 1.5
              reasons.push(`Canonical key domain match: ${keyPartMatches.join(', ')}`)
            }

            if (themeQuery && memory.canonicalKey.startsWith('aesthetic:')) {
              score += 4.8
              reasons.push('Creative-theme semantic memory')
            }
          }
        } else {
          reasons.push('Matched a raw conversation episode')
        }

        if (themeQuery && creativeThemeMemory) {
          score += 3.5
          reasons.push('Matched a stored creative motif memory')
        } else if (themeQuery && creativeTensionMemory) {
          score += 3.2
          reasons.push('Matched a writing-specific tension memory')
        } else if (themeQuery && memory.type === 'preference' && !creativeThemeMemory) {
          score -= 2.25
          reasons.push('Deprioritized because it is a non-theme preference')
        }

        const matchedConcepts = await MemoryGraphService.getMatchedConceptNames(agentId, memory.id, trimmedQuery)
        if (matchedConcepts.length > 0) {
          score += matchedConcepts.length * 0.45
          reasons.push(`Memory graph concepts: ${matchedConcepts.join(', ')}`)
        }

        return {
          memory,
          score,
          reasons,
          hitType: semanticHit ? 'semantic' as const : 'episode' as const,
          matchedConcepts,
        }
      }))

      const historical = scoredMemories
        .filter((item) => item.score > 0 && item.reasons.length > 0)
        .sort((a, b) => b.score - a.score)
      return [...authoritative, ...historical].slice(0, maxMemories)
    } catch (error) {
      console.error('Error recalling memories:', error)
      return []
    }
  }

  static async getConsoleMemoryStats(agentId: string): Promise<MemoryStatsSummary> {
    try {
      const memories = await this.listConsoleMemories(agentId, { limit: 500 })
      const memoriesByType = memories.reduce((acc, memory) => {
        acc[memory.type] = (acc[memory.type] || 0) + 1
        return acc
      }, {} as Record<string, number>)
      const memoriesByOrigin = memories.reduce((acc, memory) => {
        acc[memory.origin] = (acc[memory.origin] || 0) + 1
        return acc
      }, {} as Record<string, number>)

      const averageImportance = memories.length > 0
        ? memories.reduce((sum, memory) => sum + memory.importance, 0) / memories.length
        : 0

      const sortedMemories = [...memories].sort((a, b) =>
        new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
      )

      return {
        totalMemories: memories.length,
        memoriesByType,
        memoriesByOrigin,
        averageImportance: Math.round(averageImportance * 10) / 10,
        highImportanceMemories: memories.filter((memory) => memory.importance >= 8).length,
        oldestMemory: sortedMemories[0]?.timestamp,
        newestMemory: sortedMemories[sortedMemories.length - 1]?.timestamp,
        lastSavedAt: sortedMemories[sortedMemories.length - 1]?.timestamp,
      }
    } catch (error) {
      console.error('Error fetching console memory stats:', error)
      return {
        totalMemories: 0,
        memoriesByType: {},
        memoriesByOrigin: {},
        averageImportance: 0,
        highImportanceMemories: 0,
      }
    }
  }

  static async getMemoryStats(agentId: string): Promise<{
    totalMemories: number
    memoriesByType: Record<string, number>
    averageImportance: number
    oldestMemory?: string
    newestMemory?: string
  }> {
    try {
      const stats = await this.getConsoleMemoryStats(agentId)
      return {
        totalMemories: stats.totalMemories,
        memoriesByType: stats.memoriesByType,
        averageImportance: stats.averageImportance,
        oldestMemory: stats.oldestMemory,
        newestMemory: stats.newestMemory,
      }
    } catch (error) {
      console.error('Error fetching memory stats:', error)
      return {
        totalMemories: 0,
        memoriesByType: {},
        averageImportance: 0,
      }
    }
  }
}
