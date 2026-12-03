/**
 * scripts/verify-228d.mjs — the Task-228d verification: boot the
 * demo/shadows WG leg per tech on the LOCAL (patched) dist and read the
 * demo's own log panel DOM (#log-list — the same stream the field log
 * ships). PASS = zero GPU/storm entries per tech.
 *
 * Honest scope note: the container's Chromium (Playwright 1.57) does not
 * enforce the viewDimension rule the phone's Chrome 156 enforces — the
 * pre-fix build boots clean HERE while it storms on the device. The
 * descriptor-level regression test (packages/webgpu/tests/
 * arrayBindGroupLayout.test.ts) is the gate for that class; this script is
 * the boot/render smoke for the WG leg.
 */
import { join, resolve, extname } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const root = resolve(import.meta.dirname, '..')
const port = 8242
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' }
const server = createServer(async (req, res) => {
  const url = req.url.split('?')[0]
  let path = join(root, decodeURIComponent(url === '/' ? 'demo/index.html' : url.slice(1)))
  if (url.endsWith('/')) path = join(path, 'index.html')
  try {
    const data = await readFile(path)
    res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' })
    res.end(data)
  } catch {
    res.writeHead(404)
    res.end('nope')
  }
})
await new Promise((r) => server.listen(port, r))

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--enable-unsafe-swiftshader'],
})

let fail = false
for (const tech of ['basic', 'pcf', 'vsm', 'csm']) {
  const page = await browser.newPage({ viewport: { width: 360, height: 664 } })
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  const url = `http://localhost:${port}/demo/shadows/?mode=webgpu&tech=${tech}&taa=${tech === 'csm' ? '1' : '0'}`
  await page.goto(url, { waitUntil: 'load', timeout: 30000 })
  await page.waitForFunction(() => (document.querySelectorAll('#log-list .rd-entry').length ?? 0) >= 5, undefined, { timeout: 15000 }).catch(() => {})
  await page.waitForTimeout(2500)
  const entries = await page.evaluate(() => Array.from(document.querySelectorAll('#log-list .rd-entry')).map((li) => ({
    level: li.querySelector('.rd-level')?.textContent ?? '',
    msg: li.querySelector('.rd-msg')?.textContent ?? '',
  })))
  const booted = entries.some((e) => /Booting: WebGPU/.test(e.msg))
  const gpuErrors = entries.filter((e) => e.level === 'error' && /^GPU:/.test(e.msg.trim()))
  const pauses = entries.filter((e) => /storm pause|rendering stopped/.test(e.msg))
  const frames = entries.filter((e) => /info: frame \d+/.test(e.msg)).length
  const bad = !booted || gpuErrors.length > 0 || pauses.length > 0 || pageErrors.length > 0
  if (bad) fail = true
  console.log(`[wg/${tech}] booted=${booted} gpuErrors=${gpuErrors.length} stormPauses=${pauses.length} frames=${frames} pageErrors=${pageErrors.length} ${bad ? 'FAIL' : 'PASS'}`)
  if (gpuErrors.length > 0) console.log('   sample:', gpuErrors[0].msg.slice(0, 180))
  await page.close()
}
server.close()
console.log(fail ? 'VERIFY-228D: FAIL' : 'VERIFY-228D: PASS')
process.exit(fail ? 1 : 0)
