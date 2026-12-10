'use client'

import { useId } from 'react'
import type { LLMProvider } from '@/lib/llmConfig'
import { LLM_PROVIDER_LABELS } from '@/lib/llm/clientPreference'
import { useLLMPreferenceStore } from '@/stores/llmPreferenceStore'
import { cn } from '@/lib/utils'

const providerOptions: LLMProvider[] = ['gemini', 'groq', 'ollama']

interface LLMProviderToggleProps {
  compact?: boolean
  className?: string
}

export function LLMProviderToggle({ compact = false, className }: LLMProviderToggleProps) {
  const modelId = useId()
  const provider = useLLMPreferenceStore((state) => state.provider)
  const model = useLLMPreferenceStore((state) => state.model)
  const providers = useLLMPreferenceStore((state) => state.providers)
  const loading = useLLMPreferenceStore((state) => state.inventoryLoading)
  const inventoryError = useLLMPreferenceStore((state) => state.inventoryError)
  const selectionError = useLLMPreferenceStore((state) => state.selectionError)
  const setSelection = useLLMPreferenceStore((state) => state.setSelection)
  const loadInventory = useLLMPreferenceStore((state) => state.loadInventory)
  const currentStatus = providers.find((status) => status.provider === provider)
  const models = currentStatus?.models ?? []
  const modelMissing = model !== null && !models.includes(model)
  const error = inventoryError || selectionError?.message || currentStatus?.error?.message ||
    (currentStatus && !currentStatus.available ? 'This provider is unavailable. Check its configuration or choose another provider.' : null) ||
    (modelMissing && currentStatus?.available ? 'The selected model is unavailable. Choose another model or refresh the list.' : null)

  return (
    <div className={cn('space-y-2', className)}>
      {!compact && (
        <div>
          <div className="text-xs font-semibold uppercase tracking-[0.18em] text-primary/80">Model selection</div>
        </div>
      )}

      <div role="group" aria-label="Model provider" className={cn('flex flex-wrap gap-2', compact && 'gap-1.5')}>
        {providerOptions.map((option) => {
          const optionStatus = providers.find((status) => status.provider === option)
          const isActive = provider === option

          return (
            <button
              key={option}
              type="button"
              aria-pressed={isActive}
              disabled={!optionStatus}
              onClick={() => {
                if (optionStatus && !isActive) {
                  setSelection(option, optionStatus.available ? optionStatus.model : null)
                }
              }}
              className={cn(
                'inline-flex items-center justify-center gap-2 rounded-sm border transition-all font-bold',
                compact ? 'flex-1 h-9 text-[11px] px-2' : 'h-10 px-4 text-[12px]',
                isActive
                  ? (compact ? 'border-pastel-purple/40 bg-pastel-purple/10 text-foreground' : 'border-primary bg-primary/10 text-primary')
                  : 'border-border/30 bg-muted/5 text-muted-foreground hover:text-foreground',
                !optionStatus && 'cursor-not-allowed opacity-50'
              )}
            >
              <span>{LLM_PROVIDER_LABELS[option]}</span>
              {option === 'ollama' ? <span className="text-[9px] uppercase tracking-[0.2em] opacity-80">local</span> : null}
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={modelId} className="text-[11px] font-semibold text-muted-foreground">Model</label>
        <select
          id={modelId}
          value={model ?? ''}
          disabled={!provider || models.length === 0}
          onChange={(event) => {
            if (provider && event.target.value) setSelection(provider, event.target.value)
          }}
          className="min-w-0 max-w-full flex-1 rounded-sm border border-border bg-popover px-2 py-1.5 text-xs text-popover-foreground"
        >
          {!model && <option value="" disabled>{loading ? 'Checking models…' : 'No model selected'}</option>}
          {modelMissing && <option value={model}>{model}</option>}
          {models.map((option) => <option value={option} key={option}>{option}</option>)}
        </select>
        <button
          type="button"
          onClick={() => void loadInventory()}
          disabled={loading}
          className="rounded-sm px-1 py-1 text-[11px] font-semibold text-muted-foreground underline hover:text-foreground disabled:opacity-60"
        >
          {loading ? 'Checking models…' : 'Refresh models'}
        </button>
      </div>
      {error && <p role="status" className="break-words text-xs text-pastel-red">{error}</p>}
    </div>
  )
}
