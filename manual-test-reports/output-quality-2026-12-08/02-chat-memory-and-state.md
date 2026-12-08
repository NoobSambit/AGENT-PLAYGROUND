# Chat, memory and agent state

Run on the existing app at port 3000 after the Ollama reinstall. Ollama 0.40.21 loaded the same Qwen 3.5 tag at digest prefix `221ab421da3f6ab7`. A direct short request with `think: false` returned the exact word `COPPER`. The application's normal generation path omitted that flag. Direct API follow-ups deliberately omitted client-supplied conversation history to test durable server recall.

## P0 · Chat exposes draft reasoning as the final reply

Mara's first three real turns each saved a reply beginning with “Thinking Process.” The first took 145 seconds and stopped mid-line at 917 characters. The second took 52 seconds and stored 4,059 characters of analysis and draft text. The third took 48 seconds and stopped at 4,096 characters mid-thought. All three returned HTTP 200. The second and third passed validation. The first still persisted the selected reply after two repair attempts and explicit blocker reasons, including `ignored_direct_feedback_request`.

- The visible assistant reply, chat history, memory episode and downstream state all receive the selected text. A user's direct style preference does not protect subsequent turns from drafts or truncation.
- The runtime adapter reads generic message content without enforcing final-answer format or completion metadata. The validation path can choose the best failed candidate, and the turn service persists its text regardless of the returned blocker list.
- Implementation target. Establish an Ollama-specific final-answer boundary. Detect leaks and incomplete output before assistant-message and derived writes. Preserve safe diagnostics separately and surface a retryable outcome after one bounded repair. Regression fixture should assert final replies, timeline and memory stay free of scaffolding, including when the second provider attempt is malformed.

See [BaseChain](../../src/lib/langchain/baseChain.ts#L111), [chat validation and repair](../../src/lib/services/outputQuality/chatTurnQuality.ts#L438) and [turn persistence](../../src/lib/services/chatTurnService.ts#L157).

## P1 · The correction survives in the transcript without a current-fact record

Mara's first turn created five records. Four expressed the style instruction, including both a fact and preference with the same canonical key and a separate constraint labeled “generic encouragement.” The next two turns each added only a conversation episode. The 18-to-12 correction and the separate 40-tablet hypothetical therefore entered the same episode type without structured current, superseded or hypothetical labels. The third reply itself referred to the earlier 18-tablet state. Its prompt explicitly said the hypothetical did not change the real pilot.

- Server recall was active. Reported memory counts rose from zero to five and then six on turns 1–3. Retrieval quantity does not identify whether the current fact beat a conflicting episode.
- Episode summaries read like fragments (“Correction Copper Finch: inventory before repair. exactly working”). A reader must open the long raw episode to recover the actual values. Assistant draft text is part of that same evidence record.
- Implementation target. Preserve raw conversation in the episode. Add a typed, user-backed value for project facts with correction lineage, scope and a hypothetical marker. Rank the explicit current fact ahead of contradictory episodes and show the source message for each recovered value.

See [conversation memory and fact writes](../../src/lib/services/chatTurnService.ts#L246) and [semantic extraction](../../src/lib/services/chatTurnService.ts#L599).

## P1 · State changes overstate the quality of the interaction

Mara's first three turns reported chat, emotion, stats, learning, memory and profile-trait changes. Live state went from dormant to lightly trusting and then lightly fearful. The first turn logged two emotion events while still dormant, and the second logged three with a validation pass on the draft text. The first cohort's outage replies also wrote records and reported changes. Chat can update persistent emotion and learning during a bad or absent assistant contribution. The user's own signals remain meaningful, and their treatment should be distinguishable from effects credited to the assistant's output.

Implementation target. Attribute inference to a speaker, source span and valid processing stage. Let prompt-derived appraisal persist when appropriate. Withhold response-derived state updates for provider failure or failed final-answer validation, and show what is provisional.

See [emotion and message write](../../src/lib/services/chatTurnService.ts#L179), [learning and domain reporting](../../src/lib/services/chatTurnService.ts#L336), and [reply assessment](../../src/lib/services/emotionalService.ts#L903).

## Evidence handles

| Turn | HTTP | Message ID | Recall references counted | Validation |
| --- | --- | --- | --- | --- |
| Mara 1 | 200 | `message_fa96421b995348cfbd0ec302d5f97067` | 0 | Failed after two repairs |
| Mara 2 | 200 | `message_e096822cce05492dbd10c547bef8742f` | 5 | Passed |
| Mara 3 | 200 | `message_7067818b4a444a429802bb90fe3a0e43` | 6 | Passed |

Local captures are in `tmp/output-audit-2026-12-08/raw/03-mara-chat-*.json` and `03-mara-memory-after-*.json`. The raw output includes generated scratch text and stays local.

## Fourth-turn follow-up and derived quality

The direct recall endpoint ranked the inventory correction first among nine results. It also returned the hypothetical and duplicated preference records. In stock chat, Mara's exact three-bullet request received a 4,522-character draft about the agent's persona, clipped before a final answer. The reply passed validation, reported seven memory references, and generated an `artifact_summary` memory beginning with “Thinking Process.” The graph returned five potential contradictions, two of which compared records with the identical “Preference: blunt feedback without generic encouragement” summary. The learning snapshot reported a positive “Structured responses work well for general chat requests” pattern and zero blocked output-quality observations. These are concrete examples of a correct retrieval hit coexisting with a failed final answer and misleading derived signals.

## Cohort totals

All eight stock turns across Mara, Ilya and Noor began with the draft heading. Seven passed response validation and the failed turn was also persisted. The median API request took 60.6 seconds, ranging from 43.4 to 145.0 seconds on this workstation. Some drafts contained correct values, including Ilya's five tablets and 20:15 closing time and Noor's two of 16 observation. None fulfilled the final-answer contract cleanly. The other agents' unique scenario names were absent from each stock reply. Their post-chat reads showed two interactions and two memories each, and the three agents had no social relationship records before the Arena run.
