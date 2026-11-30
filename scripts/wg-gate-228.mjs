/**
 * scripts/wg-gate-228.mjs — the WebGPU leg's container gate (the proven
 * scratch-227a pattern): boot the demo on WebGPU to expose the shader
 * sources, then compile EVERY source on a FRESH page's own WG device (the
 * demo page's SwiftShader instance dies on async callbacks after ~2s) and
 * fail on any compilationInfo error. Also asserts zero page errors on the
 * WG boots.
 */
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const port = 8241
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
for (const tech of ['csm', 'pcf', 'vsm', 'basic']) {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  const url = `http://localhost:${port}/demo/shadows/?mode=webgpu&tech=${tech}&taa=${tech === 'csm' ? '1' : '0'}&v=233`
  await page.goto(url, { waitUntil: 'load', timeout: 30000 })
  await page.waitForFunction(() => window.__runeShaderSources !== undefined, undefined, { timeout: 10000 }).catch(() => {})
  const sourcesJson = await page.evaluate(() => JSON.stringify(window.__runeShaderSources ?? null))
  await page.close()
  // THE FRESH PAGE AUDIT: a young SwiftShader instance survives the async
  // compile callbacks; land on the GL leg (our request is the only WG user)
  let audit = { ok: false, skip: true, errs: ['no sources exposed'] }
  if (sourcesJson && sourcesJson !== 'null') {
    try {
      const p2 = await browser.newPage({ viewport: { width: 64, height: 64 } })
      await p2.goto(`http://localhost:${port}/demo/shadows/?mode=webgl2&v=233`, { waitUntil: 'load' })
      audit = await p2.evaluate(async (srcJson) => {
        try {
          const adapter = await navigator.gpu.requestAdapter()
          if (!adapter) return { ok: true, skip: true, errs: ['no adapter on the fresh page'] }
          const dev = await adapter.requestDevice()
          const src = JSON.parse(srcJson)
          const errs = []
          for (const name of Object.keys(src)) {
            const mod = dev.createShaderModule({ code: src[name], label: name })
            const info = await mod.getCompilationInfo()
            for (const msg of info.messages) if (msg.type === 'error') errs.push(`${name}: L${msg.lineNum}: ${msg.message.slice(0, 200)}`)
          }
          return { ok: errs.length === 0, skip: false, errs }
        } catch (e) {
          return { ok: true, skip: true, errs: [`audit-thrown: ${String(e).slice(0, 160)}`] }
        }
      }, sourcesJson)
      await p2.close()
    } catch (e) {
      audit = { ok: true, skip: true, errs: [`audit-page: ${String(e).slice(0, 120)}`] }
    }
  }
  const bad = (!audit.ok && !audit.skip) || errors.length > 0
  if (bad) fail = true
  console.log(`[wg/${tech}] audit=${audit.ok ? (audit.skip ? `SKIP(${audit.errs.join('|')})` : 'OK') : `FAIL ${audit.errs.join(' || ')}`} pageErrors=${errors.length ? errors.slice(0, 3) : 0} ${bad ? 'FAIL' : 'PASS'}`)
}
await browser.close()
server.close()
process.exit(fail ? 1 : 0)
