// kit-scene-wg-228o.mjs — Task 228o: the TYPICAL heavy scene through the
// REAL createRealGPU facade (the mock device): 4 specs shared across many
// commands (geometry reuse), an instanced grass draw (instances=2048),
// a transparent pair interleaved (the texture-flush alternation pattern),
// and a post chain (shadow depth surface → HDR → blur → tonemap → canvas).
// Measures BOTH the boot-time driver-object reuse (shader modules, bind
// group layouts, pipeline layouts, samplers — the «gears» the user asked
// to grease) and the steady-state per-frame cost.
//
// Usage: bun scripts/kit-scene-wg-228o.mjs [--frames N] [--runs N]
import { createWebGpuRenderer } from '../packages/gl/src/index.ts'
import { installWGMock } from './mock-wg-228n.mjs'

const mock = installWGMock()

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? +process.argv[i + 1] : def
}
const FRAMES = arg('frames', 480)
const RUNS = arg('runs', 5)
const TR = arg('tr', 64) // the transparent interleave size (the flush-path amplifier)

const mockContext = {
  configure: () => {},
  getCurrentTexture: () => ({ createView: () => ({}) }),
  unconfigure: () => {},
}
function fakeCanvas() {
  return {
    clientWidth: 1280, clientHeight: 720, width: 1280, height: 720,
    getContext(kind) { return kind === 'webgpu' ? mockContext : null },
  }
}

function meshWGSL(extraAttrs = '') {
  return `struct U {
  mvp: mat4x4<f32>, model: mat4x4<f32>, s0: mat4x4<f32>, s1: mat4x4<f32>,
  tint: vec4<f32>, info: vec4<f32>, light: vec3<f32>, camPos: vec3<f32>,
  alpha: f32, radius: f32, mode: i32,
};
@group(0) @binding(0) var<uniform> u: U;
@group(1) @binding(0) var s: sampler;
@group(1) @binding(1) var tex: texture_2d<f32>;
struct VOut { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vsMain(@location(0) a_pos: vec3<f32>${extraAttrs}) -> VOut {
  var o: VOut; o.p = u.mvp * (u.model * vec4<f32>(a_pos, 1.0)); o.uv = vec2<f32>(a_pos.x, a_pos.y); return o;
}
@fragment fn fsMain(v: VOut) -> @location(0) vec4<f32> {
  let c = textureSampleLevel(tex, s, v.uv, 0.0) * u.tint; return vec4<f32>(c.rgb, c.a * u.alpha);
}`
}
const POST_FRAG = (name: string) => `@fragment fn fsMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  return textureSampleLevel(${name}, s, uv, 0.0); }`

function tri(n: number, channels = 3) {
  const a = new Float32Array(n * channels)
  for (let i = 0; i < a.length; i++) a[i] = (i % 7) * 0.1
  return a
}
function idxArr(n: number) {
  const a = new Uint16Array(n * 3)
  for (let i = 0; i < n; i++) { const s = i * 3; const b = i % 3; a[s] = b; a[s + 1] = (b + 1) % 3; a[s + 2] = (b + 2) % 3 }
  return a
}
function mat(seed: number) { const a = new Float32Array(16); for (let i = 0; i < 16; i++) a[i] = seed + i * 0.01; return a }
const mvp = mat(0), model = mat(1), s0 = mat(2), s1 = mat(3)
const tint = new Float32Array([1, 0.9, 0.8, 1])
const info = new Float32Array([1, 2, 1024, 0])
const light = new Float32Array([0.7, 0.6, 0.5])
const camPos = new Float32Array([0, 5, 40])
const PROPS = { mvp, model, s0, s1, tint, info, light, camPos, alpha: 0.8, radius: 0.5, mode: 2 }

const v = mat(9)
function frameManual() {
  let scheduled: ((ts: number) => void) | null = null
  const requestFrame = (cb: (ts: number) => void) => { scheduled = cb; return () => { if (scheduled === cb) scheduled = null } }
  return { requestFrame, tick(ts: number) { const c = scheduled; scheduled = null; c?.(ts) } }
}
function median(a: number[]) { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] }

const bootStats: Record<string, number> = {}
async function boot() {
  const fm = frameManual()
  let recordMs = 0
  const r = await createWebGpuRenderer({
    canvas: fakeCanvas(),
    createGPU: async (canvas: HTMLCanvasElement, onError: (m: string) => void, onDeviceLost: (r: string) => void) => {
      const { createRealGPU } = await import('../packages/webgpu/src/realGPU.ts')
      return createRealGPU(canvas, onError, onDeviceLost)
    },
    observeResize: false,
    requestFrame: fm.requestFrame,
    now: () => 0,
    sliceArenaBytes: 1 << 21,
  })
  const texA = { textureId: r.gpu.createTexture(64, 64, 'rgba8unorm') }
  const texB = { textureId: r.gpu.createTexture(64, 64, 'rgba8unorm') }
  const texS = { textureId: r.gpu.createTexture(1024, 1024, 'rgba32float') }

  // ── the 4 specs: geometry reuse (few buffers, many commands) ──
  const sharedPos = tri(512)
  const sharedIdx = { data: idxArr(512) }
  const specA = { id: 'opaque-a', shader: { wgsl: meshWGSL() }, attributes: { a_pos: { data: sharedPos, size: 3 } }, indices: sharedIdx, count: 512, textures: { tex: texA }, uniforms: U() }
  const specB = { id: 'opaque-b', shader: { wgsl: meshWGSL(', @location(1) a_w: f32') }, attributes: { a_pos: { data: tri(256), size: 3 }, a_w: { data: tri(256, 1), size: 1 } }, indices: { data: idxArr(256) }, count: 256, textures: { tex: texA }, uniforms: U() }
  const specC0 = { id: 'tr-c0', shader: { wgsl: meshWGSL() }, attributes: { a_pos: { data: tri(128), size: 3 } }, indices: { data: idxArr(128) }, count: 128, textures: { tex: texB }, uniforms: U(), pipeline: { blend: { src: 'src-alpha', dst: 'one-minus-src-alpha' } } as never }
  const specC1 = { id: 'tr-c1', shader: { wgsl: meshWGSL() }, attributes: { a_pos: { data: tri(128), size: 3 } }, indices: { data: idxArr(128) }, count: 128, textures: { tex: texA }, uniforms: U(), pipeline: { blend: { src: 'src-alpha', dst: 'one-minus-src-alpha' } } as never }
  const specD = { id: 'grass', shader: { wgsl: meshWGSL() }, attributes: { a_pos: { data: tri(6), size: 3 } }, indices: { data: idxArr(2) }, count: 6, instances: 2048, textures: { tex: texA }, uniforms: U() }
  function U() {
    return {
      mvp: () => mvp, model: () => model, s0: () => s0, s1: () => s1, tint: () => tint,
      info: () => info, light: () => light, camPos: () => camPos, alpha: () => 0.8, radius: () => 0.5, mode: 2,
    }
  }

  // ── the surfaces: shadow (depth) → HDR → blur → tonemap → canvas ──
  const shadowSurf = r.surface(1024, 1024, { format: 'rgba32float', depth: true })
  const hdrSurf = r.surface(1280, 720, { format: 'rgba16float' })
  const post1Surf = r.surface(1280, 720, { format: 'rgba16float' })
  const post2Surf = r.surface(1280, 720, { format: 'rgba16float' })

  const cmdsA: WgpuCommand[] = []
  for (let i = 0; i < 192; i++) cmdsA.push(r.command(specA))
  const cmdsB: WgpuCommand[] = []
  for (let i = 0; i < 64; i++) cmdsB.push(r.command(specB))
  const cmdsC: WgpuCommand[] = []
  for (let i = 0; i < TR; i++) cmdsC.push(r.command(i % 2 === 0 ? specC0 : specC1))
  const cmdD = r.command(specD)

  // THE TYPICAL MULTI-OBJECT PASS PATTERN: the first capture opens the
  // surface's pass (clear — the default), every following capture continues
  // it (clear:false — the bindTarget early-return keeps ONE pass).
  const shadowA = [...cmdsA.slice(0, 96), ...cmdsB.slice(0, 32)].map((c, i) => shadowSurf.capture(c, i === 0 ? {} : { clear: false }))
  const shadowCaptures = shadowA
  const hdrCaptures = [...cmdsA, ...cmdsB, cmdD].map((c, i) => hdrSurf.capture(c, i === 0 ? {} : { clear: false }))
  const trCaptures = cmdsC.map((c, i) => hdrSurf.capture(c, { clear: i === 0 && hdrCaptures.length === 0 }))
  const blurPass = post1Surf.pass(POST_FRAG('tex'), { inputs: { tex: hdrSurf.texture } })
  const tonePass = post2Surf.pass(POST_FRAG('tex'), { inputs: { tex: post1Surf.texture } })
  const canvasPass = r.pass(POST_FRAG('tex'), { inputs: { tex: post2Surf.texture } })

  const sceneFrame = (_ctx: unknown, record: (c: WgpuCommand, p?: unknown) => void) => {
    const t0 = performance.now()
    for (const c of shadowCaptures) record(c, PROPS)
    for (const c of hdrCaptures) record(c, PROPS)
    for (const c of trCaptures) record(c, PROPS)
    record(blurPass)
    record(tonePass)
    record(canvasPass)
    recordMs = performance.now() - t0
  }
  r.frame(sceneFrame)
  r.start()
  return {
    tick(ts: number) {
      mvp[0] = Math.sin(ts * 0.001) * 2
      const t0 = performance.now()
      fm.tick(ts)
      return performance.now() - t0
    },
    getRecordMs: () => recordMs,
    stop: () => r.stop(),
  }
}

type WgpuCommand = { record: (p?: unknown, c?: unknown, w?: unknown) => void }

const full: number[] = [], recs: number[] = []
const KEYS = ['beginRenderPass', 'setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'draw', 'drawIndexed', 'writeBuffer', 'bytes', 'createBindGroup']
const sums: Record<string, number> = {}
let nFrames = 0
let b: Awaited<ReturnType<typeof boot>> | null = null
for (let run = 0; run < RUNS; run++) {
  b = await boot()
  for (let i = 0; i < 12; i++) b.tick(i * 16) // warmup
  const times: number[] = [], rec: number[] = []
  for (let i = 0; i < FRAMES; i++) {
    const dt = b.tick((12 + i) * 16)
    const snap = mock.takeFrame()
    if (i >= FRAMES - 100) {
      for (const k of KEYS) sums[k] = (sums[k] ?? 0) + (snap[k] ?? 0)
      nFrames++
    }
    if (i >= 24) { times.push(dt); rec.push(b.getRecordMs()) }
  }
  full.push(median(times))
  recs.push(median(rec))
  b.stop()
}
// boot driver-object counts: fresh boot, snapshot the totals (the mock
// counts only boot + 1 frame here — the boot dominates)
{
  const m2 = installWGMock()
  const bb = await boot()
  bb.tick(0)
  bb.stop()
  const bootSnap = m2.takeFrame()
  for (const k of ['createShaderModule', 'createBindGroupLayout', 'createPipelineLayout', 'createSampler', 'createRenderPipeline', 'createBindGroup']) {
    bootStats[k] = bootSnap[k] ?? 0
  }
}

const f = median(full), rec = median(recs)
console.log(`kit-scene-wg-228o: the typical heavy scene (4 specs / 321 draws+instances / post chain, ${FRAMES} frames × ${RUNS} runs, medians)`)
console.log(`frame ${f.toFixed(3)}ms  record ${rec.toFixed(3)}ms  execute ${(f - rec).toFixed(3)}ms`)
const t = mock.totals as Record<string, number>
console.log(`per-frame facade calls (avg over ${nFrames}): passes=${(sums.beginRenderPass / nFrames).toFixed(1)} setPipeline=${(sums.setPipeline / nFrames).toFixed(1)} setBindGroup=${(sums.setBindGroup / nFrames).toFixed(1)} setVB=${(sums.setVertexBuffer / nFrames).toFixed(1)} setIB=${(sums.setIndexBuffer / nFrames).toFixed(1)} draw=${((sums.draw + sums.drawIndexed) / nFrames).toFixed(1)} writeBuffer=${(sums.writeBuffer / nFrames).toFixed(1)}(${Math.round(sums.bytes / nFrames)}B) createBindGroup=${(sums.createBindGroup / nFrames).toFixed(2)}`)
console.log(`RUN totals (all frames+boots): shaders=${t.createShaderModule} bgl=${t.createBindGroupLayout} pl=${t.createPipelineLayout} samplers=${t.createSampler} pipelines=${t.createRenderPipeline} bindGroups=${t.createBindGroup} textures=${t.createTexture} buffers=${t.createBuffer}`)
console.log(`BOOT driver objects: ${Object.entries(bootStats).map(([k, n]) => `${k}=${n}`).join('  ')}`)
