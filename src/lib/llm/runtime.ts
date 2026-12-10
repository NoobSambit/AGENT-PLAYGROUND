import {
  getConfiguredLLMProviderForPreference,
  getLLMProviderOptions,
  type LLMProviderInfo,
  type LLMProviderPreference,
} from '@/lib/llmConfig'
import { getOllamaInventory, type OllamaInventory } from '@/lib/llm/ollama'

type RequestedIdentity = Required<LLMProviderPreference>

export interface LLMCallReceipt {
  requested: RequestedIdentity
  resolved: LLMProviderInfo
  attempted: LLMProviderInfo
  executed: LLMProviderInfo | null
}

export interface LLMExecutionReceipt {
  requested: RequestedIdentity
  resolved: LLMProviderInfo | null
  executed: LLMProviderInfo | null
  calls: LLMCallReceipt[]
}

export interface LLMRequestRuntime extends LLMProviderInfo {
  requested: RequestedIdentity
  calls: LLMCallReceipt[]
}

export class LLMRuntimeError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
    public readonly execution: LLMExecutionReceipt,
  ) {
    super(message)
    this.name = 'LLMRuntimeError'
  }
}

function selectionIssue(inventory: OllamaInventory, model?: string | null) {
  if (inventory.status === 'unreachable') {
    return { code: 'OLLAMA_UNREACHABLE', status: 503, message: 'Ollama is unreachable. Start Ollama and retry.' }
  }
  if (inventory.status === 'empty') {
    return { code: 'OLLAMA_NO_MODELS', status: 503, message: 'Ollama has no installed models. Install a model and refresh the selector.' }
  }
  if (model && !inventory.models.includes(model)) {
    return { code: 'OLLAMA_MODEL_UNAVAILABLE', status: 409, message: 'The selected Ollama model is not installed. Select an installed model or reinstall the selected tag, then retry.' }
  }
  return null
}

function installedDefault(configuredModel: string, inventory: OllamaInventory): string | null {
  return inventory.models.includes(configuredModel) ? configuredModel : inventory.models[0] ?? null
}

export async function resolveLLMRuntime(
  preference?: LLMProviderPreference,
  inventory?: OllamaInventory,
): Promise<LLMRequestRuntime> {
  const requested: RequestedIdentity = {
    provider: preference?.provider?.trim() || null,
    model: preference?.model?.trim() || null,
  }

  const reject = (code: string, status: number, message: string): never => {
    throw new LLMRuntimeError(code, status, message, { requested, resolved: null, executed: null, calls: [] })
  }

  if (requested.provider && !['gemini', 'groq', 'ollama'].includes(requested.provider)) {
    return reject('LLM_PROVIDER_INVALID', 400, 'Choose a supported provider and retry.')
  }
  if (requested.model && !/^[a-zA-Z0-9][a-zA-Z0-9_.:/@-]{0,255}$/.test(requested.model)) {
    return reject('LLM_MODEL_INVALID', 400, 'Choose a valid model and retry.')
  }

  const configured = getConfiguredLLMProviderForPreference(requested)
  if (!configured) {
    return reject('LLM_PROVIDER_UNAVAILABLE', 503, 'The provider is not configured. Select an available provider and retry.')
  }

  if (configured.provider !== 'ollama') {
    return { ...configured, requested, calls: [] }
  }

  const available = inventory ?? await getOllamaInventory()
  const issue = selectionIssue(available, requested.model)
  if (issue) return reject(issue.code, issue.status, issue.message)

  return {
    provider: configured.provider,
    model: requested.model ?? installedDefault(configured.model, available)!,
    requested,
    calls: [],
  }
}

export async function resolveProviderInfoModel(providerInfo: LLMProviderInfo): Promise<LLMRequestRuntime> {
  if ('requested' in providerInfo && 'calls' in providerInfo) {
    return providerInfo as LLMRequestRuntime
  }
  return resolveLLMRuntime(providerInfo)
}

export async function getLLMInventory(preference: LLMProviderPreference) {
  const inventory = await getOllamaInventory()
  const providers = getLLMProviderOptions().map((option) => (
    option.provider === 'ollama'
      ? { ...option, available: inventory.status === 'ready', model: installedDefault(option.model, inventory), models: inventory.models, error: selectionIssue(inventory) }
      : { ...option, models: option.available ? [option.model] : [], error: null }
  ))

  try {
    const active = await resolveLLMRuntime(preference, inventory)
    return { activeProvider: active.provider, activeModel: active.model, providers, error: null }
  } catch (error) {
    if (!(error instanceof LLMRuntimeError)) throw error
    return {
      activeProvider: preference.provider ?? null,
      activeModel: preference.model ?? null,
      providers,
      error: { code: error.code, message: error.message },
    }
  }
}

export function recordLLMCall(
  runtime: LLMRequestRuntime,
  attempted: LLMProviderInfo,
  executed: LLMProviderInfo | null,
): LLMCallReceipt {
  const call: LLMCallReceipt = {
    requested: runtime.requested,
    resolved: { provider: runtime.provider, model: runtime.model },
    attempted: { provider: attempted.provider, model: attempted.model },
    executed,
  }
  runtime.calls.push(call)
  return call
}

export function getLLMExecution(
  runtime: LLMRequestRuntime,
  executed = runtime.calls.at(-1)?.executed ?? null,
): LLMExecutionReceipt {
  return {
    requested: runtime.requested,
    resolved: { provider: runtime.provider, model: runtime.model },
    executed,
    calls: [...runtime.calls],
  }
}

export function executionFailure(runtime: LLMRequestRuntime, code: string, message: string): LLMRuntimeError {
  return new LLMRuntimeError(code, 502, message, getLLMExecution(runtime, null))
}
