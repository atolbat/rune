import { join, resolve, extname } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
const root = resolve('/home/z/my-project/rune')
const port = 8251
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' }
const server = createServer(async (req, res) => {
  const clean = req.url.split('?')[0]
  let path = join(root, decodeURIComponent(clean === '/' ? 'demo/index.html' : clean.slice(1)))
  if (clean.endsWith('/')) path = join(path, 'index.html')
  try { const d = await readFile(path); res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'a' }); res.end(d) }
  catch { res.writeHead(404); res.end() }
})
await new Promise((r) => server.listen(port, r))
const browser = await chromium.launch({ args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] })
const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
page.on('pageerror', (e) => console.log('PAGEERROR:', e.message.slice(0, 200)))
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('CONSOLE', m.type(), m.text().slice(0, 150)) })
await page.goto(`http://localhost:${port}/demo/shadows/?mode=webgl2&tech=basic&taa=0&v=236`, { waitUntil: 'load' })
await page.waitForTimeout(2500)
const out = await page.evaluate(() => ({
  hasInfo: typeof window.__runeInfo,
  info: window.__runeInfo ? { cpu: window.__runeInfo.cpuMs, draws: window.__runeInfo.drawCalls, frames: window.__runeInfo.frameCount } : null,
  log: document.body.innerText.split('\n').filter(l => /info:|probe|boot|backend/i.test(l)).slice(-6),
}))
console.log(JSON.stringify(out, null, 1))
await browser.close(); server.close()
