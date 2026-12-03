/**
 * scripts/wgprofile-228n.mjs — Task 228n: the WG demo's REAL per-frame call
 * profile. The demo page boots in WebGPU mode with a prototype-level counter
 * installed before any app script runs (GPURenderPassEncoder/GPUQueue/
 * GPUCommandEncoder wraps), each submit closes one frame record; after boot
 * we sample the steady state (the last 30 submits) and print per-frame
 * averages per facade method — the map of what remains to cut on the WG
 * path. Also samples idle (no interaction) and drag (pointermove per rAF).
 */
import { join, resolve, extname } from 'node:path'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const root = resolve(import.meta.dirname, '..')
const port = 8254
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

const INIT = () => {
  window.__wgFrames = []
  let cur = {}
  const names = ['setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'draw', 'drawIndexed', 'setViewport', 'setScissorRect', 'executeBundles']
  for (const n of names) {
    const orig = GPURenderPassEncoder.prototype[n]
    GPURenderPassEncoder.prototype[n] = function (...a) { cur[n] = (cur[n] ?? 0) + 1; return orig.apply(this, a) }
  }
  const origPass = GPUCommandEncoder.prototype.beginRenderPass
  GPUCommandEncoder.prototype.beginRenderPass = function (...a) { cur.beginRenderPass = (cur.beginRenderPass ?? 0) + 1; return origPass.apply(this, a) }
  let bytes = 0
  const bufIds = new WeakMap()
  let nextBuf = 1
  window.__wgBufs = []
  const origCB = GPUDevice.prototype.createBuffer
  GPUDevice.prototype.createBuffer = function (desc, ...a) {
    const buf = origCB.call(this, desc, ...a)
    const id = nextBuf++
    bufIds.set(buf, id)
    window.__wgBufs.push(id + ':size=' + desc.size + ':usage=' + desc.usage)
    window.__wgCB = (window.__wgCB ?? 0) + 1
    return buf
  }
  const seenViews = new WeakSet()
  window.__wgStk = {}
  const origWB = GPUQueue.prototype.writeBuffer
  GPUQueue.prototype.writeBuffer = function (b, o, d, s, l) {
    cur.writeBuffer = (cur.writeBuffer ?? 0) + 1
    const len = l ?? (d?.byteLength ?? 0)
    bytes += len
    if (!cur.wb) cur.wb = []
    if (cur.wb.length < 12) cur.wb.push('b' + (bufIds.get(b) ?? '?') + '@' + o + ':' + len)
    if (len >= 1024) {
      const st = new Error().stack || ''
      const caller = (st.split('\n')[2] || '').trim().slice(0, 60)
      if (!window.__wgStk[caller]) window.__wgStk[caller] = st.split('\n').slice(2, 6).map((x) => x.trim().slice(0, 120))
      try { if (d && typeof d === 'object') { if (seenViews.has(d)) cur.vw = (cur.vw ?? 0); else { seenViews.add(d); cur.vw = (cur.vw ?? 0) + 1 } } } catch {}
      cur.cb0 = window.__wgCB ?? 0
    }
    return origWB.call(this, b, o, d, s, l)
  }
  const origSubmit = GPUQueue.prototype.submit
  GPUQueue.prototype.submit = function (...a) {
    const r = origSubmit.apply(this, a)
    window.__wgFrames.push({ ...cur, bytes })
    if (window.__wgFrames.length > 400) window.__wgFrames.shift()
    cur = {}; bytes = 0
    return r
  }
}

const KEYS = ['beginRenderPass', 'setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'draw', 'drawIndexed', 'writeBuffer', 'bytes']
const WBT = (rows, n = 30) => rows.slice(-n).map((f) => (f.wb ?? []).join(' ')).slice(-3)

function sample(rows, n = 30) {
  const tail = rows.slice(-n)
  const out = {}
  for (const k of KEYS) out[k] = tail.reduce((s, f) => s + (f[k] ?? 0), 0) / tail.length
  return out
}

const report = []
let idleRows = []
for (const tech of ['pcf']) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } })
  await page.addInitScript(INIT)
  const errs = []
  page.on('pageerror', (e) => errs.push(e.message))
  idleRows = []
  try {
    await page.goto(`http://localhost:${port}/demo/shadows/?mode=webgpu&tech=${tech}&taa=0&v=245`, { waitUntil: 'load', timeout: 30000 })
    await page.waitForFunction(() => (window.__wgFrames?.length ?? 0) >= 80, undefined, { timeout: 20000 }).catch(() => {})
    idleRows = await page.evaluate((n) => {
      const f = window.__wgFrames.slice()
      return new Promise((res) => requestAnimationFrame(() => res(f.slice(-n))))
    }, 100)
    await page.evaluate(() => new Promise((resolve) => {
      const canvas = document.querySelector('#canvas')
      const rect = canvas.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      let n = 0
      const fire = (type, x, y) => canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: x, clientY: y, bubbles: true, isPrimary: true }))
      fire('pointerdown', cx, cy)
      const tick = () => {
        fire('pointermove', cx + n * 2.5, cy - Math.sin(n / 6) * 20)
        if (++n >= 40) { fire('pointerup', cx, cy); resolve(0); return }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      setTimeout(() => resolve(0), 4000)
    }))
    const rows = await page.evaluate(() => window.__wgFrames.slice())
    const bufs = await page.evaluate(() => window.__wgBufs.slice())
    const cbTotal = await page.evaluate(() => window.__wgCB ?? 0)
    report.push({ tech, idle: sample(idleRows), drag: sample(rows), errs: errs.length, bufs, cbTotal })
  } catch (e) {
    report.push({ tech, fatal: String(e).slice(0, 120) })
  }
  await page.close()
}

for (const r of report) {
  if (r.fatal) { console.log(`[wgprofile/${r.tech}] FATAL ${r.fatal}`); continue }
  console.log(`\n[${r.tech}] pageErrors=${r.errs}`)
  console.log('  buffers: ' + (r.bufs ?? []).join('  '))
  console.log(`  idle: ` + KEYS.map((k) => `${k}=${(r.idle[k] ?? 0).toFixed(1)}`).join(' '))
  console.log('  idle per-frame (pass draws wb bytes): ' + idleRows.slice(-24).map((f) => `[${f.beginRenderPass ?? 0}/${f.draw ?? 0}] ${(f.wb ?? []).join(' ')}=${f.bytes ?? 0}`).join('\n          '))
  console.log('  createBuffer total: ' + r.cbTotal)
  const stkFrame = idleRows.find((f) => f.stk && f.stk.length > 0)
  if (stkFrame) console.log('  writeBuffer stack (first heavy):\n    ' + stkFrame.stk.join('\n    '))
  const vws = idleRows.filter((f) => f.vw !== undefined)
  console.log('  heavy frames: ' + idleRows.filter((f) => (f.bytes ?? 0) > 1024).length + '/100, fresh views on heavy: ' + vws.map((f) => f.vw).join(','))
  console.log(`  drag: ` + KEYS.map((k) => `${k}=${(r.drag[k] ?? 0).toFixed(1)}`).join(' '))
}
await browser.close()
server.close()
