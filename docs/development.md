# Development Guide

## Commands

```bash
npm run lint
npm run build
npm run dream:evaluate
npm run dream:cutover -- --confirm-cutover
npm run db:migrate
npm run db:export-firestore -- --out=./tmp/firestore-export.json
npm run db:backfill -- --input=./tmp/firestore-export.json --dry-run
npm run db:verify-parity -- --input=./tmp/firestore-export.json
```

## Development server shutdown

One Ctrl+C interrupts `npm run dev` during database initialization, migrations, or a running Next.js session. The terminal logs the launcher PID, each job's PID, database ownership, and shutdown results. A managed PostgreSQL server writes its own diagnostics to `LOCAL_PG_LOG_FILE`.

On Linux, the launcher terminates the app or migration process group, gives it five seconds to exit, and force-stops a group that stays alive. It also checks for detached workers in the project directory carrying this run's identifier. Then it requests a fast PostgreSQL shutdown and waits up to 30 seconds for the owned server. For paired OS-service commands, it checks that the configured database endpoint closed. A failed shutdown reports the affected component and returns an error.

The Linux regression suite runs the real npm entry point in a pseudo-terminal, serves a page, and uses a disposable database on a separate port. It requires the project dependencies, PostgreSQL binaries and the util-linux `script` command.

```bash
node --test scripts/dev-with-db.test.mjs
```

## Output-quality regression suites

```bash
npm run quality:verify-fixes -- --through=1
```

The command runs registered suites from Step 01 through the requested step in order. Its output counts attempted, evaluated, skipped, passed, and failed cases per step. A missing suite, zero evaluated cases, a skipped or todo case, or a failed assertion produces a nonzero exit. Register each new suite in `scripts/quality/verify-fixes.mjs` as its step lands.

Step 01 runs with Node.js and npm using the checked-in synthetic audit bundles. It checks detection of the historical Chat failures, a clean reply, and the historical artifact coverage gap. The handoff records the fixture results and the original audit evidence. [Step 01 verification](../manual-test-reports/output-quality-2026-12-08/07-implementation-handoff.md#step-01-verification)

`npm run quality:verify-fixes -- --through=2` adds the HTTP model-selection suite. It uses installed npm dependencies, local PostgreSQL binaries, a disposable cluster, and loopback provider fixtures. Run it as a non-root user with `initdb` and `postgres` available through `pg_config` or on PATH. [Step 02 verification](../manual-test-reports/output-quality-2026-12-08/07-implementation-handoff.md#step-02-verification)

`npm run quality:verify-fixes -- --through=3` adds Chat admission, retry, and transaction recovery. It reads back the disposable PostgreSQL state and drives the Chat, Creative, Timeline, and compatibility SSE routes. [Step 03 verification](../manual-test-reports/output-quality-2026-12-08/07-implementation-handoff.md#step-03-verification)

`npm run quality:verify-fixes -- --through=4` adds the scoped Memory regressions. It uses the original stock prompts and checks PostgreSQL records, recall, and the exact Chat, tool, and repair provider inputs. Run `node scripts/quality/run-stock-memory-chat.mjs` separately for serial inference with the installed audited Qwen tag. The live runner writes its captures under `tmp/output-quality-fixes/`. [Step 04 verification](../manual-test-reports/output-quality-2026-12-08/07-implementation-handoff.md#step-04-verification)

`npm run quality:verify-fixes -- --through=5` adds the Library lifecycle regressions. Run `node scripts/quality/run-stock-library-chat.mjs` separately to capture the live supported answer and the same owner's abstention after retirement. [Step 05 verification](../manual-test-reports/output-quality-2026-12-08/07-implementation-handoff.md#step-05-verification)

## Persistence Rules

- Add new persisted features through repositories and services first.
- Keep Firestore fallback code limited to migration-era compatibility paths.
- Preserve stable API contracts while storage changes behind the route.
- Record mirror failures in `migration_outbox`; do not ignore them.

## Adding A New Feature

1. Add or extend the table in `src/lib/db/schema.ts` and the baseline SQL migration.
2. Add or extend a repository in `src/lib/repositories`.
3. Update the service layer.
4. Update routes and any affected stores.
5. Add or update the matching feature doc in `docs/features/`.

## Verification

- Run `npm run lint`.
- Run `npm run build` for non-trivial changes.
- Run `npm run dream:evaluate` when Dream Workspace prompts, quality heuristics, or behavior tinting change.
- If the change affects persistence, run `npm run db:verify-parity` against a representative export.

### Dream and Profile recovery

`npm run quality:verify-fixes -- --through=6` adds isolated HTTP and PostgreSQL tests with a stub Ollama server. Run `node scripts/quality/run-stock-attempts.mjs profile` and then `node scripts/quality/run-stock-attempts.mjs dream` separately for the installed Qwen 3.5 9B IQ4_XS model. Each starts a temporary app and database, sets the evaluator URL, model and provider, and verifies detail and workspace readback. Allow time for the ten interview turns and seven Dream cases. Wait for cleanup before lint or build because the temporary app lives under `tmp/`.

`npm run quality:verify-fixes -- --through=7` adds the Rowan and Dana producer-to-consumer replays. Run `node scripts/quality/check-guidance-browser.mjs` for the historical inspectors and `node scripts/quality/run-stock-guidance.mjs` for live Chat and Creative against controlled producers. Run `node scripts/quality/run-stock-attempts.mjs profile --guidance` and `node scripts/quality/run-stock-attempts.mjs dream --guidance` separately for live producers and consumers. Use `node scripts/quality/run-stock-attempts.mjs creative` for the isolated Creative evaluator.
