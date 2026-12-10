# Output quality audit · 8 December 2026

Audited checkout `2f9b506` on `main`, through the local app at `http://localhost:3000` and its PostgreSQL-backed workspaces. The installed Ollama model was `hf.co/unsloth/Qwen3.5-9B-GGUF:IQ4_XS` after the reinstall on Ollama 0.40.21. Generation requests explicitly selected the installed model. A response's model label alone is insufficient evidence of inference.

This audit follows the [April output audit](../../docs/agent-output-quality-audit-2026-04-14.md) and the [July political cohort exercise](../political-agents-2026-07-07/README.md). Those runs used Qwen 2.5, different inputs and earlier application code. Findings can recur across runs, but the results cannot isolate a model-upgrade effect.

## Implementation

Start the coding agent with the [copy-once coordinator prompt](08-coding-agent-prompts.md#start-here). The [fix order and verification record](07-implementation-handoff.md#fix-order-and-verification-record) lists the prerequisites, code paths and acceptance checks for each step.

## Findings at a glance

The installed model generated text directly, and seven of eight stock chats passed the app's validation even though all eight exposed draft reasoning as the reply. A browser using the Ollama selector requested a different, uninstalled model and also marked the fallback response as passing. The user-visible and persistent answer contracts are the first implementation priorities.

The Library demonstrated real reuse with a unique source marker. Several consumers then treated old chat assertions or a retired source as usable knowledge. The browser showed clear visual hierarchy in some dark-mode views, with serious contrast and navigation failures in common mobile and light-theme paths.

| Report | Evidence reviewed |
| --- | --- |
| [Chat, memory and agent state](02-chat-memory-and-state.md) | Eight stock turns, recall, corrections, isolation, emotion, learning and graph records |
| [Library and Collective](03-library-and-collective.md) | Private-item review and retirement, exact-marker reuse, unsupported recovery, broadcast and timeline |
| [Browser readability](04-ui-and-readable-output.md) | 36 Chromium visits, keyboard probes, model selector, contrast and mobile navigation |
| [Simulations and handoff](05-downstream-and-handoff.md) | Arena, Challenge, relationships, Creative, Journal, Dream, Profile, Scenarios and implementation acceptance checks |
| [Connected workflow follow-up](06-connected-workflows-follow-up.md) | Saved Dream influence, Profile activation replay, Creative publication, Journal save and Library candidate promotion |

## What counts as success

- Chat answers the question in the agent's voice, carries the corrected fact forward, distinguishes a hypothetical from the real plan, and avoids borrowing facts from another agent.
- A persisted source can be followed into memory, emotion, learning or Library and then into an output where the source demonstrably changed an answer, decision or artifact. A reference appearing in metadata proves retrieval or inclusion at most.
- Artifacts answer the brief, distinguish evidence and inference, and stay out of saved or published state when the gate blocks them.
- Simulations expose the claims, consequential exchange, verdict and any relationship changes with enough evidence for a reader to check each one.
- The browser exposes the primary output and next action before requiring a reader to interpret scores, internal statuses or trace terminology. Check typical desktop and phone widths.

## Cohort and isolation

| Agent | Role | Chat fixture |
| --- | --- | --- |
| Mara Venn | Accessibility-focused service designer | Copper Finch pilot. Initially 18 tablets, corrected to 12 working tablets. Staffed desk until 19:30. Large-print access concern. Separate hypothetical with 40 tablets and 18:00 closure. |
| Ilya Reed | Night-shift circulation lead | Cedar Kite pilot. Five loaners, desk closes at 20:15, one clerk handles failures. |
| Noor Hale | Evaluation analyst | Lantern Index study. Two of 16 patrons needed help. An observation only. |

All inputs were synthetic. The model-backed cohort uses the prefix `QA-20261208 Qwen`. The original `QA-20261208` and the attempted `QA-20261208 Live` cohorts captured the outage and the pre-reinstall model-load failure. `QA-20261208 Diagnostic` records came from early diagnostics and are excluded from the stock chat results. The three pre-existing `POLTEST-20260707` agents and other existing agents were retained. Global network knowledge can still appear in a fresh agent's workspace, so results distinguish owned items, network items and the fixture's unique phrases.

## Runtime setup and first finding

The Ollama tags endpoint initially listed Qwen 3.5. By the first chat batch the server was unreachable. All eight requests across the outage cohort returned HTTP 200 with `provider: ollama`, the selected Qwen tag, `toolsUsed: ["fallback"]`, and a generic assistant reply. The turns persisted and the server still reported changed domains. Example response text was “I'm having trouble processing your request right now. Could you try asking me again in a different way?”

That behavior is a product finding. A reader or pipeline can treat a retry message as a completed model-backed conversation. The [chain fallback](../../src/lib/langchain/agentChain.ts#L255) converts the provider error to an assistant response. The [turn service](../../src/lib/services/chatTurnService.ts#L142) continues to the normal quality and persistence flow, and the [route](../../src/app/api/agents/%5Bid%5D/chat/route.ts#L37) labels the turn from the requested provider. A later implementation should expose the outcome separately from the requested provider and avoid counting operational failure as a successful assistant contribution. Keep the user prompt recoverable for retry.

After the first restart, Ollama 0.15.6 still listed the tag but direct generation failed to load the model. After the user reinstalled Ollama, version 0.40.21 returned valid text using the same installed model digest. The stock cohort was created after that probe. The app and database were already running. A diagnostic instance later routed model calls through a loopback proxy with thinking disabled. The diagnostic runner was limited to one model call at a time and a 384 MiB host prompt-cache cap during later workflows to reduce workstation memory pressure.

## Verification and handoff

The audit ran the stock agent and browser entry points, the installed-model smoke check, and the downstream diagnostic workflows. It checked saved state through fresh detail and workspace reads after generation, save, publish and relationship updates. Lint completed with the pre-existing unused-parameter warning in AgentChain. The historic replay and artifact validator ran against an adapted fixture, with their coverage gaps documented in the handoff. The browser survey and targeted interactions used the running local app. A production build was outside this report-only change.

The diagnostic app and proxy were stopped after capture. Ollama's loaded weights were released and its service remained available. Local evidence is retained under `tmp/output-audit-2026-12-08/`.
