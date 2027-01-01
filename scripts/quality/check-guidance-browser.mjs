import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { guidanceFixture, rowan, dana } from './fixtures/guidance.mjs'

const cleanup = []
try {
  const fixture = await guidanceFixture(fn => cleanup.push(fn))
  const cases = [await rowan(fixture), await dana(fixture)]
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  cleanup.push(() => browser.close())
  for (const [width, height, colorScheme] of [[1440, 1000, 'dark'], [390, 844, 'light']]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme })
    page.setDefaultTimeout(45000)
    for (const { id, dream, run } of cases) {
      for (const tab of ['chat', 'creative']) {
        await page.goto(fixture.app.baseUrl + '/agents/' + id + '?tab=' + tab)
        if (tab === 'creative') await page.getByRole('button', { name: /poem.*ready/i }).nth(dream ? 1 : 0).click()
        if (tab === 'chat' && dream) await page.getByRole('button', { name: 'Inspect turn', exact: true }).last().click()
        const summary = page.getByText('Inspect supplied guidance', { exact: true })
        await summary.press('Enter')
        const source = page.getByRole('button', { name: 'Open ' + (dream ? 'Saved Dream' : 'Profile run') + ' · ' + (dream || run) }).first()
        await source.focus()
        assert.ok(await source.evaluate(el => el === document.activeElement))
        await source.press('Enter')
        await page.getByRole('status').filter({ hasText: dream ? 'The Cobalt Pause' : 'photographed failure' }).first().waitFor()
        const sizes = await source.evaluate(el => [el.clientWidth, el.scrollWidth, document.documentElement.scrollWidth])
        console.log(tab, width, height, colorScheme, dream || run, sizes)
        assert.ok(sizes[0] > 0 && sizes[1] <= sizes[0] + 1 && sizes[2] <= width)
      }
    }
    await page.close()
  }
} finally {
  for (const close of cleanup.reverse()) await close()
}
