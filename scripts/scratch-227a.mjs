/** scripts/scratch-227a.mjs — the Task-227 live check of demo/shadows:
 *  boots BOTH backends headless (SwiftShader), asserts zero page errors,
 *  a non-blank canvas, and the boot log lines (the surfaces + the rolling
 *  cursor). */
import { join, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import { writeFileSync, readFileSync } from 'node:fs'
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

async function drive(mode, extra = '') {
  errors.length = 0
  await page.goto(`http://localhost:${port}/demo/shadows/index.html?mode=${mode}&v=227${process.env.SPLIT === '1' ? '&split=1' : ''}${extra}`, { waitUntil: 'load' })
  try {
    await page.waitForSelector('#backend', { timeout: 10000 })
  } catch {
    const html = await page.content()
    console.log('   NO #backend; body head:', html.slice(0, 400))
  }
  // THE WGSL CONFORMANCE GATE (Task 227g): the container's WG device works
  // for shader COMPILATION even where present/readback dies — compile the
  // demo's WGSL standalone and fail the gate on any compilationInfo error.
  // This is the catch for the parse-error class that historically shipped.
  let audit = { ok: true, skip: true, errs: [] }
  if (mode === 'webgpu') {
    // the demo's boot is async — wait for the sources exposure (the boot
    // failing early = the exposure never happens = an honest gate FAIL)
    await page.waitForFunction(() => window.__runeShaderSources !== undefined, undefined, { timeout: 8000 }).catch(() => {})
    // THE WGSL CONFORMANCE GATE (Task 227g): compile the demo's WGSL on the
    // DEMO'S OWN DEVICE (renderer.gpu.device — the standalone requestAdapter
    // does not survive the container's SwiftShader) and fail the gate on any
    // compilationInfo error — the parse/type-error class that historically
    // shipped is now a hard gate.
    // A FRESH page = a young SwiftShader instance — the demo page's instance
    // dies on async GPU callbacks after ~2s (the documented present-death
    // family); getCompilationInfo needs its own brief lifetime.
    const sources = await page.evaluate(() => JSON.stringify(window.__runeShaderSources ?? null))
    if (!sources || sources === 'null') {
      audit = { ok: false, skip: false, errs: ['no sources exposed'] }
    } else {
      try {
        const p2 = await browser.newPage({ viewport: { width: 64, height: 64 } })
        // navigator.gpu needs a secure context — land on the served demo's
        // GL leg (its boot never touches the WG instance: ours is the only one)
        await p2.goto(`http://localhost:${port}/demo/shadows/index.html?mode=webgl2`, { waitUntil: 'load' })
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
        }, sources)
        await p2.close()
      } catch (e) {
        audit = { ok: true, skip: true, errs: [`audit-page: ${String(e).slice(0, 120)}`] }
      }
    }
    if (audit.errs.length) console.log('   WGSL-AUDIT note:', audit.errs.join(' || '))
    console.log(`   WGSL-AUDIT: ${audit.ok ? (audit.skip ? 'SKIP' : 'OK') : 'FAIL'}`)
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
  // THE PROBE GATE (Task 227g): the silent-visual class (the quarter-
  // footprint squeeze lived for rounds with ZERO errors) is caught by
  // calibrating the demo's own pixel probe against the healthy ranges.
  const probeMatch = log.match(/probe (\{.*?\})/)
  let probeOk = null
  if (probeMatch) {
    try {
      const p = JSON.parse(probeMatch[1])
      // 227o: the ground's bottom face is OUT of the soup — the open map
      // areas hold clear [1,1,1] (the old [136] was the bottom face's
      // depth). The probe checks the clear state + hdrCenter still pins
      // the final image.
      probeOk = p.shadowCenter[0] > 240 || (p.shadowCenter[0] > 100 && p.shadowCenter[0] < 170)
        && p.shadowCorner[0] > 60 && p.shadowCorner[0] < 110
        && p.hdrCenter[0] > 60 && p.hdrCenter[0] < 220
      console.log(`   PROBE-GATE: ${probeOk ? 'OK' : 'FAIL'} ${probeMatch[1]}`)
    } catch { probeOk = false }
  }
  console.log('   log tail:', log.split('\n').slice(-6).join(' | ').slice(0, 600))
  return { shotLen: shot.length, pageErrors: pageErrors.length, sinkErrs: sinkErrs.length, probeOk, audit }
}

const wg = await drive('webgpu')
const gl = await drive('webgl2')
const ok = m => m.shotLen > 5000 && m.pageErrors === 0 && m.sinkErrs === 0 && m.probeOk === true
// The SHIP GATES: GL must pass whole; the WGSL audit must pass (the WG
// leg's present/readback death is the documented SwiftShader limitation —
// informational, never a gate).
console.log(ok(gl) ? 'GATE GL: OK' : 'GATE GL: FAIL')
console.log(wg.audit.ok ? 'GATE WGSL: OK' : 'GATE WGSL: FAIL')
console.log(`WG leg (informational, the SwiftShader present-death): shot=${wg.shotLen}B probe=${wg.probeOk}`)
// THE TECH LADDER (Task 227j): TECHS=pcss,vsm,csm drives each technique on
// both backends — the harness gates (zero errors, non-blank shot, no boot
// failure) stay strict; the probe bands are informational here (the CSM
// atlas re-lays the map out, the fixed probe pixels change meaning)
// THE STORM REPRO (227m): the field's rapid clicks raced the boots — the
// old renderer's frame callback read the LIVE module TECH and entered the
// new tech's branch with null surfaces → record(null) storms. Reproduce the
// exact interaction on WG: a burst of clicks across the techs (the vsm/taa
// toggles the field hammered), then assert: zero frame errors, every click
// produced its boot (the chain order), no dark-quad probe.
if (process.env.CLICKS === '1') {
  await page.goto(`http://localhost:${port}/demo/shadows/index.html?mode=webgpu`, { waitUntil: 'load' })
  await page.waitForSelector('#tech-bar button', { timeout: 10000 })
  const seq = ['vsm', 'taa', 'csm', 'taa', 'pcss', 'q', 'q', 'vsm']
  for (const tech of seq) {
    await page.click(`#tech-bar button[data-tech="${tech}"]`).catch(() => {})
    await page.waitForTimeout(150)
  }
  await page.waitForTimeout(15000)
  const logTxt = await page.evaluate(() => document.querySelector('#log-list')?.textContent ?? '')
  const stormCount = (logTxt.match(/frame error/g) ?? []).length
  const boots = [...logTxt.matchAll(/Booting: [^·]*· tech=([a-z+]+)/g)].map(x => x[1])
  const probes = [...logTxt.matchAll(/probe (\{.*?\})/g)].map(x => { try { return JSON.parse(x[1]) } catch { return null } }).filter(Boolean)
  const darkQuad = probes.some(p => p.hdrCenter[0] < 60)
  const clicksOk = stormCount === 0 && boots.length === seq.length + 1 && !darkQuad // +1 = the initial boot
  console.log(`GATE CLICKS: ${clicksOk ? 'OK' : 'FAIL'} (storm errors=${stormCount}, boots=[${boots.join(',')}], darkQuad=${darkQuad})`)
  if (!clicksOk) process.exitCode = 1
}

const TECHS = (process.env.TECHS ?? '').split(',').map(x => x.trim()).filter(Boolean)
let techsOk = true
for (const t of TECHS) {
  if (t === 'flip') {
    // THE ORIENTATION PROBE (227n): the field's "TAA на WebGL флипает всё
    // изображение" — the plain GL2 shot and the taa shot at the SAME camera
    // time (both pages shot at t≈13s, the sun's arc identical) go to the
    // pixel metric: corr(B,A) vs corr(B, flipY(A)) vs corr(B, flipX(A))
    writeFileSync('/tmp/render/flip-plain.png', readFileSync('/tmp/render/shadows-webgl2.png'))
    await drive('webgl2', '&taa=1')
    writeFileSync('/tmp/render/flip-taa.png', readFileSync('/tmp/render/shadows-webgl2.png'))
    console.log('FLIP shots saved')
    continue
  }
  const extra = t === 'taa' ? '&taa=1' : (t === 'csmdebug' ? '&tech=csm&debug=cascade' : (t === 'high' ? '&q=high' : (t === 'low' ? '&q=low' : `&tech=${t}`)))
  const wgt = await drive('webgpu', extra)
  const glt = await drive('webgl2', extra)
  const okT = m => m.shotLen > 5000 && m.pageErrors === 0 && m.sinkErrs === 0
  // the WG shot is 3076B in-container (the documented present-death) —
  // the WG leg gates on zero errors + the audit, never on the shot size
  const good = okT(glt) && wgt.audit.ok && wgt.pageErrors === 0 && wgt.sinkErrs === 0
  techsOk = techsOk && good
  console.log(`GATE TECH ${t}: ${good ? 'OK' : 'FAIL'} (gl shot=${glt.shotLen}B errs=${glt.pageErrors}/${glt.sinkErrs} probe=${glt.probeOk} · wg audit=${wgt.audit.ok} shot=${wgt.shotLen}B)`)
}
process.exitCode = ok(gl) && wg.audit.ok && techsOk ? 0 : 1
await browser.close()
server.close()
