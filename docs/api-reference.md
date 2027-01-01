# API Reference

## Agent And Core State

- `GET /api/agents`
- `POST /api/agents`
- `GET /api/agents/[id]`
- `PATCH /api/agents/[id]`
- `POST /api/agents/[id]/chat`
- `GET /api/messages`
- `POST /api/messages`
- `GET /api/agents/[id]/memories`
- `GET /api/agents/[id]/memories/stats`
- `POST /api/agents/[id]/memories/recall`
- `DELETE /api/agents/[id]/memories/[memoryId]`
- `GET /api/memory`
- `POST /api/memory`
- `GET /api/agents/[id]/memory-graph`

## Model selection and execution

- `GET /api/llm` returns the active provider and model, provider availability, and model lists. The Ollama list comes from its current installed tags.
- Send `x-llm-provider` and `x-llm-model` together to override the saved browser selection. A provider-only preference resolves to the configured model, or the first installed Ollama tag when the configured default is absent.
- Generation responses include `execution` with the requested and resolved identities, the confirmed execution identity when available, and the individual provider attempts. Chat also stores it in the assistant message metadata. Structured workspaces attach call receipts to their model-backed pipeline events.
- An unavailable explicit tag returns `409 OLLAMA_MODEL_UNAVAILABLE`. An empty inventory returns `503 OLLAMA_NO_MODELS` and an unreachable Ollama returns `503 OLLAMA_UNREACHABLE`. Chat preserves the prompt for retry and runs these checks before any assistant contributions. Structured generation runs the checks before starting its pipeline.
- The compatibility `POST /api/llm` includes the receipt in the JSON response or terminal SSE event. A failed invocation has a null executed identity.

## Agent Feature Routes

- `GET|POST /api/agents/[id]/creative`
- `GET /api/agents/[id]/creative/sessions/[sessionId]`
- `POST /api/agents/[id]/creative/sessions/[sessionId]/generate`
- `POST /api/agents/[id]/creative/sessions/[sessionId]/publish`
- `GET|POST /api/agents/[id]/dream`
- `GET /api/agents/[id]/dream/sessions/[sessionId]`
- `POST /api/agents/[id]/dream/sessions/[sessionId]/generate`
- `POST /api/agents/[id]/dream/sessions/[sessionId]/save`
- `GET|POST /api/agents/[id]/journal`
- `GET /api/agents/[id]/journal/sessions/[sessionId]`
- `POST /api/agents/[id]/journal/sessions/[sessionId]/generate`
- `POST /api/agents/[id]/journal/sessions/[sessionId]/save`
- `GET|POST /api/agents/[id]/learning`
- `GET /api/agents/[id]/timeline`
- `GET|POST /api/agents/[id]/profile`
- `GET /api/agents/[id]/profile/evolution`
- `POST /api/agents/[id]/profile/runs`
- `GET /api/agents/[id]/profile/runs/[runId]`
- `POST /api/agents/[id]/profile/runs/[runId]/execute`

## Social And Network Routes

- `GET|POST /api/relationships`
- `GET|POST /api/conflicts`
- `GET|POST /api/collective-intelligence`
- `GET|POST /api/knowledge` remains legacy shared-knowledge compatibility.
- `GET /api/agents/[id]/library`
- `POST /api/agents/[id]/library/context`
- `POST /api/agents/[id]/library/usage`
- `POST /api/agents/[id]/library/items`
- `GET /api/agents/[id]/library/items/[itemId]`
- `POST /api/agents/[id]/library/items/[itemId]/actions`
- `GET|POST /api/mentorship`

## Challenge Lab

- `GET /api/agents/[id]/challenges`
- `POST /api/agents/[id]/challenges/runs`
- `GET /api/agents/[id]/challenges/runs/[runId]`
- `POST /api/agents/[id]/challenges/runs/[runId]/execute`
- `POST /api/agents/[id]/challenges/runs/[runId]/cancel`
- `GET|POST /api/challenges` is legacy-only and returns `410`.

## Arena

- `GET /api/arena/runs`
- `POST /api/arena/runs`
- `GET /api/arena/runs/[runId]`
- `PUT /api/arena/runs/[runId]`
- `POST /api/arena/runs/[runId]/execute`
- `POST /api/arena/runs/[runId]/cancel`

Legacy simulation compatibility routes still exist:

- `GET /api/simulations`
- `POST /api/multiagent`

## Scenarios

- `GET /api/scenarios?agentId=...`
- `POST /api/scenarios`
- `GET /api/scenarios/[id]`

## Contract Notes

- API shapes remain stable across persistence modes.
- Dual-write behavior is hidden behind services and route helpers.
- Counters and derived stats are updated server-side; clients should not compute them optimistically as source of truth.
- Output-quality rollout is additive: when a row predates the new contract, detail routes should return `qualityStatus: legacy_unvalidated` and artifact-like rows should expose `normalizationStatus: legacy_unvalidated` until they are regenerated or backfilled.
- `POST /api/agents/[id]/chat` now returns `changedDomains` and `staleDomains` so tabs can refresh selectively.
- `POST /api/agents/[id]/chat` accepts `prompt` and an optional stable `turnId` or `Idempotency-Key` header. Reuse the key with the same prompt on retry. A completed key returns its original message IDs and execution receipt. An active attempt returns `409 CHAT_TURN_IN_PROGRESS`.
- Chat requires a completed final answer that passes validation, with up to one repair. A rejected turn returns `success: false`, `turnId`, `stage`, `code`, `retryable`, and the saved user message when available. The user message's `metadata.chatTurn` carries the status across reloads.
- `GET /api/agents/[id]/memories` now returns both `memories` and an optional `graph` summary so the UI can inspect top concepts, link counts, and concept clusters.
- `GET /api/agents/[id]/memories` can return semantic memory types such as `preference`, `project`, `relationship`, `identity`, `operating_constraint`, `artifact_summary`, and `tension_snapshot` in addition to raw conversation episodes and facts.
- `POST /api/agents/[id]/memories/recall` returns `results` with semantic and historical episode matches, plus `facts` with the user-sourced records that Chat selects for the same query. The optional limit defaults to eight and accepts integers from 1 to 50. Chat stores the supplied record IDs in `agentMessage.metadata.memoryFactIds`.
- `POST /api/agents/[id]/chat` now also drives learning side effects: observation capture, follow-up resolution, pattern confirmation, and adaptation refresh.
- For source-bound Library requests, Chat returns the exact eligible claim or an explicit abstention. Message metadata preserves retrieved IDs in `libraryContextItemIds`, per-request item and source IDs in `libraryPromptSources`, and answer support in `libraryAnswerStatus` and `libraryCitations`.
- `GET /api/agents/[id]/learning` returns learning state built from patterns, goals, adaptations, skills, and recent observations.
- `POST /api/agents/[id]/learning` remains available for explicit feature actions such as manual conversation analysis, goal generation, skill updates, and manual adaptation creation.
- `GET /api/agents/[id]/timeline` returns the Agent Chronicle workspace: normalized timeline events, summary metrics, narrative threads, day clusters, source coverage, `generatedAt`, and optional cursor pagination. It accepts `limit`, `cursor`, `from`, `to`, `types`, `minImportance`, `quality`, and `q`.
- `GET /api/agents/[id]/creative` now returns Creative Studio bootstrap state: allowed controls, defaults, candidate context signals, recent sessions, and published library items.
- Creative and Journal generation snapshot `session.contextPacket.evidence`. For factual briefs, `evaluation.grounding` carries the same evidence and the issues for that version. A favorable score can coexist with `pass: false` and `poor_context_grounding`. Blocked Publish and Save return 409. Older sessions may omit the snapshot.
- `POST /api/agents/[id]/creative` now creates a normalized creative session draft. `normalizedBrief.tone` is the effective choice. An explicit unsupported string adds `unsupportedTone` (up to 80 characters) and uses the emotion-based default.
- `POST /api/agents/[id]/creative/sessions/[sessionId]/generate` runs the two-pass draft -> evaluate -> repair workflow and returns the full session detail.
- `POST /api/agents/[id]/creative/sessions/[sessionId]/publish` publishes the final artifact and increments agent creative counters at publish time only. When preconditions fail it returns `409` with `error`, `code`, `qualityStatus`, `hardFailureFlags`, `softWarnings`, and `publishBlockers`.
- `GET /api/agents/[id]/creative/sessions/[sessionId]` returns one session with artifacts and pipeline trace events. Session and artifact payloads now carry additive `qualityStatus`, `normalizationStatus`, `repairCount`, `promptVersion`, `validation`, `evaluation`, `rawModelOutput`, and lineage refs when available.
- `GET /api/agents/[id]/dream` now returns Dream Workspace bootstrap state: available dream types, suggested type, minimal compose defaults, active dream impression, recent sessions, recent saved dreams, and archive metrics.
- `POST /api/agents/[id]/dream` now creates a Dream V2 draft session instead of generating and saving immediately.
- `POST /api/agents/[id]/dream/sessions/[sessionId]/generate` runs the prepare-context -> conditioning -> draft -> extraction -> evaluation -> optional repair -> impression-preview workflow and persists real stage events.
- `POST /api/agents/[id]/dream/sessions/[sessionId]/save` only succeeds for passing ready sessions and is the only dream write that increments counters, updates live emotion, activates the dream impression, and makes the artifact visible downstream. Blocked saves return `409` with machine-readable save blockers.
- `GET /api/agents/[id]/dream/sessions/[sessionId]` returns one dream session with artifact versions and pipeline trace events, including additive quality metadata and draft/repair/final lineage.
- `GET /api/agents/[id]/journal` now returns Journal Workspace bootstrap state: allowed types, suggested type, minimal compose defaults, recent sessions, recent saved entries, metrics, and archive filters.
- `POST /api/agents/[id]/journal` now creates a draft journal session with explicit compose intent instead of generating and saving immediately.
- `POST /api/agents/[id]/journal/sessions/[sessionId]/generate` runs the prepare-context -> voice-conditioning -> normalize -> validate -> evaluate -> optional repair -> final-gate workflow and persists pipeline events for real loading UI.
- `POST /api/agents/[id]/journal/sessions/[sessionId]/save` only succeeds for passing ready sessions with a validated normalized final entry; blocked saves now return `409` with a machine-readable `saveBlockers` payload.
- `GET /api/agents/[id]/journal/sessions/[sessionId]` returns one journal session with entry versions, live pipeline events, and additive quality metadata needed to render draft vs repaired vs saved vs legacy/unvalidated state.
- `GET /api/agents/[id]/profile` now returns Profile workspace bootstrap state: latest psychological profile, freshness, recent analysis runs, communication fingerprint telemetry, and page readiness metrics.
- `POST /api/agents/[id]/profile` remains a compatibility endpoint and now delegates to the run-based analysis orchestration before returning the refreshed bootstrap.
- `POST /api/agents/[id]/profile/runs` creates a draft profile analysis run.
- `POST /api/agents/[id]/profile/runs/[runId]/execute` runs the evidence -> interview -> synthesis -> validation -> evaluation -> bounded repair -> final-gate workflow using the current provider/model request headers.
- `GET /api/agents/[id]/profile/runs/[runId]` returns one stored profile analysis run with transcript turns, compatibility aliases (`prompt` and `response`), pipeline trace events, additive quality metadata, and evidence coverage summary.
- Profile runs now keep `question` and `answer` as the canonical transcript contract, require evidence refs in stage findings plus top-level profile claim groups, and refuse to update `agents.psychologicalProfile` unless the run passes validation and evaluation.
- `POST /api/arena/runs` creates a sandboxed draft arena run with generated seat briefs and no model calls.
- `PUT /api/arena/runs/[runId]` is draft-only and updates the topic, objective, round budget, response budget, reference brief, and user-edited seat fields.
- `POST /api/arena/runs/[runId]/execute` runs the head-led debate using one shared provider/model request preference for the entire run.
- `GET /api/relationships?agentId=...&pairId=...` now returns the Relationships workspace bootstrap: network summary, roster, optional selected pair detail, graph data, and recent revisions.
- `POST /api/relationships` no longer accepts direct metric mutation as the primary contract. Supported actions are:
  - `add_manual_checkpoint`
  - `recompute_pair`
  - `rebuild_from_source`
  - legacy `update` compatibility requests, which are converted into manual evidence before synthesis
- `POST /api/conflicts` action `analyze` remains read-only. Action `resolve` now saves the conflict result, then emits relationship evidence and runs synthesis instead of mutating pair metrics inline.
- `POST /api/agents/[id]/challenges/runs/[runId]/execute` emits Challenge Lab relationship evidence after final report for qualifying pair-capable runs.
- `POST /api/mentorship` action `complete_session` now emits mentorship relationship evidence after the session is persisted.
- `POST /api/arena/runs/[runId]/execute` now also triggers post-run relationship evidence and synthesis for qualifying participant pairs.
- `GET /api/arena/runs/[runId]` returns one arena run plus its append-only event feed for live polling or replay.
- `POST /api/arena/runs/[runId]/cancel` requests cooperative cancellation; the active executor stops at the next safe boundary and persists a cancellation event.
- `GET /api/scenarios` returns branch point options, intervention templates, and recent saved runs for one agent.
- `GET /api/agents/[id]/library` returns the Knowledge Library workspace bootstrap with list summaries, selected detail, stats, filters, and stale state. It accepts `status`, `category`, `sourceType`, `search`, `sort`, `scope`, `limit`, and numeric `cursor`.
- `POST /api/agents/[id]/library/context` returns a bounded `LibraryContextPacket` with item IDs, original source IDs, source-reference row IDs, and excerpts. Defaults are `limit=3`, `maxChars=1200`, `minConfidence=0.55`, and `status=validated`. A scoped query requires meaningful lexical overlap and can return an empty packet with `skippedReason: 'no_matching_context'`. An unscoped packet uses confidence order.
- `POST /api/agents/[id]/library/usage` records Library context usage for accessible validated item IDs. Body fields are `itemIds`, `consumerFeature`, optional `consumerSourceId`, `query`, and either `relevanceScores` or `items: [{ itemId, relevanceScore }]`; the route appends usage events and updates `usageCount`/`lastUsedAt`.
- `POST /api/agents/[id]/library/items` creates a manual Library item. Required fields are `title`, `claim`, `body`, and `category`; optional fields include `status`, `scope`, `visibility`, `tags`, `relatedAgentIds`, and `sourceRef`.
- `GET /api/agents/[id]/library/items/[itemId]` returns the full Library item detail with sources, validations, usage events, related governance links, and duplicate suggestions. `promptEligible`, human acceptance records, and automated `qualityStatus` represent independent state.
- `POST /api/agents/[id]/library/items/[itemId]/actions` supports `accept`, `reject`, `endorse`, `dispute`, `resolve`, `retire`, `merge`, and `supersede`. Rationale is required for `reject`, `dispute`, `resolve`, `retire`, `merge`, and `supersede`; `merge`/`supersede` require `targetItemId`; invalid transitions return `409`.
- `GET /api/collective-intelligence` now includes validated, prompt-eligible network Library items alongside legacy `shared_knowledge` rows. Library-backed entries include `knowledgeSource='library_item'`, `libraryItemId`, lifecycle metadata, and a Library detail link.
- `POST /api/collective-intelligence` action `broadcast` can broadcast a validated network Library item by passing `knowledgeId` and `knowledgeSource='library_item'`. Action `validate` writes Library-backed support/dispute decisions to `library_item_validations`; legacy shared rows still use `/api/knowledge` compatibility mutation.
- `GET /api/agents/[id]/timeline` includes Knowledge Library item, validation, and Library-backed broadcast events in the `knowledge` source family with navigable source and item references. Item and validation events report current human acceptance and prompt eligibility in `detail` alongside automated `qualityStatus`.
- Old `/api/knowledge` is intentionally separate from the new Library workspace. It continues to read and mutate `shared_knowledge` for compatibility callers and is not used by the Library tab.
- `GET /api/scenarios` also returns `analytics` with best interventions, common quality flags, and playbook notes.
- `POST /api/scenarios` requires `agentId`, `branchPointId`, `branchPointKind`, and `intervention`, then returns a saved `scenarioRun`.
- `GET /api/scenarios/[id]` returns one persisted scenario run with branch context, turn diffs, comparison output, and additive `qualityStatus`, `qualityScore`, `promptVersion`, `validation`, and `evaluation` fields when the run was created by the upgraded pipeline.

### Dream and Profile attempts

Generation and execution return the session or run detail, including terminal failures. Check `status`, `qualityStatus`, `latestStage`, `failureReason`, `retryable`, `completedAt` and `attempt`. An overlapping or superseded attempt returns 409 with `attempt_conflict` and the logical ID. Fetch current detail before retrying. See [attempt fields](api/README.md#attempt-fields).

### Supplied guidance

`GET /api/agents/[id]/dream/saved/[dreamId]` returns `{ dream }` for a saved Dream owned by the agent. Drafts, missing IDs and another agent's records return 404. For a Profile source use `GET /api/agents/[id]/profile/runs/[runId]`. [Output snapshots](api/README.md#output-snapshots) retain the historical IDs.
