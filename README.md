# AGENT-PLAYGROUND

`AGENT-PLAYGROUND` is an inspectable AI agent platform built with Next.js, React, TypeScript, PostgreSQL, Drizzle, and LLM-backed workflows.

The app centers on agents with persistent identity, emotional state, memory, relationships, mentorship, creativity, Challenge Lab capability and relationship trials, and multi-agent simulation features.

## Quick Start

```bash
npm install
npm run dev
```

Create `.env.local` from `.env.example` before running the app. Runtime now uses `DATABASE_URL` and `PERSISTENCE_MODE`; Firestore admin credentials are only needed for export and backfill scripts.
`npm run dev` starts local PostgreSQL when needed, applies migrations, and starts Next.js. Press Ctrl+C once to stop the session. The terminal reports when the app workers and any database started by this run have exited. A database that was already running stays available.

For local Dream and Profile calls, set `OLLAMA_CONTEXT_LENGTH=8192` in the app environment if the runner supports it. The default request window is 4096. See [local setup](docs/getting-started.md).

## Core Commands

```bash
npm run dev
npm run lint
npm run build
npm run db:migrate
npm run db:export-firestore -- --out=./tmp/firestore-export.json
npm run db:backfill -- --input=./tmp/firestore-export.json --dry-run
npm run db:verify-parity -- --input=./tmp/firestore-export.json
npm run db:reset -- --confirm-reset
```

The default local setup uses `LOCAL_PG_DATA_DIR`, `LOCAL_PG_LOG_FILE`, and `LOCAL_PG_SOCKET_DIR` so PostgreSQL only runs while `npm run dev` is active. Keep those paths outside the repo so Next.js does not scan PostgreSQL socket files. If you prefer managing PostgreSQL via OS commands, set `LOCAL_PG_START_CMD` and `LOCAL_PG_STOP_CMD` instead.

Creative Studio validation now has a dedicated local benchmark:

```bash
npm run creative:evaluate
npm run profile:evaluate
```

It runs fixed Creative Studio briefs against `Nova Forge`, leaves at least one published artifact in the DB, and prints a compact quality summary for manual review.
The profile benchmark seeds targeted chat turns for `Nova Forge`, runs a full profile analysis session, and prints the resulting profile quality report.

## Persistence Modes

- `firestore`: legacy runtime, Firestore only.
- `dual-write-firestore-read`: Firestore is primary for reads and writes; PostgreSQL mirrors writes.
- `dual-write-postgres-read`: PostgreSQL is primary for reads and writes; Firestore mirrors writes.
- `postgres`: PostgreSQL only.

## Documentation

The documentation set is in [`docs/`](./docs/README.md).

- [Documentation Home](./docs/README.md)
- [Architecture](./docs/architecture/README.md)
- [Workflows](./docs/workflows/README.md)
- [API Reference](./docs/api/README.md)
- [Data Model](./docs/data-model/README.md)
- [Feature Index](./docs/features/README.md)
- [Workspace Section Manuals](./docs/workspace-sections/README.md): implementation-grounded manuals for Overview, Chat, Memory, Emotions, Neural Activity, Timeline, Relationships, Learning, Scenarios, Creative, Dreams, Journal, Profile, Challenges, Knowledge Graph, Knowledge Library, Collective Intelligence, Mentorship, and Arena.
- [Getting Started](./docs/getting-started.md)
- [Development](./docs/development.md)
- [Database Schema](./docs/database/postgresql-schema.md)
- [Firestore to PostgreSQL Mapping](./docs/database/firestore-to-postgres-mapping.md)
- [Cutover Runbook](./docs/database/cutover-runbook.md)

## Main Routes

- `/`
- `/dashboard`
- `/agents`
- `/agents/new`
- `/agents/[id]`
- `/simulation`

## Stack

- Next.js 15
- React 19
- TypeScript
- Tailwind CSS v4
- PostgreSQL
- Drizzle ORM
- Firebase Firestore and Firebase Admin for migration tooling
- Zustand
- LangChain
- Google Gemini
- Groq
- Ollama
