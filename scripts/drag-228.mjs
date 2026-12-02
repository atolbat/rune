/**
 * scripts/drag-228.mjs — the dirty-flag regression test: boot the CSM tech,
 * drag the orbit (pointer), verify (1) zero page errors, (2) the canvas
 * changes (the camera moved), (3) the post-drag frame STILL SHOWS SHADOWS
 * matching the moved view (the dirty flag re-rendered the maps), (4) the
 * idle frames after the drag are stable. Screenshots land in out-228-drag/.
 */
import { join, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const port = 8245
const outDir = resolve(root, '../out-228-drag')
mkdirSync(outDir, { recursive: true })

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
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage({ viewport: { width: 900, height: 600 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))

await page.goto(`http://localhost:${port}/demo/shadows/?mode=webgl2&tech=csm&taa=0&v=233`, { waitUntil: 'load', timeout: 30000 })
await page.waitForTimeout(2000)
const canvas = page.locator('#canvas')
await canvas.screenshot({ path: join(outDir, 'a-initial.png') })

// THE DRAG: orbit left + up (the yaw/pitch change → cameraMoved → the CSM
// fit + the maps + the mesh re-render)
const box = await canvas.boundingBox()
const cx = box.x + box.width / 2
const cy = box.y + box.height / 2
await page.mouse.move(cx, cy)
await page.mouse.down()
for (let i = 1; i <= 12; i++) await page.mouse.move(cx + i * 18, cy - i * 6, { steps: 2 })
await page.mouse.up()
await page.waitForTimeout(600)
await canvas.screenshot({ path: join(outDir, 'b-after-drag.png') })

// the wheel zoom: another cameraMoved trigger
await page.mouse.wheel(0, -240)
await page.waitForTimeout(600)
await canvas.screenshot({ path: join(outDir, 'c-after-zoom.png') })

// the idle stability: two frames after everything settled must match
const s1 = await canvas.screenshot()
await page.waitForTimeout(500)
const s2 = await canvas.screenshot()
const A = PNG.sync.read(s1)
const B = PNG.sync.read(s2)
let idleDiff = 0
for (let i = 0; i < A.data.length; i += 4) {
  if (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]) > 12) idleDiff++
}

// the shot diffs
import { readFileSync } from 'node:fs'
const load = (p) => PNG.sync.read(readFileSync(p))
const a = load(join(outDir, 'a-initial.png'))
const b = load(join(outDir, 'b-after-drag.png'))
const c = load(join(outDir, 'c-after-zoom.png'))
const diff = (X, Y) => {
  let n = 0
  for (let i = 0; i < X.data.length; i += 4) {
    if (Math.abs(X.data[i] - Y.data[i]) + Math.abs(X.data[i + 1] - Y.data[i + 1]) + Math.abs(X.data[i + 2] - Y.data[i + 2]) > 12) n++
  }
  return n
}
// the shadow presence in the post-drag frame: the dark-pixel fraction
const darkFrac = (P) => {
  let dark = 0
  let total = 0
  for (let y = 0; y < P.height; y += 2) {
    for (let x = 0; x < P.width; x += 2) {
      const i = (y * P.width + x) * 4
      const lum = 0.2126 * P.data[i] + 0.7152 * P.data[i + 1] + 0.0722 * P.data[i + 2]
      total++
      if (lum < 40) dark++
    }
  }
  return dark / total
}
console.log(`drag diff: initial→after-drag ${diff(a, b)} px · after-drag→after-zoom ${diff(b, c)} px · idle stability ${idleDiff} px`)
console.log(`dark fractions: initial ${(darkFrac(a)).toFixed(3)} · after-drag ${(darkFrac(b)).toFixed(3)} · after-zoom ${(darkFrac(c)).toFixed(3)}`)
console.log(`page errors: ${errors.length ? errors.slice(0, 4) : 0}`)
await browser.close()
server.close()
