import { AsyncLocalStorage } from 'node:async_hooks'
import { Pool } from 'pg'
import { sql } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { schema } from './schema'

declare global {
  var __agentPlaygroundPgPool: Pool | undefined
  var __agentPlaygroundPgDb: NodePgDatabase<typeof schema> | undefined
}

type Database = NodePgDatabase<typeof schema>
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
const transactionScope = new AsyncLocalStorage<{
  database: Transaction
  afterCommit: Array<() => Promise<void>>
}>()

function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim()
  if (!url) {
    throw new Error('DATABASE_URL is required for PostgreSQL persistence')
  }

  return url
}

export function isPostgresConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim())
}

export function getPgPool(): Pool {
  if (!global.__agentPlaygroundPgPool) {
    global.__agentPlaygroundPgPool = new Pool({
      connectionString: getDatabaseUrl(),
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    })
  }

  return global.__agentPlaygroundPgPool
}

export function getDb(): NodePgDatabase<typeof schema> {
  const scope = transactionScope.getStore()
  if (scope) return scope.database

  if (!global.__agentPlaygroundPgDb) {
    global.__agentPlaygroundPgDb = drizzle(getPgPool(), { schema })
  }

  return global.__agentPlaygroundPgDb
}

export async function withPostgresTransaction<T>(operation: () => Promise<T>): Promise<T> {
  if (transactionScope.getStore()) return operation()

  const afterCommit: Array<() => Promise<void>> = []
  const result = await getDb().transaction(async (database) => {
    const value = await transactionScope.run({ database, afterCommit }, operation)
    // Repository compatibility helpers can swallow a statement error. Check
    // the transaction before treating its commit as successful.
    await database.execute(sql`SELECT 1`)
    return value
  })
  for (const write of afterCommit) await write()
  return result
}

export function deferUntilPostgresCommit(write: () => Promise<void>): boolean {
  const scope = transactionScope.getStore()
  if (!scope) return false
  scope.afterCommit.push(write)
  return true
}

export async function closeDb(): Promise<void> {
  if (global.__agentPlaygroundPgPool) {
    await global.__agentPlaygroundPgPool.end()
    global.__agentPlaygroundPgPool = undefined
    global.__agentPlaygroundPgDb = undefined
  }
}
