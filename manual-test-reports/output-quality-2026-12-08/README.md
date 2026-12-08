# Output quality audit · 8 December 2026

Audited checkout `2f9b506` on `main`, through the local app at `http://localhost:3000` and its PostgreSQL-backed workspaces. The installed Ollama model was `hf.co/unsloth/Qwen3.5-9B-GGUF:IQ4_XS` on Ollama 0.15.6. Generation requests explicitly selected the installed model. A response's model label alone is insufficient evidence of inference.

This audit follows the [April output audit](../../docs/agent-output-quality-audit-2026-04-14.md) and the [July political cohort exercise](../political-agents-2026-07-07/README.md). Those runs used Qwen 2.5, different inputs and earlier application code. Findings can recur across runs, but the results cannot isolate a model-upgrade effect.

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

All inputs were synthetic. The fresh model cohort uses the prefix `QA-20261208 Live`. The original `QA-20261208` cohort is retained as an outage control. The three pre-existing `POLTEST-20260707` agents and other existing agents were retained. Global network knowledge can still appear in a fresh agent's workspace, so results distinguish owned items, network items and the fixture's unique phrases.

## Runtime setup and first finding

The Ollama tags endpoint initially listed Qwen 3.5. By the first chat batch the server was unreachable. All eight requests across the outage cohort returned HTTP 200 with `provider: ollama`, the selected Qwen tag, `toolsUsed: ["fallback"]`, and a generic assistant reply. The turns persisted and the server still reported changed domains. Example response text was “I'm having trouble processing your request right now. Could you try asking me again in a different way?”

That behavior is a product finding. A reader or pipeline can treat a retry message as a completed model-backed conversation. The [chain fallback](../../src/lib/langchain/agentChain.ts#L255) converts the provider error to an assistant response. The [turn service](../../src/lib/services/chatTurnService.ts#L142) continues to the normal quality and persistence flow, and the [route](../../src/app/api/agents/%5Bid%5D/chat/route.ts#L37) labels the turn from the requested provider. A later implementation should expose the outcome separately from the requested provider and avoid counting operational failure as a successful assistant contribution. Keep the user prompt recoverable for retry.

The local Ollama server was restarted on the existing port using the installed weights. The clean cohort was created after recovery. The app and database were already running. No resets or application changes were needed.
