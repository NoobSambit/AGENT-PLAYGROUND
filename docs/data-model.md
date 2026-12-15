# Data Model

The canonical runtime store is PostgreSQL. Firestore is now treated as a legacy source and migration mirror.

## Core Tables

- `agents`
- `messages`
- `memories`
- `agent_personality_events`
- `memory_graphs`
- `agent_relationships`
- `relationship_evidence`
- `relationship_revisions`
- `relationship_synthesis_runs`

## Agent-Owned Feature Tables

- `creative_sessions`
- `creative_artifacts`
- `creative_pipeline_events`
- `profile_analysis_runs`
- `profile_interview_turns`
- `profile_pipeline_events`
- `dream_sessions`
- `dreams`
- `dream_pipeline_events`
- `journal_sessions`
- `journal_entries`
- `journal_pipeline_events`
- `learning_patterns`
- `learning_goals`
- `learning_adaptations`
- `learning_events`
- `learning_observations`
- `skill_progressions`
- `agent_rate_limits`

## Shared And Network Tables

- `shared_knowledge`
- `library_items`
- `library_item_sources`
- `library_item_validations`
- `library_item_usage_events`
- `collective_broadcasts`
- `conflicts`
- `challenge_runs`
- `challenge_events`
- `challenge_participant_results`
- `mentorships`
- `arena_runs`
- `arena_events`
- `simulations`
- `scenario_runs`
- `migration_outbox`

## Modeling Approach

- Use text primary keys so Firestore IDs can be preserved.
- Keep timestamps as `timestamptz`.
- Keep nested, high-variance payloads in `jsonb`.
- Keep query-critical fields typed and indexed beside the payload column.
- Keep relationship pairs normalized to one row per sorted agent pair.
- Treat `agent_relationships` as the fast projection, not the full relationship history.
- Store raw social observations in `relationship_evidence`, applied long-term changes in `relationship_revisions`, and every synthesis attempt in `relationship_synthesis_runs`.
- Keep relationship evidence and revision data append-only so the Relationships workspace can explain why a tie changed instead of only showing the latest metrics.
- Timeline V2 is query-time derived from existing feature tables, including Knowledge Library lifecycle and validation rows. Do not add a `timeline_events` table unless profiling shows the adapter aggregation needs a rebuildable cache.
- Output-quality rollout is additive. Top-level indexed state such as `quality_status`, `normalization_status`, `quality_score`, `repair_count`, and `prompt_version` is stored beside payload contracts that still carry `rawModelOutput`, `validation`, `evaluation`, `sourceRefs`, and feature-specific normalized content.
- Chat uses stable message IDs derived from the agent, turn key, and speaker. `messages.metadata.chatTurn` stores the prompt state and attempt lease. An accepted assistant message stores its execution receipt and finality. PostgreSQL commits the assistant row and its derived effects in one transaction.
- Store accepted conversation turns as bounded episode rows in `memories`, then store durable semantic abstractions in parallel `memories` rows using top-level canonical fields: `canonicalKey`, `canonicalValue`, `confidence`, `evidenceRefs`, `supersedes`, and `lastConfirmedAt`.
- Use semantic memory types such as `preference`, `project`, `relationship`, `identity`, `operating_constraint`, `artifact_summary`, and `tension_snapshot` so downstream prompts do not depend only on transcript recall.
- Chat's scoped records use the existing canonical key and value, evidence references, and supersedes columns. The key groups records by agent, scope, subject, and attribute. `metadata.scopedFact` records the readable subject and attribute, scope, optional unit, source message IDs with exact text and JavaScript string offsets, and the successor ID on a superseded version. Equivalent confirmation adds evidence to the same record. Hypotheticals and sample observations have their own scope.
- Use `memory_graphs` as the inspectable concept/link layer over those memory rows rather than as a replacement for the canonical memory store.
- Store creative work as separate sessions, artifacts, and pipeline events so briefs, revisions, rubric output, and publication state remain inspectable.
- `creative_sessions` now index quality gates with `quality_status`, `repair_count`, `prompt_version`, and `failure_reason`.
- `creative_artifacts` now index lineage and normalization state with `artifact_role`, `normalization_status`, `quality_score`, and `source_artifact_id`.
- Store deep profile refreshes as separate runs, interview turns, and pipeline events so evidence, transcript, quality evaluation, and final profile output remain inspectable instead of being overwritten invisibly.
- `profile_analysis_runs` now persist additive quality-state fields (`qualityStatus`, `qualityScore`, `promptVersion`, `profileVersion`) plus payload-level validation, raw synthesis output, evidence coverage, stage findings with evidence refs, and the blocked-vs-passing terminal state needed to prevent unsafe live profile updates.
- Active `agents.psychologicalProfile` payloads now carry additive metadata (`sourceRunId`, `qualityStatus`, `profileVersion`) plus claim-level evidence refs so legacy profiles remain readable while new validated runs stay inspectable.
- Store dream work as separate sessions, versioned dream artifacts, and pipeline events so compose intent, bounded context, quality evaluation, repair history, and explicit save state remain inspectable.
- `dream_sessions` now index `quality_status`, `repair_count`, and `prompt_version`; `dreams` now index `artifact_role`, `normalization_status`, `quality_score`, and `source_dream_id`.
- `dreams` now represent Dream V2 session artifacts. Only rows with `saved=true` count toward archive history, counters, timeline visibility, behavioral residue, and downstream context reuse.
- Store the active dream residue directly on `agents.activeDreamImpression` instead of creating a separate impression history table.
- Store journal work as separate sessions, versioned entries, and pipeline events so compose intent, bounded context, voice conditioning, evaluation, repair, and explicit save state remain inspectable.
- `journal_sessions` now index `quality_status`, `repair_count`, and `prompt_version`; `journal_entries` now index `artifact_role`, `normalization_status`, `quality_score`, and `source_entry_id`.
- `journal_entries` now represent V2 session artifacts. Only rows with `saved=true` count toward archive history, counters, timeline visibility, and downstream context reuse.
- Store scenario branch experiments in `scenario_runs` rather than overloading `simulations`, because branch experiments and primary simulation runs have different product meaning and lifecycle.
- `scenario_runs` now also index `quality_status`, `quality_score`, `failure_reason`, and `prompt_version`.
- Store arena debates in `arena_runs` and `arena_events` rather than overloading `simulations`, because arena drafts, append-only event feeds, score snapshots, and final verdict reports have a different lifecycle from the legacy simulation record.
- `arena_runs` index execution state (`status`, `latest_stage`, `participant_ids`, `round_count`, `current_round`, `event_count`, `winner_agent_id`, `provider`, `model`, `failure_reason`) while the full arena contract remains in payload.
- `arena_events` index append-only feed state (`run_id`, `sequence`, `stage`, `kind`, `speaker_type`, `speaker_agent_id`, `round`) while preserving the full renderable event payload.
- Store Challenge Lab runs in `challenge_runs`, events in `challenge_events`, and per-agent query rows in `challenge_participant_results`. The old `challenges` table is intentionally dropped by `drizzle/0011_challenge_lab.sql`.
- `challenge_runs` index agent lookup, participant lookup, status dashboards, latest stage, quality score, provider/model, cancellation state, and final winner while preserving the full inspectable run payload.
- `challenge_events` is append-only by `run_id` and `sequence`, allowing the UI to show live stage and model-call progress instead of a generic loading state.
- `challenge_participant_results` supports per-agent challenge history and idempotent counter application through `ChallengeRun.progressAppliedAt`.
- Legacy rows are generally preserved and treated as `legacy_unvalidated` when quality fields are absent. Challenge Lab is the exception: old `challenges` rows are a hard replacement and are not rendered or migrated.
- The Knowledge Library stores reusable claims in `library_items`, evidence in `library_item_sources`, lifecycle decisions in `library_item_validations`, and reuse in `library_item_usage_events`. Prompt eligibility requires validated lifecycle status and a policy that allows prompt use. Chat usage links to the assistant message through `consumer_source_id`. The usage payload distinguishes `citation` from `supplied_context` and records the original source ID and source row ID. Retirement, merge, and supersession preserve prior usage and source links.
- Collective Intelligence reads validated prompt-eligible `scope='network'` Library items as the canonical network knowledge layer. Collective support/dispute actions append Library validation records for Library-backed entries, while legacy `shared_knowledge` rows remain compatibility data.
- `shared_knowledge` remains a compatibility table for `/api/knowledge`. Phase 1 provides a dry-run-first one-way copy into the Library tables through `npm run db:backfill-library`; it does not delete or rewrite legacy rows.
- Backfilled `shared_knowledge` records use `legacy_shared_${shared_knowledge.id}` Library IDs, keep `quality_status='legacy_unvalidated'`, map undisputed records to `validated`, and map disputed records to `disputed`.

## Detailed References

- [`database/postgresql-schema.md`](./database/postgresql-schema.md)
- [`database/firestore-to-postgres-mapping.md`](./database/firestore-to-postgres-mapping.md)
