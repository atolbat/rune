/**
 * scripts/ref-shot-228.mjs — the reference shot: the LIVE three.js example
 * (webgl_shadowmap_csm) in the same headless browser, same viewport — the
 * acceptance baseline for the rune port.
 */
import { chromium } from 'playwright'

const browser = await chromium.launch({
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--ignore-gpu-blocklist'],
})
const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
page.on('pageerror', (e) => console.log('pageerror:', e.message))
try {
  await page.goto('https://threejs.org/examples/webgl_shadowmap_csm.html', { waitUntil: 'load', timeout: 45000 })
  await page.waitForTimeout(6000)
  await page.screenshot({ path: '/home/z/my-project/out-228-webgl2/reference-threejs-csm.png' })
  console.log('reference shot saved')
} catch (e) {
  console.log('reference load failed:', String(e).slice(0, 300))
}
await browser.close()
