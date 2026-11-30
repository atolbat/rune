/**
 * scripts/live-shot-228.mjs — the deployed-page check: open the LIVE
 * atolbat.github.io demo (the URL the user opens), verify zero page errors
 * and shoot the canvas.
 */
import { chromium } from 'playwright'

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage({ viewport: { width: 900, height: 600 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
try {
  await page.goto('https://atolbat.github.io/rune/demo/shadows/?mode=webgl2&tech=csm&v=234', { waitUntil: 'load', timeout: 45000 })
  await page.waitForTimeout(5000)
  const probe = await page.evaluate(() => JSON.stringify(window.__runeProbe ?? null))
  await page.locator('#canvas').screenshot({ path: '/home/z/my-project/out-228-drag/live-csm.png', timeout: 15000 })
  console.log('probe:', probe.slice(0, 220))
  console.log('errors:', errors.length ? errors.slice(0, 3) : 0)
} catch (e) {
  console.log('live check failed:', String(e).slice(0, 200))
}
await browser.close()
