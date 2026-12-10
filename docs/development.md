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
