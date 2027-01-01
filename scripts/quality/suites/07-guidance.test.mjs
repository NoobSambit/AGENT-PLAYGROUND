import { after, before, test } from 'node:test'
import { guidanceFixture, rowan, dana, historical } from '../fixtures/guidance.mjs'

let fixture
const cleanup = []
before(async () => { fixture = await guidanceFixture(fn => cleanup.push(fn)) })
after(async () => { for (const close of cleanup.reverse()) await close() })

test('Rowan saved impression, unranked directive, retry and expiry', async () => { fixture.forceRevision(); await rowan(fixture) })
test('Dana activation, failed retry and historical consumer links', async () => { await dana(fixture) })
test('Source-only Chat omits active guidance and historical Dream cards follow revision limits', async () => { await historical(fixture) })
