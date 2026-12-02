/**
 * scripts/bench-228.mjs — the frame-time bench for demo/shadows: boots the
 * demo headless (SwiftShader GL2), measures 120 consecutive rAF deltas
 * after the boot settles, reports mean/median/p95. Run per tech; the same
 * container before/after an optimization makes the deltas comparable.
 *
 * Usage: bun scripts/bench-228.mjs [--techs csm,pcf,vsm,basic] [--mode webgl2]
 */
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const port = 8243
const args = process.argv.slice(2)
const argOf = (name, def) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : def
}
const mode = argOf('mode', 'webgl2')
const techs = argOf('techs', 'csm,pcf,vsm,basic').split(',')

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
  args: mode === 'webgpu'
    ? ['--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--enable-unsafe-swiftshader', '--use-gl=angle']
    : ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
})

const results = []
for (const tech of techs) {
  for (let run = 0; run < 2; run++) {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } })
    const url = `http://localhost:${port}/demo/shadows/?mode=${mode}&tech=${tech}&taa=0&v=233`
    await page.goto(url, { waitUntil: 'load', timeout: 30000 })
    await page.waitForTimeout(1800)
    const stats = await page.evaluate(() => new Promise((done) => {
      const deltas = []
      let last = performance.now()
      let n = 0
      const tick = (t) => {
        deltas.push(t - last)
        last = t
        if (++n >= 120) {
          const s = [...deltas].sort((a, b) => a - b)
          const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length
          done({ mean, median: s[60], p95: s[114], fps: 1000 / mean })
        } else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }))
    const key = run === 0 ? tech : `${tech}#2`
    results.push({ tech: key, ...stats })
    console.log(`[${mode}/${key}] mean=${stats.mean.toFixed(2)}ms median=${stats.median.toFixed(2)}ms p95=${stats.p95.toFixed(2)}ms → ${stats.fps.toFixed(1)} fps`)
    await page.close()
  }
}
await browser.close()
server.close()
await Bun.write(resolve(root, `../out-228-bench-${mode}.json`), JSON.stringify(results, null, 2))
console.log('done')
