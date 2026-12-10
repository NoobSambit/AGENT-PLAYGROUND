'use client'

import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { LLMProvider } from '@/lib/llmConfig'
import {
  buildLLMPreferenceHeaders,
  LLM_PROVIDER_STORAGE_KEY,
  normalizeLLMProvider,
  readLLMPreferenceCookie,
  writeLLMPreferenceCookie,
} from '@/lib/llm/clientPreference'

interface SelectionError {
  code: string
  message: string
}

interface ProviderStatus {
  provider: LLMProvider
  model: string | null
  available: boolean
  models: string[]
  error?: SelectionError | null
}

interface InventoryResponse {
  activeProvider: LLMProvider | null
  activeModel: string | null
  error?: SelectionError | null
  providers: ProviderStatus[]
}

interface LLMPreferenceState {
  provider: LLMProvider | null
  model: string | null
  providers: ProviderStatus[]
  inventoryLoading: boolean
  inventoryError: string | null
  selectionError: SelectionError | null
  setSelection: (provider: LLMProvider, model: string | null) => void
  loadInventory: () => Promise<void>
}

export const useLLMPreferenceStore = create<LLMPreferenceState>()(
  persist(
    (set, get) => ({
      provider: null,
      model: null,
      providers: [],
      inventoryLoading: false,
      inventoryError: null,
      selectionError: null,
      setSelection: (provider, model) => {
        writeLLMPreferenceCookie(provider, model)
        set({ provider, model, selectionError: null })
      },
      loadInventory: async () => {
        if (get().inventoryLoading) return

        const { provider, model } = get()
        set({ inventoryLoading: true, inventoryError: null })
        try {
          const response = await fetch('/api/llm', {
            cache: 'no-store',
            headers: buildLLMPreferenceHeaders(provider, model),
          })
          if (!response.ok) {
            throw new Error('Failed to load model inventory')
          }

          const data: InventoryResponse = await response.json()
          if (!Array.isArray(data.providers)) {
            throw new Error('Invalid model inventory')
          }

          const current = get()
          const selectionUnchanged = current.provider === provider && current.model === model
          if (selectionUnchanged && !model && !data.error && data.activeProvider && data.activeModel &&
              (!provider || provider === data.activeProvider)) {
            current.setSelection(data.activeProvider, data.activeModel)
          }
          set({
            providers: data.providers,
            ...(selectionUnchanged ? { selectionError: data.error ?? null } : {}),
          })
        } catch {
          set({ inventoryError: 'Model availability could not be checked. Retry to refresh the model list.' })
        } finally {
          set({ inventoryLoading: false })
        }
      },
    }),
    {
      name: LLM_PROVIDER_STORAGE_KEY,
      storage: createJSONStorage(() => window.localStorage),
      partialize: ({ provider, model }) => ({ provider, model }),
      merge: (savedState, state) => {
        const saved = savedState as Partial<Pick<LLMPreferenceState, 'provider' | 'model'>> | undefined
        const cookie = readLLMPreferenceCookie()
        const provider = normalizeLLMProvider(saved?.provider) ?? cookie.provider
        const savedModel = typeof saved?.model === 'string' && saved.provider === provider ? saved.model : null
        const model = savedModel ?? (cookie.provider === provider ? cookie.model : null)
        return { ...state, provider, model }
      },
      onRehydrateStorage: () => (state) => {
        if (state?.provider) {
          writeLLMPreferenceCookie(state.provider, state.model)
        }
      },
    }
  )
)
