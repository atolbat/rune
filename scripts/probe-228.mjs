import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, resolve, extname } from 'node:path'
const root = resolve('/home/z/my-project/rune')
const port = 8247
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }
const server = createServer(async (req, res) => {
  const clean = req.url.split('?')[0]
  let path = join(root, decodeURIComponent(clean === '/' ? 'demo/index.html' : clean.slice(1)))
  if (clean.endsWith('/')) path = join(path, 'index.html')
  try { const d = await readFile(path); res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' }); res.end(d) }
  catch { res.writeHead(404); res.end() }
})
await new Promise(r => server.listen(port, r))
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 900, height: 600 } })
await page.goto(`http://localhost:${port}/demo/shadows/?mode=webgl2&tech=basic&taa=0&v=234`, { waitUntil: 'load', timeout: 30000 })
await page.waitForTimeout(2200)
const probe = await page.evaluate(() => JSON.stringify(window.__runeProbe ?? null))
const log = await page.evaluate(() => document.body.innerText)
console.log(log.split('\n').filter(l => /probe|boot failed|ERROR/.test(l)).slice(0, 8).join('\n') || '(no probe/error lines)')
const src = await page.evaluate(() => {
  const all = window.__runeShaderSources ?? {}
  const out = []
  for (const [k, v] of Object.entries(all)) {
    if (typeof v === 'string' && v.includes('getShadowVSM')) out.push([k, v])
    if (v && typeof v === 'object') {
      for (const [k2, v2] of Object.entries(v)) {
        if (typeof v2 === 'string' && v2.includes('getShadowVSM')) out.push([k + '.' + k2, v2])
      }
    }
  }
  return out.map(([k, v]) => {
    const lines = v.split('\n')
    return '=== ' + k + ' (lines 158-172) ===\n' + lines.slice(157, 172).map((l, i) => (158 + i) + ': ' + l).join('\n')
  }).join('\n') || ('keys: ' + Object.keys(all).join(','))
})
console.log(src)
await browser.close(); server.close()
