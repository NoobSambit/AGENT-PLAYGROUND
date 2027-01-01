import { run } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const suites = new Map([
  [1, './suites/01-audit-replay.test.mjs'],
  [2, './suites/02-runtime.test.mjs'],
  [3, './suites/03-chat-admission.test.mjs'],
  [4, './suites/04-scoped-memory.test.mjs'],
  [5, './suites/05-library-lifecycle.test.mjs'],
  [6, './suites/06-attempts.test.mjs'],
  [7, './suites/07-guidance.test.mjs'],
  [8, './suites/08-grounding.test.mjs'],
])

async function runSuite(label, file) {
  let passed = 0
  let failed = 0
  let skipped = 0
  let suiteFailed = false

  for await (const { type, data } of run({ files: [file] })) {
    if (type === 'test:stdout') process.stdout.write(data.message)
    if (type === 'test:stderr') process.stderr.write(data.message)
    // Node 20.0 emits suite output as diagnostics.
    if (type === 'test:diagnostic' && (data.file === file || data.entryFile === file)) {
      console.log(data.message)
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue

    // An empty module can emit a passing result for the file itself.
    const isCase = data.name !== file && data.details?.type !== 'suite'
    if (data.skip || data.todo) {
      skipped += 1
      console.error(`${label} skipped "${data.name}": ${data.skip || data.todo}`)
    } else if (type === 'test:fail') {
      suiteFailed = true
      if (isCase) failed += 1
      const error = data.details?.error?.cause ?? data.details?.error
      console.error(`${label} failed "${data.name}": ${error?.stack ?? error}`)
    } else if (isCase) {
      passed += 1
    }
  }

  const evaluated = passed + failed
  console.log(`${label}: attempted=${evaluated + skipped} evaluated=${evaluated} skipped=${skipped} passed=${passed} failed=${failed}`)
  if (evaluated === 0) console.error(`${label} has zero evaluated cases.`)
  return evaluated > 0 && skipped === 0 && !suiteFailed
}

async function main() {
  const { values } = parseArgs({ options: { through: { type: 'string' } } })
  const through = Number(values.through)
  if (!/^[1-9]\d*$/.test(values.through ?? '') || !Number.isSafeInteger(through)) {
    throw new Error('Specify a positive integer with --through=N.')
  }

  for (let step = 1; step <= through; step += 1) {
    const label = `Step ${String(step).padStart(2, '0')}`
    const suite = suites.get(step)
    if (!suite) throw new Error(`${label} has no registered suite (attempted=0 evaluated=0 skipped=0).`)
    const file = fileURLToPath(new URL(suite, import.meta.url))
    if (!await runSuite(label, file)) process.exitCode = 1
  }
}

main().catch((error) => {
  console.error('[quality:verify-fixes]', error.message)
  process.exitCode = 1
})
