import type { BriefGrounding } from '@/types/database'

export function BriefEvidenceTrace({ grounding }: { grounding?: BriefGrounding }) {
  if (!grounding) return null
  return (
    <section className="space-y-2 text-xs leading-relaxed [overflow-wrap:anywhere]" aria-label="Brief evidence">
      {grounding.issues.map(issue => <p key={issue} className="text-pastel-red">{issue}</p>)}
      <details>
        <summary className="cursor-pointer">Current sources ({grounding.evidence.facts.length} user facts)</summary>
        {grounding.evidence.facts.map(fact => (
          <p key={fact.memoryId} className="mt-2">{fact.subject} · {fact.value}<br />User message <code>{fact.messageId}</code></p>
        ))}
        {grounding.evidence.marker && <p>Library marker · {grounding.evidence.marker.itemId}</p>}
      </details>
    </section>
  )
}
