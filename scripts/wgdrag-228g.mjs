/**
 * scripts/wgdrag-228g.mjs — the WG descriptor-cache drag probe. Boots the
 * demo in WebGPU mode, drags the camera ~40 frames (every frame re-opens
 * the 4 shadow layer targets + the hdr target under the Task-228g cached
 * descriptors), then scans the log for GPU errors / storm pauses and reads
 * the live info. The reuse path on the REAL facade.
 */
import { join, resolve, extname } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const root = resolve(import.meta.dirname, '..')
const port = 8253
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' }
const server = createServer(async (req, res) => {
  const clean = req.url.split('?')[0]
  let path = join(root, decodeURIComponent(clean === '/' ? 'demo/index.html' : clean.slice(1)))
  if (clean.endsWith('/')) path = join(path, 'index.html')
  try { const d = await readFile(path); res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'a' }); res.end(d) }
  catch { res.writeHead(404); res.end() }
})
await new Promise((r) => server.listen(port, r))

const browser = await chromium.launch({
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan'],
})
let fail = false
for (const tech of ['csm', 'vsm', 'pcf', 'basic']) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  try {
    await page.goto(`http://localhost:${port}/demo/shadows/?mode=webgpu&tech=${tech}&taa=0&v=238`, { waitUntil: 'load', timeout: 30000 })
    await page.waitForFunction(() => (document.querySelectorAll('#log-list .rd-entry').length ?? 0) >= 5, undefined, { timeout: 15000 }).catch(() => {})
    await page.waitForTimeout(2000)
    // the drag: every rAF fires a pointermove — every frame re-opens the
    // cached descriptors (the CSM layers + the hdr target)
    await page.evaluate(() => new Promise((resolve) => {
      const canvas = document.querySelector('#canvas')
      const rect = canvas.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      let n = 0
      const fire = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 1, clientX: x, clientY: y, bubbles: true, isPrimary: true,
      }))
      fire('pointerdown', cx, cy)
      const tick = () => {
        fire('pointermove', cx + n * 2.5, cy - Math.sin(n / 6) * 20)
        if (++n >= 40) { fire('pointerup', cx, cy); resolve(0); return }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }))
    await page.waitForTimeout(1200)
    const entries = await page.evaluate(() => Array.from(document.querySelectorAll('#log-list .rd-entry')).map((li) => ({
      level: li.querySelector('.rd-level')?.textContent ?? '',
      msg: li.querySelector('.rd-msg')?.textContent ?? '',
    })))
    const booted = entries.some((e) => /Booting: WebGPU/.test(e.msg))
    const gpuErrors = entries.filter((e) => e.level === 'error' && /^GPU:/.test(e.msg.trim()))
    const pauses = entries.filter((e) => /storm pause|rendering stopped/.test(e.msg))
    const frames = entries.filter((e) => /info: frame (\d+)/.test(e.msg)).map((e) => /frame (\d+)/.exec(e.msg)?.[1])
    const bad = !booted || gpuErrors.length > 0 || pauses.length > 0 || pageErrors.length > 0
    if (bad) fail = true
    console.log(`[wgdrag/${tech}] booted=${booted} gpuErrors=${gpuErrors.length} stormPauses=${pauses.length} frameSpan=${frames[0]}..${frames[frames.length - 1]} pageErrors=${pageErrors.length} ${bad ? 'FAIL' : 'PASS'}`)
    if (gpuErrors.length > 0) console.log('   sample:', gpuErrors[0].msg.slice(0, 200))
    if (pageErrors.length > 0) console.log('   pageerror:', pageErrors[0].slice(0, 200))
  } catch (e) {
    fail = true
    console.log(`[wgdrag/${tech}] FATAL ${String(e).slice(0, 160)}`)
  }
  await page.close()
}
await browser.close()
server.close()
console.log(fail ? 'WGDRAG: FAIL' : 'WGDRAG: PASS')
