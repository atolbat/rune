/**
 * scripts/shots-228.mjs — the Task 228 verification harness (the three.js
 * port). Serves demo/ and walks the shadows demo over the tech ladder on
 * BOTH backends: per config it boots, waits for the pipeline to settle,
 * screenshots the canvas, and reports the demo log's errors. The WG leg in
 * this container runs SwiftShader-free (the WG device compiles; the canvas
 * may stay dark — the GL leg gates the pixels, the WG leg gates the
 * compile/errors).
 *
 * Usage: bun scripts/shots-228.mjs [--mode webgl2|webgpu] [--techs csm,pcf,...] [--out dir]
 */
import { join, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'

const root = resolve(import.meta.dirname, '..')
const port = 8128
const args = process.argv.slice(2)
const argOf = (name, def) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const mode = argOf('mode', 'webgl2')
const techs = argOf('techs', 'csm,pcf,vsm,basic').split(',')
const taa = args.includes('--taa') ? '1' : '0'
const outDir = resolve(root, argOf('out', `../out-228-${mode}`))
mkdirSync(outDir, { recursive: true })

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
}

const server = Bun.serve({
  port,
  async fetch(request) {
    const url = new URL(request.url)
    let pathname = decodeURIComponent(url.pathname)
    if (pathname === '/') pathname = '/demo/'
    if (pathname.endsWith('/')) pathname += 'index.html'
    const file = Bun.file(join(root, pathname))
    if (!(await file.exists())) return new Response('not found', { status: 404 })
    return new Response(file, { headers: { 'content-type': MIME[pathname.slice(pathname.lastIndexOf('.'))] ?? 'application/octet-stream' } })
  },
})

const browser = await chromium.launch({
  args: [
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--enable-unsafe-webgpu',
    '--use-angle=swiftshader',
    '--enable-features=Vulkan',
    '--enable-unsafe-swiftshader',
    mode === 'webgl2' ? '--use-gl=swiftshader' : '--use-gl=angle',
  ],
})

const results = []
for (const tech of techs) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`)
  })
  const url = `http://localhost:${port}/demo/shadows/?mode=${mode}&tech=${tech}&taa=${taa}&v=233`
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 30000 })
    await page.waitForTimeout(2500)
    const badge = await page.evaluate(() => {
      const b = document.querySelector('.badge, [class*=badge]')
      const log = [...document.querySelectorAll('[class*=log] div, [class*=log] span, pre, li')].map((n) => n.textContent).filter(Boolean)
      return { badge: b ? b.textContent : null, probe: window.__runeProbe ?? null, logTail: log.slice(-14).join(' | ') }
    })
    const canvas = page.locator('#canvas')
    const shotPath = join(outDir, `${mode}-${tech}.png`)
    try {
      await canvas.screenshot({ path: shotPath, timeout: 10000 })
    } catch {
      await page.screenshot({ path: shotPath, timeout: 10000 })
    }
    // the alive check: two frames differ
    const s1 = await canvas.screenshot().catch(() => null)
    await page.waitForTimeout(400)
    const s2 = await canvas.screenshot().catch(() => null)
    let alive = null
    if (s1 && s2) {
      const a = PNG.sync.read(s1)
      const b = PNG.sync.read(s2)
      let diff = 0
      for (let i = 0; i < a.data.length; i += 4) {
        if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 12) diff++
      }
      alive = { diffPixels: diff, total: a.width * a.height }
    }
    // the shadow pixels: the fraction of the canvas darker than the floor's
    // lit tone (the shadows exist and are readable)
    let shadowStats = null
    try {
      const buf = await page.evaluate(async () => {
        const c = document.querySelector('#canvas')
        const gl2 = c.getContext('webgl2') || null
        return null // the canvas is backend-owned; use the screenshot instead
      })
      void buf
      const png = PNG.sync.read(await (async () => require('node:fs').promises.readFile(join(outDir, `${mode}-${tech}.png`)))())
      let dark = 0
      let mid = 0
      let total = 0
      for (let y = 0; y < png.height; y += 2) {
        for (let x = 0; x < png.width; x += 2) {
          const i = (y * png.width + x) * 4
          const lum = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2]
          total++
          if (lum < 40) dark++
          if (lum >= 40 && lum < 110) mid++
        }
      }
      shadowStats = { darkFrac: +(dark / total).toFixed(3), midFrac: +(mid / total).toFixed(3) }
    } catch { /* the readback may be blocked — the screenshot stays the gate */ }
    results.push({ tech, mode, badge: badge.badge, probe: badge.probe, alive, shadowStats, errors: errors.slice(0, 6), logTail: badge.logTail })
    console.log(`[${mode}/${tech}] alive=${JSON.stringify(alive)} stats=${JSON.stringify(shadowStats)} errors=${errors.length}`)
    if (errors.length) console.log(`  errors: ${errors.slice(0, 4).join(' || ')}`)
    if (badge.logTail) console.log(`  log: ${badge.logTail.slice(0, 500)}`)
  } catch (e) {
    results.push({ tech, mode, fatal: String(e), errors: errors.slice(0, 6) })
    console.log(`[${mode}/${tech}] FATAL ${e}`)
  }
  await page.close()
}
await browser.close()
server.stop(true)
await Bun.write(join(outDir, 'results.json'), JSON.stringify(results, null, 2))
console.log(`done → ${outDir}`)
