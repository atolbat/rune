/**
 * scripts/profile-228f.mjs — the ACTIVE-frame profiler for demo/shadows.
 * Boots per tech, samples window.__runeInfo EVERY frame through three
 * phases: idle (the 228e total skip) → drag (every frame active: a
 * pointermove per rAF ticks the orbit) → after (idle again). Reports the
 * per-phase mean cpuMs, the active drawCalls and the gpuMs presence.
 * The tech deltas attribute the active-frame cost to the shadow chain
 * (csm = 4 shadow rasters, vsm = 2 blur passes, pcf/basic = 1 raster);
 * the q=low run shows the raster's pixel scaling.
 *
 * Usage: bun scripts/profile-228f.mjs [--mode webgl2] [--techs csm,vsm,pcf,basic] [--q low]
 */
import { join, resolve, extname } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const root = resolve(import.meta.dirname, '..')
const port = 8249
const args = process.argv.slice(2)
const argOf = (name, def) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const mode = argOf('mode', 'webgl2')
const techs = argOf('techs', 'csm,vsm,pcf,basic').split(',')
const q = argOf('q', '')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' }
const server = createServer(async (req, res) => {
  const clean = req.url.split('?')[0]
  let path = join(root, decodeURIComponent(clean === '/' ? 'demo/index.html' : clean.slice(1)))
  if (clean.endsWith('/')) path = join(path, 'index.html')
  try {
    const data = await readFile(path)
    res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' })
    res.end(data)
  } catch { res.writeHead(404); res.end() }
})
await new Promise((r) => server.listen(port, r))

const browser = await chromium.launch({
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
})

const IDLE = 45
const DRAG = 60
const AFTER = 30

for (const tech of techs) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const qPart = q ? `&q=${q}` : ''
  const url = `http://localhost:${port}/demo/shadows/?mode=${mode}&tech=${tech}&taa=0${qPart}&v=236`
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 30000 })
    await page.waitForTimeout(2400)
    const samples = await page.evaluate((limits) => new Promise((resolve) => {
      const canvas = document.querySelector('#canvas')
      const rect = canvas.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      const out = { idle: [], drag: [], after: [] }
      let phase = 'idle'
      let n = 0
      const fire = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 1, clientX: x, clientY: y, bubbles: true, isPrimary: true,
      }))
      let lastTs = 0
      const tick = (ts) => {
        const dt = lastTs === 0 ? 0 : ts - lastTs
        lastTs = ts
        const st = window.__runeInfo()
        const s = { cpu: st.cpuMs, gpu: st.gpuMs, draws: st.drawCalls, dt }
        if (phase === 'idle') {
          out.idle.push(s)
          if (++n >= limits.IDLE) { phase = 'drag'; n = 0; fire('pointerdown', cx, cy) }
        } else if (phase === 'drag') {
          fire('pointermove', cx + n * 2.5, cy - Math.sin(n / 7) * 24)
          out.drag.push(s)
          if (++n >= limits.DRAG) { phase = 'after'; n = 0; fire('pointerup', cx, cy) }
        } else {
          out.after.push(s)
          if (++n >= limits.AFTER) { resolve(out); return }
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }), { IDLE, DRAG, AFTER })
    const mean = (arr, pick) => arr.reduce((a, s) => a + pick(s), 0) / Math.max(1, arr.length)
    const gpuNull = samples.drag.every((s) => s.gpu === null)
    const report = {
      tech,
      idleCpu: +mean(samples.idle, (s) => s.cpu).toFixed(2),
      dragCpu: +mean(samples.drag, (s) => s.cpu).toFixed(2),
      afterCpu: +mean(samples.after, (s) => s.cpu).toFixed(2),
      dragDt: +mean(samples.drag.slice(1), (s) => s.dt).toFixed(1),
      idleDt: +mean(samples.idle.slice(1), (s) => s.dt).toFixed(1),
      dragDraws: samples.drag[10]?.draws,
      dragFrameSpan: [samples.drag[0]?.frame, samples.drag[samples.drag.length - 1]?.frame],
      gpuNull,
      errors: errors.length,
    }
    console.log(`${mode}/${tech}${qPart}: idleCpu=${report.idleCpu}ms dragCpu=${report.dragCpu}ms afterCpu=${report.afterCpu}ms dragDt=${report.dragDt}ms idleDt=${report.idleDt}ms draws=${report.dragDraws} gpuTimer=${gpuNull ? 'absent' : 'present'} errors=${errors.length}`)
  } catch (e) {
    console.log(`[${mode}/${tech}] FATAL ${e}`)
  }
  await page.close()
}
await browser.close()
server.close()
console.log('done')
