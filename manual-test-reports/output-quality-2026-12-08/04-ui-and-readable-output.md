# Browser and output readability audit

Chromium 158, Playwright and axe-core against port 3000. The survey covered 16 surfaces at 1440 and 390 CSS pixels, with four additional tablet checks at 768. It included overview, chat, emotions, memory, timeline, learning, Creative, Dreams, Journal, Profile, Relationships, Scenarios, Challenges, Library, Collective and Arena setup. Targeted keyboard and theme probes used populated chat and timeline records. No page exceptions or failing API responses were recorded during the 36 survey visits. Axe counts are affected elements in a given scan and include repeated shared controls.

## P1 · Light-theme text is effectively invisible in dark workspaces

The Library heading rendered as #1c1c1e on #070d17 with 1.14:1 contrast in the light-theme browser. Axe flagged 49 Library nodes at both desktop and phone widths. Collective flagged 93 desktop and 96 mobile nodes. At 390 pixels, the survey also flagged 43 nodes in Creative, 44 in Dreams, 28 in Journal and 47 in Challenges. The Library heading switched to a readable light foreground when the browser preferred dark mode. The workspace shell fixes a dark background while multiple tabs read the global light-theme foreground and translucent card tokens.

Acceptance check. Apply a coherent palette to each workspace and exercise every tab in both themes, including populated and empty states. The primary output, form labels and status text should pass contrast without relying on an operating-system theme setting. See the [workspace shell](../../src/app/agents/%5Bid%5D/page.tsx#L524) and [Library heading](../../src/components/library/KnowledgeLibraryWorkspace.tsx#L810).

## P1 · Mobile controls and active sections are hard to find

- The global home logo and mobile navigation toggle had no accessible name in all 16 phone-width scans. The chat Send control was also nameless at 390px when its only text was hidden. It was keyboard reachable, so a blind user can land on an unnamed button. The Creative generation form also had three unlabeled inputs in the phone scan. See [global navbar](../../src/components/GlobalNavbar.tsx#L35) and [chat composer](../../src/components/chat/ChatConversationConsole.tsx#L335).
- On the roster, the visible mobile “Open menu” control has no handler. Clicking it produced no navigation region or expanded state. The desktop theme button in that same header also lacks a handler on source inspection. See [roster navigation](../../src/app/agents/page.tsx#L394).
- A phone deep link to Library selected it correctly, but the selected tab's left edge was at x=1,802 with the 390px strip at scroll position zero. The strip showed Overview, Chat and Emotions beside the Core group label. Its scrollbar is hidden. See [tab state and strip](../../src/app/agents/%5Bid%5D/page.tsx#L580).
- Selecting a Timeline event by keyboard updated the selected card, but the viewport stayed at scrollY 2,848 while “Selected event” started another 5,116px below the viewport top. The same selection placed the inspector 208px below the top on desktop. Axe also flagged the pagination list semantics and the visible “Copy ID” text mismatch. See [event selection](../../src/components/timeline/TimelineExplorer.tsx#L360) and [pagination](../../src/components/timeline/TimelineExplorer.tsx#L675).

Acceptance check. Name icon actions, connect the roster navigation, make the current workspace visible at entry, and open the selected event beside its trigger or in a focused detail view on narrow screens. Preserve keyboard focus and provide a clear return path.

## P1 · The default reading order hides what happened to the agent

The first desktop Timeline screenshot showed 69 visible events, only one from Chat and 68 from Knowledge. Network Library history and tags from existing fixtures dominated the new agent's key metrics and “Narrative threads.” After Mara's first four turns, the service counted 72 Knowledge events out of 112 total. The source adapter fetches network items and builds events for them, while the page title frames all results as this agent's timeline. A separate Network filter would make the user's own actions easier to find. See [timeline knowledge adapter](../../src/lib/services/timelineService.ts#L746).

The Chat inspector uses “Turn provenance,” “Context packet,” “Domain updates” and “memory signals” without telling a reader which recalled fact affected the answer. The reusable “Library influence” panel reports retrieval details and scores even when the output contradicts the source or makes an unsupported claim. The Emotions workspace presents gauges, bias and provenance panels ahead of the linked evidence. The agent header also displayed Gemini in a fresh browser while Qwen had produced the audited API replies. That tile follows the browser's selected provider and prior responses, so “Model runtime” can be read as a claim about execution history. See [turn inspector](../../src/components/chat/ChatConversationConsole.tsx#L345), [Library influence](../../src/components/library/LibraryInfluenceTrace.tsx#L28) and [model label selection](../../src/app/agents/%5Bid%5D/page.tsx#L137).

Acceptance check. A reader should be able to identify the latest local change, the reason, and its source without opening a raw trace. Lead with the actual response, decision or outcome and reveal diagnostic scores and IDs on demand. Show selected provider, model used, and fallback status where readers need them.

## P0 · The visible provider selection can send chat to an uninstalled model

After Ollama was reinstalled with only the Qwen 3.5 tag, Chromium selected Ollama through the Arena provider control and returned to an agent's Chat tab. The workspace displayed the Qwen 3.5 tag from that agent's prior activity. The browser had a provider cookie with no model cookie. Clicking Send on a short message returned HTTP 200 for `ollama / llama3.2`, with a persisted fallback reply and passing response validation. The selected provider control writes the provider only. Chat sends no model header and the runtime falls back to its configured model name. The home workspace's historical provider label can make this failure look like a Qwen response.

Acceptance check. Give the user a view of installed, selected and executed model names. Resolve the same selected model for chat and structured generation. A missing model should be exposed before agent state is advanced. See [preference store](../../src/stores/llmPreferenceStore.ts#L19), [chat request](../../src/app/agents/%5Bid%5D/page.tsx#L401) and [server model selection](../../src/lib/llm/requestPreference.ts#L14).

## Checks that worked and limitations

The Library Add Item dialog opened with the keyboard, closed with Escape and returned focus to the trigger in the targeted mobile check. Tab reached the mobile chat submission control. All surveyed views loaded at their tested widths. One initial 390px Arena pass returned a 392px document, while a later stabilized setup measured 390px, so persistent overflow is unconfirmed.

Screen-reader narration, field Core Web Vitals and a production build were outside this browser pass. Local screenshots, element bounds and axe output are under tmp/output-audit-2026-12-08/browser/.
