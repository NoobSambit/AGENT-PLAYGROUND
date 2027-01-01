import type { DreamImpression, PromptGuidance, PsychologicalProfile } from '@/types/database'

export function profileGuidance(profile: PsychologicalProfile, excerpt: string): PromptGuidance {
  const runId = profile.sourceRunId || profile.runId
  const identity = runId ? `Profile run ${runId}` : 'Profile source unknown (legacy_unvalidated)'
  return {
    kind: 'profile', runId, profileId: profile.id,
    text: `[${identity}, profile ${profile.id || 'unknown'}] ${excerpt}`,
  }
}

export function dreamGuidance(impression: DreamImpression, excerpt: string): PromptGuidance {
  const { sourceDreamId, behaviorTilt, expiresAt } = impression
  return {
    kind: 'impression', sourceDreamId, behaviorTilt, expiresAt,
    text: `[Saved Dream ${sourceDreamId}] ${excerpt}`,
  }
}
