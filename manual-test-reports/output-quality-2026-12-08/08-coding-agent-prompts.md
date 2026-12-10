# Coding-agent prompts for the December output-quality fixes

## Start here

**Copy this one block into a coding agent with access to this checkout.** It owns the full sequence. The individual prompts further down also work as entry points for a fresh agent sharing the checkout.

```text
Implement the Agent Playground December output-quality fixes end to end in this repository.
Read AGENTS.md and manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md.
Apply its Working agreement and run its numbered prompts 01 through 15 in order. Use the
companion 07-implementation-handoff.md for source paths, acceptance criteria and the
verification record. Start at the first unverified step. Check earlier evidence against
the code now on disk. Keep working after each pass without waiting for me to paste anything.

You own implementation, test setup, migrations on disposable data, browser verification,
live model checks, retries and recording results. When a proposed fix fails, delegate
an independent diagnosis using the recovery prompt in this file, implement the supported
alternative, and rerun the failed check and its regressions. Make routine decisions yourself.
Keep successful step receipts in the handoff. Contact me only for an unresolved blocker
that needs my intervention. At the end give one concise completion result and evidence link.
Mentorship and Conflicts are outside this work.
```

## Working agreement

1. **Read and reproduce.** Read the matching technical slice in [the handoff](07-implementation-handoff.md), its linked report and the current callers. Record the baseline and inspect existing edits. If the behavior already passes, prove it using the original failing case and downstream readback, add missing regression coverage, and proceed. On a fresh session use the same checkout or bring forward the preceding implementation, tests and verification record. The agent handles that prerequisite.
2. **Own setup and isolation.** Use an isolated local app and disposable PostgreSQL data for mutations, including concurrency tests and feature evaluators. Bootstrap fixtures and launch services yourself. Existing evaluators can seed chat and select Nova Forge or the first agent returned by the app. Set each evaluator's actual `*_EVAL_BASE_URL`, `*_EVAL_PROVIDER` and `*_EVAL_MODEL` for the isolated app and resolved model. Inspect its final detail/quality as well as its exit code. For example, `scripts/evaluate-profile.mjs` can print a terminal failed run and still exit zero. Preserve existing user data and edits. Use synthetic fixtures without credentials or private prompts.
3. **Implement the smallest complete fix.** Follow the service, route, persistence, UI and documentation contracts in AGENTS.md. Tests use normal app entry points with a stub only at the provider boundary where deterministic generation is needed. Exercise the actual repository writes, validators and subsequent readers. Inject faults at the particular write or transport boundary when testing recovery. Afterward verify the real stored state. Start each integration case with fresh IDs or isolated data. Use stable logical IDs across retries within that case. Retain the historical failing input as a negative control. Changing a fixture, score threshold or candidate's lifecycle to hide a failure invalidates the check.
4. **Carry regressions forward.** Step 01 adds `npm run quality:verify-fixes -- --through=N`. This is a proposed command until step 01 implements it. In step N, register its reproducible checks, verify its own assertions and run **every required deterministic suite from 01 through N** in order. Standalone step prompts inherit this rule. Print per-step case counts and return nonzero on missing suites, zero required coverage, unexpected skips or failures. Add a test across the new boundary when a step consumes an earlier fix. A seeded unit fixture alone cannot verify a producer-to-consumer flow. Run fresh detail/workspace reads and PostgreSQL joins where the handoff calls for them.
5. **Match the cost of verification to the evidence needed.** Stub outages, timeouts, malformed output and races. Use real Chromium for viewport, focus and accessible names. Use the stock runtime and installed Qwen for the named live checks. Keep replay, stubbed integration, browser and live receipts distinct. Run one inference at a time. Keep the captured 384 MiB prompt-cache cap where that runner supports it. Run builds and local inference separately. Re-run an earlier live/browser check when a later change affects that path, then run the final integrated check. A fixture cannot close a live failure.
6. **Run repository checks.** Run `npm run lint` for meaningful code changes and `npm run build` for the cases in AGENTS.md. Run the affected `npm run creative:evaluate`, `profile:evaluate`, `journal:evaluate`, `dream:evaluate` and `scenarios:evaluate` scripts sequentially as applicable. For schema changes, use `npm run db:migrate`, relevant dry runs and `npm run db:verify-parity -- --input=./tmp/firestore-export.json` against a matching isolated fixture. Provision missing test data where feasible. If a later in-scope defect breaks an earlier required check, bring forward the minimum prerequisite fix, log ownership under both steps and continue. An unrelated baseline failure needs a before/after reproduction and a clearly qualified result. An unverified required behavior stays open.
7. **Leave a usable receipt.** Update the step row in [the verification record](07-implementation-handoff.md#fix-order-and-verification-record). Include exact commands, counts, code revision/working-tree fingerprint and focused expected/actual evidence. For durable flows include run/message/artifact/candidate IDs, row and counter deltas, and the next consumer's input or output. For browser checks include viewport, theme and measured state. Keep bulky local output under `tmp/output-quality-fixes/` and permanent synthetic regression fixtures in the repo. Keep enough evidence in the row to resume if local logs disappear. A required live or browser check that fails keeps the row open even if the fast suite passes. On resume run the cumulative checks again and reopen any affected pass whose backing code changed.
8. **Communicate only when action is needed.** The coordinator continues immediately on a pass. A standalone step can end with a one-line result and receipt link. Handle routine failures, alternative fixes and verification yourself. Use the recovery procedure below if the implementation fails its acceptance test. No progress emails, external messages or requests for the user to run commands.

**Defaults for all agents.** Arena sandbox history stays local to the run. Challenge is the durable social-effects path in this sequence. Ordinary “remember” saves to Memory. Preserve legacy rows, prior valid activations, and blocked draft history. Historical bulk correction is limited to a read-only discrepancy report in this pass. These choices require no operator decision.

## Recovery when the proposed fix does not work

First isolate whether the failure is in the application, the test fixture, the runner or the environment. Repair a broken harness and rerun the same assertion. When a genuine product assertion remains red after the proposed repair, the implementing agent gives a **fresh diagnostic agent** the following prompt and the actual failed receipt. The original agent remains responsible for implementing and verifying recovery. A diagnostic agent can work read-only and does not need a second model runner. If the environment cannot delegate, carry out the independent source/alternative analysis in a fresh context if available, record that limitation, and continue the authorized work.

```text
Independently diagnose the failed Agent Playground fix described in the attached receipt.
Read AGENTS.md. In manual-test-reports/output-quality-2026-12-08, read the relevant step
in 08-coding-agent-prompts.md and its technical slice in 07-implementation-handoff.md. Inspect the current diff, original failing input, latest output and persisted
state. Identify the first boundary that still disagrees with the acceptance contract.
Return the source path and line, a competing explanation, the smallest check that
distinguishes the explanations, an alternative fix, and the regression that would catch
it. Keep the original acceptance bar. Return your diagnosis to the implementing agent.
```

The implementer runs the distinguishing check, applies the evidenced alternative and repeats the original failing test, its producer/consumer check and the cumulative suite. Continue safe, materially different recovery while it can make progress. If a real external blocker remains, finish independent work where possible and mark dependent work pending. Record a later step’s individual results without declaring a cumulative pass across the blocked step. Send one concise blocker report with the step, impact, checkout, exact repro command and sanitized fixture, expected vs actual result, source/record IDs, first failed boundary, fixes tried, independent diagnosis, last passing regression and the **specific action only the user can take**. A hard permission boundary goes through the normal approval mechanism.

## Individual step prompts

Each block instructs one coding agent. The numbered step owns its tests. Some technical slices describe a whole workflow that spans multiple steps. The step table assigns each cross-feature assertion to the first point where all its producers exist.

<a id="step-01"></a>

### 01 · Establish a replay that catches the audited failures

```text
Execute step 01 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Use technical slice 11 in the adjacent
07 handoff. Implement the cumulative npm command, reusing scripts/quality and the existing
fixture format. Register the first real suite. Later steps add their suites as they land.
Keep the compact synthetic inputs and expected outcomes runnable from a clean checkout.

Prove the harness itself: archived cohort has eight assistant drafts, seven validation
passes, one failed candidate persisted, and an explicit blunt-feedback case. A clean final
answer is the positive control. The historical artifact replay has two Creative drafts,
two Journal drafts and zero Dream artifacts. Detect missing coverage explicitly. Reject
a deliberately wrong expectation and a requested but unimplemented suite with a nonzero
exit. Run through=1; record the command, counts and current baseline failures in 07.
Step 01 verifies detection. Runtime repairs start in step 02.
```

<a id="step-02"></a>

### 02 · Carry the selected model through to actual execution

```text
Execute step 02 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Use technical slice 1 in 07.
Unify selector, cookie/header handling, server resolution, Chat, structured generation and
the compatibility route. Record requested, resolved and actually executed identity per call.

Start with the stale provider-only cookie, Qwen installed and misleading historical model.
Select in Arena, enter Chat, reload, send, and run structured generation. Assert the visible
selection, outbound request and executed receipt agree. Exercise absent tag, empty tags,
offline server, advertised-but-unloadable tag, successful provider fallback, and interleaved
model choices. Preflight rejection cannot start an assistant contribution. Step 03 owns
post-invocation failure effects. Run one stock local inference and check its receipt.
Register the new cases, run through=2, and record the result.
```

<a id="step-03"></a>

### 03 · Keep failed or unfinished Chat replies out of durable state

```text
Execute step 03 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement technical slice 2 in 07.
Use the step 02 receipt across direct, tool-assisted, fallback, repair and streaming paths.
Gate all assistant-derived writes on a complete accepted final answer. Retry the same user
turn using a stable key. Separate prompt-only appraisal from response effects.

Drive the Chat POST with outage, leaked reasoning, truncated reply, validator exception,
valid repair and malformed repair. Diff actual messages, episodes, summaries, graph,
emotion, traits, learning, counters, usage and Timeline. The next Chat and Creative prompt
must exclude failed text. Check one prompt after reload, no assistant successes on failure,
one set of effects after successful retry or concurrent submit, and no scratch tokens on
SSE. Pass a valid model fallback. Check the eight stock-shaped inputs for finality with
controlled responses here; step 04 owns factual recall and the live eight-turn run.
Register the cases, run through=3, and record the result.
```

<a id="step-04"></a>

### 04 · Recall the corrected fact on the next real turn

```text
Execute step 04 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement the Memory part of technical
slice 6. Preserve the user span, subject, attribute, scope, current value and correction
lineage. Use the same authoritative values for the recall endpoint and actual Chat prompt.
Keep one preference record for equivalent evidence and reserve graph contradictions for
conflicting values. A “remember” acknowledgement identifies Memory as its destination.

Create the stock cohort through the normal app and run all eight Chat turns with the
installed Qwen serially, omitting client history for recall. Mara's final three bullets
must give 12 working tablets, 19:30 and large-print access. Inspect the source of 12,
superseded 18 and separate hypothetical 40/18:00. Ilya must retain five/20:15 and the
one-clerk issue. Noor must retain two of 16 as an observation. Check unknown facts, agent
isolation, repeated corrections, graph duplicates, exact prompt inputs and step 03 failure
effects. Retain deterministic equivalents for through=4; record the live and fixture results.
```

<a id="step-05"></a>

### 05 · Make source-bound answers follow the Library lifecycle

```text
Execute step 05 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement the Library part of technical
slice 6 using a manual review item. Require a meaningful query match and eligible claim.
Carry exact item/source IDs across actual prompt assembly, tool use, repair and supported
answers. Expose acceptance, automated quality and eligibility independently.

Put amber-orchid-47 only in a private item. Query in review, accept, ask from the owner,
repeat from another agent, retire, and ask again from both the exposed and fresh agent.
Assert exact marker and linked usage only for the eligible owner answer. After retirement
the old usage survives and the new answer abstains, even with stale chat history. Reject
an unrelated high-confidence result; test dispute and empty packets. Preserve network
broadcast/endorsement with a linked Timeline event. Capture a live marker/retirement pair
and a deterministic tool/repair case. Run through=5 and record the result.
```

<a id="step-06"></a>

### 06 · Recover Dream and Profile attempts within a real model budget

```text
Execute step 06 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement technical slice 5. Record
attempt identity, stage, safe failure reason and terminal quality. Budget the entire request
and answer reserve for the resolved runtime. Compact transcript/scaffold while preserving
claim evidence. Cover timeout, overflow, malformed output, reconnect and overlapping retries.

At 4K reproduce the capacity guard; at 8K reproduce the independent synthesis timeout with
a stub and verify failed stage/readback. Save on failed Dream gives 409; neither failed
feature activates anything. A stale attempt cannot overwrite a good result. Then exercise
stock Qwen in isolation and verify a Dream reaches ready, and a Profile completes interviews
and reaches ready/passed with claim coverage and the matching active run ID. Record actual
model, context, timing, stage and IDs. A fixture-ready run or evaluator exit zero alone
leaves live completion open. Run affected Dream/Profile evaluators and through=6.
```

<a id="step-07"></a>

### 07 · Trace a saved Dream or active Profile into its consumers

```text
Execute step 07 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement technical slice 7. Attach
saved dream and active profile run IDs to the actual Chat/Creative prompt blocks and
persist each output's source snapshot. Make the inspector open the exact source.

Before Dream save verify no impression. After save verify one emotion event, Timeline,
24-hour expiry and no duplicate on retry. Put a directive outside the top ten; assert it
is linked if supplied. Compare identical prompts before/after and again after expiry.
Seed the recorded pre-activation values, then use the controlled Dana Profile activation
and the same live before/after Chat probe, checking
compromising/57% then collaborating/93%, and the new test-strip strength in Creative input.
Verify the Dream-guided Creative artifact, historical links after a later activation, and
previous profile after a failed run. Distinguish supplied guidance from an observed output
change; identical Chat motifs are valid. Exercise step 06 live run linkage, run through=7.
```

<a id="step-08"></a>

### 08 · Ground Creative and Journal content before publish or save

```text
Execute step 08 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement the Creative and Journal rows
of technical slice 8. Feed the current brief and supported facts through draft, repair,
judge and final gate. Label historical instructions and normalized tone choices.

Use step 04's corrected inventory, step 05's retired marker, and step 07's source snapshot.
The Creative field note must use 12/19:30 or identify a missing source. Positive grading
cannot turn four tablets, 22:00 or an invented approved marker into accepted facts. Verify
valid and unsupported tones. Journal must reflect the correction and access consequence;
an old three-bullet instruction cannot become today's task. Verify measurable repair and
a positive passing draft for each feature. Blocked artifacts yield 409 and zero published/
saved effects. Step 12 owns positive publication and save consistency. Run both targeted
evaluators and through=8.
```

<a id="step-09"></a>

### 09 · Keep Scenario premises fixed and qualify recommendations

```text
Execute step 09 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement the Scenario row of slice 8.
Freeze both branches to the same as-of evidence and change only the declared intervention.
Include the underlying AgentChain memory load in this boundary.

Use an isolated pair, corrected stock facts, retired marker and a later-dated memory.
Check actual baseline/alternate prompts, probe content and saved comparison. In a passing
case the intervention changes a concrete decision and consequence while facts stay fixed.
A longer paraphrase alone fails. Inject one clipped probe: preserve both transcripts,
identify the failed probe on fresh detail/UI, and suppress actionable recommendations
and success learning. Repeat with a missing model to exercise steps 02–03. Run the
Scenario evaluator and through=9.
```

<a id="step-10"></a>

### 10 · Make Arena verdicts explainable and sandbox effects local

```text
Execute step 10 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement the Arena and sandbox parts
of slice 9. Preserve run-local transcript, verdict, event ledger and Timeline. Block agent
progress, relationship revisions, and automatic Library candidates from sandboxed Arena.
Reconcile the two Arena docs with that behavior. Show the effective round minimum and
acknowledge the persisted run promptly. Recover observation after disconnect and prevent
duplicate execution or settlement. Keep the existing request-driven infrastructure.

Use the captured ledger with provider-bound fixtures. Count 21 degraded turns out of 33.
On the fixed historical scorecards explain 136–133 with responsiveness +2 and consistency
+1, with clarity and pressure tied. On rescoring exclude degraded turns, cite qualified
decisive event IDs and handle ties/insufficient evidence. Simulate lost response, double
execute and cancellation with a delayed test provider. Read detail and Timeline, and inspect
the database for one event sequence and zero sandbox effects, including zero review items.
Run through=10. A 24-minute live debate is unnecessary for these assertions.
```

<a id="step-11"></a>

### 11 · Require qualified Challenge evidence for durable progression

```text
Execute step 11 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement the Challenge and durable
relationship parts of slice 9. Reuse step 06's effective budget. Tie a judged score or
relationship signal to the actual participant, excerpt and event IDs. Keep deterministic
structural scoring visible. Ensure provisional runs cannot grant progression or candidates.

Replay the four-turn 4,192/4,096 overflow, timeout, empty JSON, missing or wrong-speaker
refs and unsupported approval. No participant passes, wins, applied progress, relationship
repair or review items may result from these cases. Retry only the judge on the same run.
For valid evidence test one below-threshold signal (evidence and attempt, zero revisions)
and one material signal (traceable delta and one revision). Concurrent evaluation, crash
between participant writes and recompute must preserve the counts. Re-read pair metrics,
participant history, averages, source counts and linked Timeline. Rerun the step 10
sandbox negative control and through=11.
```

<a id="step-12"></a>

### 12 · Make producer transitions consistent and retryable

```text
Execute step 12 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement slice 4 for all three normal
producers. Fix the Creative quality spread for final and published promotions, Journal's
void saveSession return in both extraction-event branches, and once-only activation or
completion of missing effects for an already-passing Profile. Preserve typed quality gates.

Generate passing inputs through the application. Publish and verify distinct draft/final/
published IDs, role, version, lineage, flag, gallery, Timeline, pointers and both counters.
Save a Journal and join saved entry, archive, session, counter, emotion and events. Activate
a Profile and join ready run, sourceRunId, completion event and active profile. Race repeats
and inject failures before and after each source commit. Roll back incomplete transitions
and recover post-commit work without repeating progress or overwriting a newer activation.
A genuine extraction skip/failure stays visible and leaves the source usable. The actual
nested-claim success for all three is owned by step 13. Add a read-only discrepancy check
for historical inconsistent sources. Run relevant evaluators and through=12.
```

<a id="step-13"></a>

### 13 · Verify real producers through Library review, acceptance and reuse

```text
Execute step 13 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement slice 3 and finish slice 4's
Library assertions. Read structured arrays from featurePayload, retain supported legacy
inputs and summary fallback, and enforce exact per-owner/source/claim retry identity.
Keep new, duplicate, skipped and failed extraction outcomes distinct in producer and UI.

Use three normal producer actions from step 12, each with a distinctive nested claim and
a summary that cannot satisfy keyword fallback. Verify producer metadata, extraction event,
item row, source row, owner and exact published artifact/saved entry/active run ID agree.
Each eligible claim creates one private review item. For each source verify absent in review,
present after explicit acceptance, isolated across agents, exact content reused in next Chat
with a message-linked usage, and abstention after retirement. Test parallel extraction and
failure after insert before metadata: recover original IDs without repeating source actions.
Exercise true no-claim and repository-error cases. Rerun blocked artifacts, sandboxed Arena
and degraded Challenge through the repaired extractor; all yield zero candidates. Run
through=13 and record the three source-to-consumer chains.
```

<a id="step-14"></a>

### 14 · Verify browser readability, keyboard access and Timeline behavior

```text
Execute step 14 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Implement slice 10. Drive real Chromium
at 390, 768 and 1440 CSS pixels in both themes with populated and empty states. Use the
audit's axe checks plus computed contrast, accessible names, keyboard actions and bounds.

Measure text at 4.5:1 normal or 3:1 large, and control/focus boundaries at 3:1. Locate
home, menu, Send and all three Creative inputs by accessible name. Exercise roster menu,
theme persistence, Library dialog Escape/focus return and visible deep-linked active tab.
Select a Timeline event on mobile by keyboard: correct detail in viewport, focus announced,
return to original row and scroll position. Check pagination and Copy ID. Seed many network
events and one local Chat. Verify scoped counts, threads and overview on entry, then Network.
Through the browser open an actual source for Chat, Emotion, Dream, Profile and published
Creative work. Show failed/repaired outcome, model receipt, grounded Library usage and
recent Neural topics with evidence. Preserve desktop detail behavior. Register a compact
browser regression for through=14 and save measurements for the full browser matrix.
```

<a id="step-15"></a>

### 15 · Verify all connected workflows on the finished checkout

```text
Execute step 15 in manual-test-reports/output-quality-2026-12-08/08-coding-agent-prompts.md
under its Working agreement and recovery procedure. Close the technical handoff as one
integrated system. Confirm every earlier row and command against the final code. Add the
cross-workflow regression suite and run through=15 on fresh disposable data. Reopen and
fix any failing owning step, run its downstream tests, then repeat final verification.

Follow one actual source across each seam. Verify selected model → accepted Chat →
current fact/learning/emotion → next Chat/Creative; failed turns have zero assistant effects.
Verify saved Dream and activated Profile → exact prompt and source link → subsequent output.
Verify Creative, Journal and Profile → review → acceptance → use → retirement, with source
IDs, counts and no duplicates. Verify Scenario and simulation degradation → provisional
outcomes → absence of forbidden effects; valid Challenge evidence may change the pair once.
Finish in Chromium by finding the resulting local Timeline event and opening its source.

Run lint, production build, applicable migrations/parity and the five feature evaluators
on the isolated app, serially. Inspect outputs and use the stock installed Qwen for the
eight factual Chat turns, a ready/passed evidence-backed Profile synthesis, and a connected
Dream or Profile consumer smoke on the final code. Keep the live and controlled results
separate. Store the commands, counts, source IDs and remaining failures in the 07 record.
Only close the sequence when all required outcomes have evidence. Send one short final
receipt, or the detailed unresolved blocker after independent recovery.
```
