'use client'

import { useState } from 'react'
import type { PromptGuidance } from '@/types/database'

function Source({ agentId, block }: { agentId: string; block: PromptGuidance }) {
  const [detail, setDetail] = useState<string>()
  const [loading, setLoading] = useState(false)
  const profile = block.kind === 'profile'
  const id = profile ? block.runId : block.sourceDreamId
  const label = profile ? 'Profile run' : block.kind === 'history' ? 'Historical Dream' : 'Saved Dream'

  async function open() {
    if (!id) return
    setLoading(true)
    try {
      const path = profile ? 'profile/runs' : 'dream/saved'
      const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/${path}/${encodeURIComponent(id)}`)
      if (!response.ok) throw new Error()
      const { run, dream } = await response.json()
      const source = profile ? run : dream
      if (source?.id !== id || source.agentId !== agentId) throw new Error()
      setDetail(profile
        ? [run.id, run.qualityStatus, run.latestProfile.summary, ...run.latestProfile.strengths,
            run.latestProfile.communicationStyle.conflictStyle, Math.round(run.latestProfile.emotionalIntelligence * 100) + '%'].join('\n')
        : [dream.id, dream.title, dream.summary, ...dream.scenes.map((scene: { body: string }) => scene.body),
            dream.impression?.guidance].join('\n'))
    } catch {
      setDetail('Source unavailable. Try opening it again.')
    } finally {
      setLoading(false)
    }
  }

  return <div className="mt-2 space-y-1">
    <p>{block.text}</p>
    {id ? <button type="button" className="min-h-8 text-left underline" disabled={loading} onClick={open}>
      {loading ? 'Loading source...' : `Open ${label} · ${id}`}
    </button> : <p>Unknown source · legacy_unvalidated</p>}
    <p role="status" className="whitespace-pre-wrap">{detail}</p>
  </div>
}

export function PromptGuidanceTrace({ agentId, calls }: {
  agentId: string
  calls?: Array<{ stage: string; blocks: PromptGuidance[] }>
}) {
  if (!calls?.some(call => call.blocks.length)) return null
  return <details className="min-w-0 rounded-md bg-[#172433] p-3 text-xs leading-relaxed text-[#e0ebff] [overflow-wrap:anywhere]">
    <summary className="cursor-pointer font-semibold">Inspect supplied guidance</summary>
    <p>Compare these excerpts with the output to judge whether they shaped it.</p>
    {calls.map(({ stage, blocks }, index) => <section key={index} className="mt-2">
      <strong>{stage}</strong>
      {blocks.map((block, i) => <Source key={i + block.text} agentId={agentId} block={block} />)}
    </section>)}
  </details>
}
