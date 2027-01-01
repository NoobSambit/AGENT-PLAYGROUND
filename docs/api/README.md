# API Reference

This section groups the route surface by product area and explains the behavior patterns that repeat across endpoints.

## Common API Patterns

Most routes follow one of these shapes:

| Pattern | Typical verbs | Example |
| --- | --- | --- |
| Bootstrap | `GET` | `GET /api/agents/[id]/creative` |
| Draft creation | `POST` | `POST /api/agents/[id]/journal` |
| Detail fetch | `GET` | `GET /api/agents/[id]/dream/sessions/[sessionId]` |
| Generate or execute | `POST` | `POST /api/agents/[id]/profile/runs/[runId]/execute` |
| Save or publish | `POST` | `POST /api/agents/[id]/dream/sessions/[sessionId]/save` |
| Update draft state | `PUT` | `PUT /api/arena/runs/[runId]` |
| Delete | `DELETE` | `DELETE /api/agents/[id]/memories/[memoryId]` |

The important contract rule is that routes are thin. They validate input, call a service, and serialize the result. They do not own the business rules.

## Core Agent Routes

### Agents

- `GET /api/agents`
- `POST /api/agents`
- `GET /api/agents/[id]`
- `PATCH /api/agents/[id]`
- `PUT /api/agents`
- `DELETE /api/agents`

These cover roster reads, creation, updates, and deletion. `AgentService` owns the actual record lifecycle.

### Chat And Messages

- `POST /api/agents/[id]/chat`
- `GET /api/messages`
- `POST /api/messages`
- `DELETE /api/messages`

`POST /api/agents/[id]/chat` is the canonical turn endpoint. It returns:

- user and agent messages
- refreshed agent state
- `changedDomains`
- `staleDomains`
- emotion summary
- reasoning metadata
- tools and memory usage

For a source-bound Library turn, `agentMessage.metadata.libraryPromptSources` records the item, source, and source-reference row IDs supplied to each generation, tool, or repair request. `libraryCitations` links the accepted answer to its exact source. An abstention has `libraryAnswerStatus: 'abstained'` and an empty citation list.

### Memory

- `GET /api/agents/[id]/memories`
- `GET /api/agents/[id]/memories/stats`
- `POST /api/agents/[id]/memories/recall`
- `DELETE /api/agents/[id]/memories/[memoryId]`
- `GET|POST /api/memory`

Recall takes `{ query, limit? }` and returns `{ results, facts }`. The `facts` array contains scoped user claims with original message spans and correction links. Older episodes appear in `results` as historical context. Chat uses the same scoped records for factual recall.

The agent-scoped routes are the preferred surface. `GET|POST /api/memory` remains a compatibility path for older callers.

## Agent Workspace Routes

### Timeline, emotion, and neural activity

- `GET /api/agents/[id]/timeline`
- `GET /api/agents/[id]/neural-activity`
- `GET /api/agents/[id]/memories/stats`

These routes power the Chronicle, emotion, and neural views. They are read-heavy and should stay bounded.

### Learning

- `GET /api/agents/[id]/learning`
- `POST /api/agents/[id]/learning`

`GET` returns the current learning state. `POST` remains available for manual or explicit feature actions such as analysis, goal generation, and adaptation creation.

### Profile

- `GET /api/agents/[id]/profile`
- `POST /api/agents/[id]/profile`
- `GET /api/agents/[id]/profile/evolution`
- `POST /api/agents/[id]/profile/runs`
- `GET /api/agents/[id]/profile/runs/[runId]`
- `POST /api/agents/[id]/profile/runs/[runId]/execute`

The compatibility `POST /profile` route delegates to the run-based workflow. The run endpoints are the canonical deep-profile contract.

## Session-Based Feature Routes

### Creative Studio

Session creation returns the effective tone and records unsupported tone input. Creative and Journal details expose optional per-version `evaluation.grounding` with source IDs, values and issues. See the [API reference](../api-reference.md) for blocked transitions.

- `GET|POST /api/agents/[id]/creative`
- `GET /api/agents/[id]/creative/sessions/[sessionId]`
- `POST /api/agents/[id]/creative/sessions/[sessionId]/generate`
- `POST /api/agents/[id]/creative/sessions/[sessionId]/publish`

### Dream V2

- `GET|POST /api/agents/[id]/dream`
- `GET /api/agents/[id]/dream/sessions/[sessionId]`
- `POST /api/agents/[id]/dream/sessions/[sessionId]/generate`
- `POST /api/agents/[id]/dream/sessions/[sessionId]/save`

### Journal V2

- `GET|POST /api/agents/[id]/journal`
- `GET /api/agents/[id]/journal/sessions/[sessionId]`
- `POST /api/agents/[id]/journal/sessions/[sessionId]/generate`
- `POST /api/agents/[id]/journal/sessions/[sessionId]/save`

These workspaces all use the same inspectable contract:

- draft session row
- stage events
- evaluation payload
- optional repair pass
- explicit final save or publish

## Social And Network Routes

- `GET|POST /api/relationships`
- `GET|POST /api/conflicts`
- `GET|POST /api/collective-intelligence`
- `GET|POST /api/knowledge`
- `GET|POST /api/mentorship`

These routes are the main bridge between agent-to-agent state and broader network state.

Important behavior:

- `POST /api/relationships` supports controlled recomputation and evidence ingestion.
- `POST /api/conflicts` can analyze or resolve, and the resolve path saves the result and emits relationship evidence.
- `POST /api/mentorship` and challenge or arena flows can emit relationship evidence after completion.

## Simulation, Scenario, Arena, And Challenges

### Scenarios

- `GET /api/scenarios`
- `POST /api/scenarios`
- `GET /api/scenarios/[id]`

### Arena

- `GET /api/arena/runs`
- `POST /api/arena/runs`
- `GET /api/arena/runs/[runId]`
- `PUT /api/arena/runs/[runId]`
- `POST /api/arena/runs/[runId]/execute`
- `POST /api/arena/runs/[runId]/cancel`

### Challenge Lab

- `GET /api/agents/[id]/challenges`
- `POST /api/agents/[id]/challenges/runs`
- `GET /api/agents/[id]/challenges/runs/[runId]`
- `POST /api/agents/[id]/challenges/runs/[runId]/execute`
- `POST /api/agents/[id]/challenges/runs/[runId]/cancel`
- `GET|POST /api/challenges` returns `410` and is legacy-only.

### Legacy Simulation Compatibility

- `GET /api/simulations`
- `POST /api/multiagent`

These stay available for compatibility, but the newer arena and scenario routes are the better documented surfaces.

## LLM Preference And Provider Surface

- `GET /api/llm`
- `POST /api/llm`

`GET /api/llm` reports the selected pair and the inventory for Gemini, Groq, and Ollama. Each inventory item includes `provider`, its default `model`, `available`, `models`, and any availability error. The browser saves its selection in local storage and the `llm_provider` and `llm_model` cookies. A generation caller can send the pair using `x-llm-provider` and `x-llm-model` headers. A provider header without a model header asks for that provider's default.

`POST /api/llm` is the compatibility generation endpoint. Standard JSON responses and terminal SSE events report `execution.requested`, `execution.resolved`, `execution.executed`, and `execution.calls`. Each call gives the attempted provider and model and any confirmed execution identity. A Gemini quota failure followed by a successful Groq call retains both attempts. Chat and structured generation use the same receipt shape.

Model selection errors include `code`, `error`, and the available execution receipt. An explicit missing Ollama tag returns 409. An empty inventory or an unreachable server returns 503. A Chat invocation or validation failure returns a retryable failure with the saved user message when available. A complete answer from a successful provider fallback carries the actual provider and model.

For Chat, send a stable `turnId` in the request body or an `Idempotency-Key` header. A failure records the prompt and its retry state. A completed key replays the stored user and assistant messages. Chat completion checks run before emission on the compatibility SSE route. Its terminal event carries the selected execution receipt or a safe error.

## Quality And Error Conventions

- `400` for invalid input.
- `409` for blocked state transitions, especially on quality-gated save or publish operations.
- `410` for intentionally retired legacy surfaces.
- `500` for unexpected server failures.

For quality-gated routes, the response should include the blockers instead of silently accepting the transition.

## Detailed References

- [`../workflows/agent-lifecycle.md`](../workflows/agent-lifecycle.md)
- [`../workflows/premium-workspaces.md`](../workflows/premium-workspaces.md)
- [`../architecture/runtime.md`](../architecture/runtime.md)

## Attempt fields

Dream generate and Profile execute claim a new `attempt.id` on the existing session or run. Each entry in `attempt.calls` reports the stage, start time, input estimate, answer reserve, margin, context and timeout in milliseconds. Completed calls include elapsed milliseconds and the executed model when known. The API returns a failed record on generation errors. A 200 response alone does not indicate activation. Save on a failed Dream returns 409. Profile compatibility POST returns the active profile and a separate run with `success` reflecting readiness.

PostgreSQL detail and workspace reads recover abandoned work after the last activity plus its call deadline and 15 seconds of grace. Legacy running rows use 60 seconds plus grace. Legacy failed rows with pending quality read as incomplete failures. A retry retains prior events and interview turns. Filter turns by `attemptId` for the current transcript.

## Output snapshots

Assistant `metadata.promptGuidance` contains calls with a `stage` and supplied `blocks`. Each block records the excerpt in `text`. A `profile` block can carry `profileId` and `runId`. An `impression` carries `sourceDreamId`, tilt and expiry. A `history` block represents a separately ranked saved Dream. An absent snapshot on older outputs means unknown. Never substitute today's active source.

Creative session `contextPacket.directives` supplements `selectedSignals`. Artifact `promptGuidance` lists the blocks supplied for that version. Use the recorded `runId` for Profile run detail or `sourceDreamId` with `GET /api/agents/[id]/dream/saved/[dreamId]` for saved detail. A missing run has no run link.
