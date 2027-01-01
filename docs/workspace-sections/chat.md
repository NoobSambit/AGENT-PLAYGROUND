# Chat

## 1. Purpose and user intent

The Chat tab is the main interaction loop for an agent. A user sends a prompt, gets a model response, and implicitly updates message history, emotional state, memory, learning observations, and sometimes personality drift.

Factual recall uses agent-scoped user statements from Memory. Chat supplies the same records as the recall endpoint, including the current value, source excerpt, and correction reference. An explicit correction in the latest user prompt takes precedence. Hypotheticals and sample observations keep their original scope. Chat says a requested value is unknown when the available sources omit it. An explicit save request is acknowledged in the reply after the accepted turn writes to Memory.

## 2. UI entry points and key controls

- Entry point: `chat` tab in `src/app/agents/[id]/page.tsx`.
- Input controls: `newMessage` input, send button, Enter-to-send flow, and `LLMProviderToggle`.
- Output controls: chat transcript rendering through `ChatMessageContent`, provider/model metadata display, and `VoiceConsole` for voice interaction UI.
- The page keeps local `messages` state through `useMessageStore` and scrolls to the newest turn with `messagesEndRef`.

## 3. End-to-end user workflow

1. Open the Chat tab and select a provider and model. The selection is shared with Arena and persists across reloads.
2. Send a prompt. The browser sends its turn key with the selected model. The server supplies context from eligible saved conversation history.
3. A completed answer appears with its confirmed execution receipt. A failed prompt stays in the transcript with a Retry action. Retry uses the original key and text with the currently selected model.
4. After reload, the transcript restores pending or failed prompts and accepted responses. Legacy assistant output with known final-answer failures appears as a safe placeholder.

## 4. Backend workflow/pipeline

1. Reserve a user message with a stable agent-scoped turn key. A repeated request for a completed turn replays the stored messages. A concurrent attempt on an active lease returns 409.
2. Resolve the model and compute a provisional appraisal from the user's prompt. Model selection and generation failures leave the prompt retryable.
3. Chat requests final content from the provider. Local Ollama uses `think: false`. The gate checks terminal completion and response quality, with one bounded repair using the same context.
4. From the accepted answer, compute response emotion, personality updates, and learning. The persisted prompt appraisal references the user message. The response appraisal references the accepted assistant message.
5. In PostgreSQL, commit the assistant message, emotion and traits, counters, episodes, summaries, graph, eligible Library usage, and learning effects together. A failed commit rolls back the contribution and leaves the original prompt for retry.
6. Chat and Creative select prompt context from eligible messages and memories. The raw database records remain available for historical audit.

## 5. API contract details

- `POST /api/agents/[id]/chat` takes a nonempty `prompt` of up to 4,000 characters and an optional `turnId` or `Idempotency-Key` header.
- A successful `200` returns `success: true`, the `turnId`, user and assistant messages, changed and stale domains, and the execution receipt.
- A failed turn returns `success: false`, its `turnId`, failure stage, machine-readable code, safe error text, retryability, and the saved user message when available.
- `409` identifies an absent tag, in-progress turn, or conflicting reuse of a turn key. `502` identifies an invocation or a final-answer failure. `503` identifies unavailable model inventory or a retryable commit failure.
- `GET /api/messages?agentId=<id>` returns the stored turn state in `metadata.chatTurn`. An accepted assistant message also has `metadata.execution` and `metadata.responseQuality`.
- For Library verification requests, the context inspector links a supported answer to the exact source. It shows stages that received each retrieved item and reports when the answer could not be verified. A retired item can still open from a historical answer.

## 6. Data model mapping

- Tables written:
  - `messages`
  - `memories`
  - `memory_graphs`
  - `learning_patterns`, `learning_events`, `learning_observations`, `learning_adaptations`, `skill_progressions` when learning side effects fire
  - `agent_personality_events` when personality drift is emitted in PostgreSQL mode
  - `agents`
- Important fields written on `messages`:
  - `agentId`, `content`, `type`, `timestamp`, `metadata`
- Important fields written on `memories`:
  - `type`, `summary`, `content`, `keywords`, `importance`, `origin`, `linkedMessageIds`, `canonicalKey`, `canonicalValue`, `evidenceRefs`, `metadata`
- Important fields updated on `agents`:
  - `totalInteractions`, `memoryCount`, `emotionalState`, `emotionalHistory`, `stats`, `dynamicTraits`, possibly `activeDreamImpression`
- Read paths:
  - messages from `MessageRepository` or Firestore `messages`
  - memories from `MemoryRepository` or Firestore `memories`
  - graph from `MemoryGraphRepository` or Firestore `memory_graphs`

## 7. State transitions/lifecycle

```mermaid
stateDiagram-v2
  [*] --> PromptSaved
  PromptSaved --> Generating: Resolve model
  PromptSaved --> Failed: Selection failure
  Generating --> Validating: Final candidate
  Generating --> Failed: Provider failure
  Validating --> Repairing: One repair
  Validating --> Accepted: Complete and valid
  Repairing --> Accepted: Complete and valid
  Repairing --> Failed: Final candidate rejected
  Accepted --> Completed: Commit response and effects
  Accepted --> Failed: Roll back transaction
  Failed --> Generating: Retry saved prompt
  Completed --> Completed: Replay stored result
```

## 8. Quality gates/validation rules

- A candidate needs a completed provider finish, usable final text, and passing response validation.
- When repair is needed, the agent receives the original prompt and eligible context. The attempted draft stays outside the repair prompt and saved records.
- The compatibility SSE response releases text after it passes the final-answer gate.

## 9. Failure modes and how they surface in UI/API

- An invalid prompt or key returns `400`.
- A failed model or quality attempt shows a safe reason beside the saved prompt. The user can retry from that row after reload.
- An in-progress prompt has a Check or retry control. A concurrent request can return the pending status, and a completed request returns the same accepted message IDs.
- An interrupted attempt can renew its claim after the five-minute lease. The attempt ID prevents a previous worker from committing after a replacement claim.

## 10. Debugging runbook

1. Reproduce with a minimal prompt and inspect the `POST /api/agents/[id]/chat` response.
2. Confirm a successful turn has a user and assistant message. A failed turn keeps its user message and retry state.
3. Inspect `agentMessage.metadata.responseQuality` for repair details.
4. Check `agents.emotionalState` and `agents.emotionalHistory` for the expected emotional update.
5. Verify at least one `conversation_episode` row exists in `memories`.
6. If semantic recall is wrong, inspect linked fact and semantic memory rows and then inspect `memory_graphs.payload`.
7. If the turn should have moved profile or learning state, trace `LearningService` and `PersonalityEventService` side effects rather than the route.

## 11. Operational checklist

- Verify message order is preserved by timestamp.
- Verify provider/model metadata is attached to the assistant message.
- Verify emotional summary reflects the latest turn.
- Verify at least one memory row is created per successful turn.
- Verify `agents.totalInteractions` increments.

## 12. How to extend safely

- Keep the route thin; add new side effects in `chatTurnService`, not in the route handler.
- If you add metadata to assistant messages, update both `MessageRecord` typing and any UI that renders those fields.
- If you add a new domain side effect, append it to `changedDomains` and update the consuming tab refresh logic.
- Do not let the client write counters or emotional state directly.

## 13. Code references

- `src/app/agents/[id]/page.tsx`
- `src/app/api/agents/[id]/chat/route.ts`
- `src/app/api/messages/route.ts`
- `src/lib/services/chatTurnService.ts`
- `src/lib/services/messageService.ts`
- `src/lib/services/memoryService.ts`
- `src/lib/services/memoryGraphService.ts`
- `src/lib/services/learningService.ts`
- `src/lib/services/personalityEventService.ts`
- `src/lib/db/schema.ts`

In the selected turn's Context packet, expand **Inspect supplied guidance**. Open the saved Dream or Profile run inline and compare the supplied excerpt with the reply. Profiles without a recorded run show an unknown source.
