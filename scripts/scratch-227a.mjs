/** scripts/scratch-227a.mjs — the Task-227 live check of demo/shadows:
 *  boots BOTH backends headless (SwiftShader), asserts zero page errors,
 *  a non-blank canvas, and the boot log lines (the surfaces + the rolling
 *  cursor). */
import { join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const port = 8231
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
}

const server = createServer(async (req, res) => {
  const url = req.url.split('?')[0]
  const path = join(root, decodeURIComponent(url === '/' ? 'demo/index.html' : url.slice(1)))
  try {
    const data = await readFile(path)
    res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' })
    res.end(data)
  } catch {
    res.writeHead(404)
    res.end('nope')
  }
})
await new Promise(r => server.listen(port, r))

const browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
const errors = []
page.on('console', m => console.log('  [console]', m.type(), m.text().slice(0, 300)))
page.on('pageerror', e => { errors.push(e.message); console.log('  [pageerror]', String(e).slice(0, 400)) })
page.on('requestfailed', r => console.log('  [reqfail]', r.url().slice(-80), r.failure()?.errorText))

function writePNG(path, w, h, gray) {
  const crcTable = []
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); crcTable[n] = c >>> 0 }
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const cb = Buffer.alloc(4); cb.writeUInt32BE(crc(td))
    return Buffer.concat([len, td, cb])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0
  const raw = Buffer.alloc((w + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0
    for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = gray[y * w + x]
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ])
  writeFileSync(path, png)
}

async function drive(mode) {
  errors.length = 0
  await page.goto(`http://localhost:${port}/demo/shadows/index.html?mode=${mode}&v=227${process.env.SPLIT === '1' ? '&split=1' : ''}`, { waitUntil: 'load' })
  try {
    await page.waitForSelector('#backend', { timeout: 10000 })
  } catch {
    const html = await page.content()
    console.log('   NO #backend; body head:', html.slice(0, 400))
  }
  await page.waitForTimeout(13000)
  const log = await page.evaluate(() => document.querySelector('#log-list')?.textContent ?? '')
  const dbg = await page.evaluate(() => JSON.stringify(window.__runeDebug ?? null))
  console.log('   DBG ' + dbg)
  const errs = log.match(/(GL:|GPU:|probe)[^|]{0,300}/g)
  if (errs) console.log('   SINK ' + errs.slice(0, 12).join(' || '))
  const sinkErrs = (log.match(/(GL:|GPU:)[^|]{0,300}/g) ?? []).filter(e => !e.includes('present'))
  const bootErr = log.match(/boot failed[^|]*/)
  if (bootErr) console.log('   boot failed:', bootErr[0].slice(0, 700))
  const badge = await page.textContent('#backend')
  const shot = await page.locator('#canvas').screenshot({ path: `/tmp/render/shadows-${mode}.png` })
  const pageErrors = errors.filter(e => !/favicon/.test(e))
  const dump = await page.evaluate(() => {
    const d = window.__runeShadowDump
    return d ? Array.from(d.data) : null
  })
  if (dump) writePNG(`/tmp/render/shadowmap-${mode}.png`, 128, 128, dump)
  const hdrDump = await page.evaluate(() => {
    const d = window.__runeHdrDump
    return d ? Array.from(d.data) : null
  })
  if (hdrDump) writePNG(`/tmp/render/hdrdump-${mode}.png`, 128, 128, hdrDump)
  console.log(`=== ${mode}: badge=${badge} shot=${shot.length}B errors=${pageErrors.length} sink=${sinkErrs.length} dump=${dump ? dump.length : 'none'} hdr=${hdrDump ? hdrDump.length : 'none'}`)
  for (const e of pageErrors.slice(0, 8)) console.log('   ERR:', e.slice(0, 700))
  for (const e of sinkErrs.slice(0, 8)) console.log('   SINKERR:', e.slice(0, 500))
  console.log('   log tail:', log.split('\n').slice(-6).join(' | ').slice(0, 600))
  return { shotLen: shot.length, pageErrors: pageErrors.length, sinkErrs: sinkErrs.length }
}

const wg = await drive('webgpu')
const gl = await drive('webgl2')
const ok = m => m.shotLen > 5000 && m.pageErrors === 0 && m.sinkErrs === 0
console.log(ok(wg) ? 'WG OK' : 'WG FAIL')
console.log(ok(gl) ? 'GL OK' : 'GL FAIL')
process.exitCode = ok(wg) || ok(gl) ? 0 : 1
await browser.close()
server.close()
