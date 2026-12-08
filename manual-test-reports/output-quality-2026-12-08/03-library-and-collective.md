# Knowledge Library and Collective Intelligence

The Library lifecycle and Collective calls used the current application contracts. For the two generative marker probes, a loopback diagnostic instance of the same checkout forwarded requests to the installed Qwen 3.5 model with `think: false`. This isolates Library behavior from the stock chat reply defect. It does not establish that standard browser generation already works this way.

## A validated Library item changed one answer

The audit inserted a private review item containing a unique marker, `amber-orchid-47`. The marker was absent from the chat prompt and from the preceding chats. The audit checked the same search as the item moved through review, acceptance and retirement.

| Check | Result |
| --- | --- |
| Before creation and while in review | Marker item absent from the context packet. Other validated items could still load. |
| Post-acceptance for Mara | Marker item ranked first at 0.751. The chat output returned the exact marker and the correct staffed fallback from the item. |
| Same query for Ilya | Mara's private marker item was absent. Network items still loaded. |
| Persisted usage | One `chat` usage linked the Library item to assistant message `message_92b15ae2c03b4b799435c4b0ddfa05db`. |
| Post-retirement | Item absent from the fresh context packet. Usage history preserved. |

The marker item is `library_item_06f749329ef74ef1b3daf97e6d872ef3`. The lifecycle traces prove eligibility and retrieval for the fixture. The exact marker in the answer gives direct evidence of reuse in this one turn.

## P1 · Retirement stops retrieval but the answer still claims an approved source

With the identical prompt after retirement, Qwen answered that the marker was “Copper Finch” and said the handoff documents explicitly defined it. The trace only included the network rollback-threshold item, which contains no marker. Chat returned HTTP 200 and passed validation. The prompt instructed the agent to report when it could not verify the marker. Same-agent conversation data remained available, so this is a realistic lifecycle and grounding failure with prior exposure. The retired marker itself was absent from this response.

Implementation target. For source-bound requests, distinguish a loaded item from a verified answer. Render a link to the supporting claim when one exists. Require abstention when evidence cannot support a named value, and define how previously recalled claims are handled after retirement. A repeat run should compare a previously exposed agent and a fresh agent that never saw the item.

## P1 · Confidence substitutes for relevance in context selection

Before creation, during review and after retirement, the query about Copper Finch large print included the unrelated network item “Constitutional risk evaluation frame” at 0.322. The score combines lexical overlap and confidence, while the inclusion path filters by confidence and eligibility. It does not require meaningful query overlap for a nonempty query. This produces plausible-looking source lists on unrelated tasks and competes for the bounded prompt budget.

Implementation target. Separate relevance from confidence. Allow an empty result for a scoped query and surface why each included item matched the request. Treat “loaded,” “supplied to the model” and “supports this answer” as different claims in UI copy. See [ranking and packet construction](../../src/lib/services/libraryService.ts#L781) and [usage recording](../../src/lib/services/libraryConsumerContext.ts#L156).

## P2 · The same eligible state has inconsistent quality labels

Accepting the manual review item returned `status: validated`, `contextPolicy.allowPromptUse: true` and `qualityStatus: pending`. Direct creation as validated assigns `qualityStatus: passed`. Timeline displayed the “Library item accepted” event with “pending,” so users have to infer which quality dimension applies. The status can represent a distinct lifecycle step. The interface should explain that distinction with explicit labels and make prompt eligibility visible. See [accept transition](../../src/lib/services/libraryService.ts#L907) and [manual creation](../../src/lib/services/libraryService.ts#L687).

## Collective propagation

Mara published the synthetic rollback threshold as validated network knowledge. The broadcast and Ilya's support action both returned 200. The resulting record had two endorsers and confidence 0.90. The query for Copper Finch returned one relevant knowledge item and one consensus entry. Timeline emitted the Library record and broadcast, including the Library ref. These checks establish publication, propagation and retrieval of the record. They do not demonstrate independent corroboration of the proposed threshold, since the support action was supplied by the audit.

Local evidence uses the `05-library-*` and `08-collective-*` captures under `tmp/output-audit-2026-12-08/raw/`.
