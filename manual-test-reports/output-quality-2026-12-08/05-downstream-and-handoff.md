# Simulations, downstream generation and implementation handoff

The [connected workflow follow-up](06-connected-workflows-follow-up.md) adds the saved Dream, Profile activation control and Library candidate producer findings.

The simulation and artifact generation probes used the same application checkout and database through a loopback diagnostic runtime that set Ollama's thinking flag to false. State before these runs came from the audited stock chat cohort. Some run inputs therefore already contained stock-chat draft text and inaccurate recalled state. The diagnostic results test the products' ability to use and protect that state after valid final-answer generation becomes possible.

## P1 · Arena rewards degraded turns and misstates why the winner won

The Copper Finch debate took 23 minutes and 44 seconds from draft creation to completion on this workstation. The one-round API request normalized to the ten-round minimum. The caller stopped receiving headers at five minutes, while a detail request confirmed that the run was still active and persisted rounds through completion. The browser could load the completed run and transcript at both widths. This demonstrates that a disconnected request and an active run are distinct states. It also makes a short smoke run expensive. A durable run ID, immediate acknowledgement and stage progress would let operators distinguish a live job from a stuck one. See [round minimum](../../src/lib/services/arenaService.ts#L189) and [execution endpoint](../../src/app/api/arena/runs/%5BrunId%5D/execute/route.ts).

The final ledger had 78 events and 33 debater turns including closings. Twenty-one turns were degraded, including 15 failed JSON regenerations and five repeated claims. The debate eventually centered on mechanical jams in large-print feeders, a detail absent from the pilot brief. The deterministic verdict said Ilya won 136 to 133, “leading most clearly in clarity and pressure.” All three agents had 40 in both dimensions. Ilya's actual edge over Mara was two points in responsiveness and one in consistency. The final report event itself had a false degraded flag even though most turns were degraded. The Library rollback item appeared in the assembled prompt, but usage metadata alone does not show that the run relied on it. The candidate-extraction stage skipped with no reusable claim.

The run persisted two relationship revisions despite its sandbox label. Both tensions rose from 0.461 to 0.594. Of 16 Arena evidence rows on each pair, 11 on Mara–Ilya and 10 on Ilya–Noor referenced at least one degraded turn, so synthetic fallback content was part of the evidence used in durable state. The Timeline exposed the completed simulation. This is real propagation with a quality boundary problem.

Implementation target. Explain the winner with the dimensions that actually broke the tie, show the proportion of degraded turns at verdict level, and gate source-backed social changes on qualifying events. Clarify what sandboxing means for durable state. A regression fixture should put a degraded round, a genuinely strong claim and a tied dimension in the same run. See [Arena report and side effects](../../src/lib/services/arenaService.ts#L3116) and [Arena evidence mapping](../../src/lib/services/relationshipOrchestrator.ts#L766).

## P1 · A Challenge that the judge could not read still awarded two passes and wrote repair evidence

The Mara–Ilya Conflict Repair run produced four distinct turns. Ilya challenged a 30-second accessibility check by naming a one-clerk bottleneck. Mara proposed a manual intercept and made an unsupported claim that the marker was still approved, even though that item had been retired. This output demonstrates role differentiation and continuity, with a source-status error.

The judge request was rejected because 4,192 prompt tokens exceeded the runner's 4,096-token context. The run nevertheless completed in 117.2 seconds with degraded quality, an overall 95, two participant passes at 95, applied progression, and a deterministic repair signal. The Library candidate correctly stayed skipped. The report's “specificity” check gave full marks for word count, and its “evidence or uncertainty” check passed even though the opening overstated the approval state. The fallback grade primarily measures structural activity. Its number reads like an evidentiary assessment.

Implementation target. Put transcript excerpts and required output schema within a known provider budget. Give degraded evaluations a provisional outcome and avoid awarding validated progression or relationship repair solely from fallback score or template defaults. In a regression run, the same judge overflow should retain the transcript and identify the failed evaluation stage without claiming both participants passed. See [deterministic checks](../../src/lib/services/challengeLabService.ts#L677), [fallback report](../../src/lib/services/challengeLabService.ts#L754) and [run effects](../../src/lib/services/challengeLabService.ts#L1226).

## P2 · Relationship records, evidence and applied revisions are easy to conflate

Before the simulations, Mara had no pair records. The Challenge created one Mara–Ilya record and one repair evidence entry with four real excerpt references. Synthesis recorded a very small proposed movement and skipped the revision. The relationship read therefore returned a persisted Challenge evidence row, zero recent revisions, and zero Challenge source count on the pair snapshot. This is a concrete traceable link, with no demonstrated change in trust or tension for the pair. A separate manual checkpoint and recompute on diagnostic agents both returned 200, preserved one evidence row, and added a synthesis attempt without changing the displayed pair metrics.

The synthesis service computes state from direct evidence and records Library usage separately for provenance. Library retrieval in that path proves a context packet was collected. The calculator does not consume it. Use plain-language labels for evidence recorded, synthesis attempted and metrics changed, and call the Library material “related context” where it does not affect the transition. See [synthesis and revision gating](../../src/lib/services/relationshipOrchestrator.ts#L1025).

## P2 · Neural activity describes inferred state as model attention

The captured Mara snapshot claimed the agent was “weighting user, this, copper against anticipation live emotion” while shaping its next reply. The source assembles the display from recent messages, concept nodes and emotional scores. This is a retrospective heuristic, and words like “user” and “this” offer little explanation. The screen should call this “recent topics and emotional signals,” filter non-informative tokens, and provide the underlying message or event as evidence. See [neural summary](../../src/lib/services/neuralActivityService.ts#L135).

## P1 · Creative grading called fabricated facts accurate

The Copper Finch field-note session loaded persona, emotional state, selected memories, and recent chats. It included the unsupported assistant claim that “Copper Finch” was the pickup marker. Its revised artifact asserted four working tablets, a desk closure at 22:00 and an approved marker called “Copper Finch.” The user's actual fixture specified 12, 19:30 and a now-retired Library marker. The evaluator awarded specificity 90 and explicitly called the wrong numbers accurate. Both the draft and revision passed structural validation. The evaluation blocked them for other reasons, and publishing returned HTTP 409. The workspace retained the two drafts and no published result for this session.

The submitted tone token was “analytical,” carried over from the prior manual exercise. It is outside the supported enum and the API silently chose “cinematic” from the agent's current emotion. That makes this a fallback-tone case, with the loss of grounding independently visible in the chosen context and judge rationale. The actual input explicitly asked for operational facts only where grounded.

Implementation target. Separate operator intent, verified project facts, previous assistant assertions and creative framing in the context. Give the judge a fact checklist with evidence IDs. Mandatory factual claims need a gate with an explicit unsupported or conflicting state. Return the normalized choice when an invalid enum is sent and show which available facts the draft used. See [Creative brief normalization](../../src/lib/services/creativityService.ts#L422) and [draft generation](../../src/lib/services/creativityService.ts#L564).

## P1 · Journal turns a historical chat instruction into the current assignment

Mara's Journal input asked for a reflection on how the real inventory correction and large-print concern changed the plan. The draft and repair both fixated on producing “exactly three short bullets,” wording from a previous chat turn. The Journal request itself had no three-bullet instruction. The two entries described the need to record actual values but left those values out. The evaluator scored the result 62 and treated the old bullet count as a current requirement. Both entries stayed as work in progress and saving returned 409.

Implementation target. Pass historical user instructions as attributed records, with a scoped purpose, and prioritize the current artifact request throughout generation and evaluation. A repair should change a measurable failure, such as providing the corrected value from an identified source. See [Journal draft generation](../../src/lib/services/journalService.ts#L580).

## P1 · Timeout states leave readers guessing whether generation is still active

Dream generation returned 500 after its 60-second model budget. The detail endpoint still showed generating, pending quality and no failure reason. Save correctly returned 409. There was no usable draft. The service writes generating before awaiting the first provider call, and the route's error handler returns the exception without recording a terminal state for that attempt. Profile's 20-second interview call also timed out. Its run correctly became failed, but still advertised pending quality. These first attempts shared the model runner with Arena. The observed state defects are reproducible consequences of a provider timeout. After Arena had completed, the same Dream session was retried by itself. It returned the same 60-second failure and was still marked generating. The isolated retry rules out simultaneous Arena work as a necessary condition for that result. Dream's save boundary held on both attempts. The isolated Profile retry collected ten interview turns and then failed during synthesis. Ollama rejected the 5,573-token prompt against its 4,096-token context. Both Profile runs remained failed with pending quality, and the current profile still reported legacy-unvalidated with no completed analysis. That verifies the promotion boundary under both failure modes.

Implementation target. Persist the failed stage and a retryable reason, refresh the workspace from that state, and expose the current attempt if a retry is launched. Keep previous valid results separate from a new failed run. See [Dream generation](../../src/lib/services/dreamService.ts#L447) and [Profile interview budget](../../src/lib/services/profileAnalysisService.ts#L1655).

## P1 · What-if branches can recall correct facts and still recommend from an invalid run

The new Mara–Ilya relationship record became a scenario branch point. The run compared anticipation to a stronger trust intervention across three probes. The immediate alternate accurately used 12 working tablets and the 19:30 desk close. The baseline correctly declined to verify the retired marker, while later alternate replies called the false marker “Copper Finch” approved. The last baseline response cut off mid-sentence and failed actionability at 69. The run completed generation in 180.2 seconds and was stored as failed at 55. It still supplied a generic branch recommendation and a clipped proposed next action. Source refs included the chat-derived memory whose title started with “Thinking Process.”

Implementation target. Keep historical facts constant across branches unless they are the intervention. Attach the fact provenance to each proposed action, show the exact failing alternative first, and make the recommendation provisional when a probe fails. A follow-up test should distinguish a meaningful change in decision from a change in verbosity or premise. See [scenario quality evaluation](../../src/lib/services/scenarioService.ts#L1144).

## P1 · The historical replay misses the new failure class

The repository replay script was run on the eight stock turn pairs and captured downstream responses with the installed Qwen tag. It counted zero directness cases and no generic opener violations even though every final reply exposed scaffolding and the first prompt explicitly asked for blunt feedback. The matcher only checks a small prompt vocabulary and a short list of generic openers. The old npm aliases also supply a Qwen 2.5 tag. The fixture validator found zero wrapper failures in two Creative and two Journal drafts. Dream had zero artifacts. There were zero malformed published or saved results in this sample, consistent with all exercised publish and save attempts being blocked. Add fixture assertions for user intent, final-answer separation, factual recall, actual provider, and gate side effects, plus a count of cases the rule skipped. See [replay matcher](../../scripts/quality/shared.mjs#L281) and [audit scripts](../../package.json#L15).

## Terminal outcomes

| Workflow | Outcome | Durable impact verified |
| --- | --- | --- |
| Stock chat | Eight HTTP 200 replies. Eight exposed draft reasoning. | Memory, learning, emotion and profile traits advanced. |
| Library and Collective | Exact approved marker returned. Retirement removed it from the context packet. The repeat answer invented a replacement. | One linked chat usage, private-item isolation, network endorsement and timeline broadcast. |
| Challenge | Completed with degraded quality at 95. | Both participants received credit and a repair evidence row was written. |
| Arena | Completed ten rounds, with 21 of 33 turns degraded and an inaccurate winner rationale. | Two applied relationship revisions and a completed Timeline event. |
| Creative | Two structurally valid drafts, failure at 53, publish 409. | Drafts stayed inspectable. The published Library remained empty for Mara. |
| Journal | Draft and repair at 62, save 409. | Session and drafts persisted with an empty saved archive. |
| Dream | 500 on both attempts, saved state blocked, session stuck generating. | No dream artifact or impression from this session. |
| Profile | Interview timeout, then synthesis context overflow in the isolated repeat. | No run reached ready. The current profile stayed legacy-unvalidated. |
| Scenarios | Five of six branch replies passed local checks. Run failed after one truncated baseline response. | Failed comparison remained inspectable, including its provisional-looking recommendation. |

## Evidence coordinates

- Stock chat and recall captures are numbered 03 and 04. The Library and Collective controls use 05 and 08. The generation sessions and scenario/profile runs use 06. Arena and Challenge use 07. Auxiliary checks use 09.
- Main audit agents are Mara, `agent_185c2861a4c14798b8f445683cd38ba7`, Ilya, `agent_aaef3662bbdc499fa320bde1aa8e50ac`, and Noor, `agent_e125409be0364bfcbbf83a202431f5e4`. The Arena ID is `arena_bfdee882c58346ddaef32617c4baf1f7`. The Challenge ID is `challenge_run_939d0f591e564c1798f79588fed47dc1`.
- Raw captures, system diagnostics and screenshots are local to `tmp/output-audit-2026-12-08/`. All fixture inputs were synthetic. The report identifies the exact model, agents, request stages and statuses.

## Implementation order

1. **P0 · Make an answer safe to consume.** Align the browser's model choice with each generation path. Enforce a final-answer contract before a chat reply or derived state is saved. Acceptance requires explicit provider-failure outcomes and clean responses in all eight stock-turn fixtures.
2. **P1 · Preserve facts and provenance across features.** Add current and superseded states for user facts, retain hypothetical scope, and test a controlled source through acceptance, use and retirement. Verify the supporting source for each output claim with the controlled marker and corrected inventory cases.
3. **P1 · Make quality and durability agree.** Budget prompt and response tokens for the actual runner context, record a terminal state for timeout and schema errors, and distinguish a structural score from independent judgment before challenge progress, relationship changes and final artifacts advance.
4. **P1 · Present outcomes first.** Put the final reply, changed state or decision in plain language and pair it with a navigable source. Fix contrast, mobile controls and timeline focus against the Chromium fixtures. Reveal raw traces, internal scores and pipeline events on demand.

## Adjacent surfaces

Neural activity, the graph, and learning were read after chat, and the audit followed their stored outputs. Mentorship matches and compatibility returned 200 on read and calculation probes. The legacy simulation list returned 200 and the fresh agent's conflict list was empty. Full mentorship creation and conflict resolution were outside the executed lifecycle set. This was a local, small-cohort quality audit with no production load or screen-reader user study.
