# Getting Started

## Prerequisites

- Node.js 20+
- PostgreSQL 15+
- Firebase project access only if you need export or parity checks against existing Firestore data
- One configured LLM provider for generation-heavy features

## Environment

Create `.env.local` from `.env.example`.

Runtime variables:

- `DATABASE_URL`
- `PERSISTENCE_MODE`
- `GOOGLE_AI_API_KEY` or `GROQ_API_KEY` or `OLLAMA_BASE_URL`

Dream and Profile use the optional server variable `OLLAMA_CONTEXT_LENGTH` for both admission and Ollama's `num_ctx`. Choose a value supported by the installed model and available memory. The default is 4096 tokens. The stock Qwen replay uses 8192. A larger window does not remove the per-call deadline.

Migration-only variables:

- `FIREBASE_SERVICE_ACCOUNT_JSON`, or
- `FIREBASE_ADMIN_PROJECT_ID`
- `FIREBASE_ADMIN_CLIENT_EMAIL`
- `FIREBASE_ADMIN_PRIVATE_KEY`

## Local Boot

```bash
npm install
npm run dev
```

`npm run dev` checks the database in `DATABASE_URL`, applies migrations, and starts Next.js. For a local address that refuses the connection, the launcher can initialize a PostgreSQL data directory and start the server. The managed setup requires `initdb` and `postgres` on your PATH.

Recommended `.env.local` values:

```bash
DATABASE_URL=postgresql://agent_playground:devpassword@127.0.0.1:5433/agent_playground
LOCAL_PG_DATA_DIR=~/.agent-playground/postgres/data
LOCAL_PG_LOG_FILE=~/.agent-playground/postgres/postgres.log
LOCAL_PG_SOCKET_DIR=~/.agent-playground/postgres/socket
```

Press Ctrl+C once during startup or while Next.js is serving. The launcher stops its workers and waits for its PostgreSQL server to finish shutting down. Data in `LOCAL_PG_DATA_DIR` persists across restarts. An already-running database or a remote database stays under its existing owner's control.

For a development database managed by an OS service, configure both `LOCAL_PG_START_CMD` and `LOCAL_PG_STOP_CMD`. Use commands that return when the requested service action finishes. The stop command runs only when the launcher attempted the paired start command.

## Recommended Migration Sequence

```bash
npm run db:migrate
npm run db:export-firestore -- --out=./tmp/firestore-export.json
npm run db:backfill -- --input=./tmp/firestore-export.json --dry-run
npm run db:backfill -- --input=./tmp/firestore-export.json
npm run db:verify-parity -- --input=./tmp/firestore-export.json
```

## Persistence Modes

- `firestore`: legacy mode. Use only before the backfill starts.
- `dual-write-firestore-read`: first deployment after schema creation and import.
- `dual-write-postgres-read`: read cutover while Firestore still mirrors writes.
- `postgres`: final mode after parity and regression checks are clean.
