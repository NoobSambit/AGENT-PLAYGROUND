import { getOllamaBaseUrl } from '@/lib/llmConfig'

export interface OllamaInventory {
  status: 'ready' | 'empty' | 'unreachable'
  models: string[]
}

export async function getOllamaInventory(): Promise<OllamaInventory> {
  try {
    const response = await fetch(`${getOllamaBaseUrl()}/api/tags`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2500),
    })

    if (!response.ok) return { status: 'unreachable', models: [] }

    const data = await response.json() as { models?: Array<{ name?: string; model?: string }> }
    if (!Array.isArray(data.models)) return { status: 'unreachable', models: [] }

    const models = [...new Set(data.models
      .map((entry) => entry?.name || entry?.model)
      .filter((model): model is string => typeof model === 'string' && Boolean(model.trim()))
      .map((model) => model.trim()))]

    return { status: models.length ? 'ready' : 'empty', models }
  } catch {
    return { status: 'unreachable', models: [] }
  }
}
