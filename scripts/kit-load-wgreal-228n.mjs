// kit-load-wgreal-228n.mjs — Task 228n: the WG-leg load bench through the
// REAL createRealGPU facade over the mock device (scripts/mock-wg-228n.mjs).
// The 228m bench measured the library CPU up to the facade boundary (the
// counting GPU); this one covers the missing half: realGPU's per-draw JS
// (setPipelineVariant's key string, the bind memos, the texture flush) plus
// the per-frame REAL facade call counts at load.
//
// Usage: bun scripts/kit-load-wgreal-228n.mjs [--ks 64,256,512] [--frames N] [--runs N]
import { createWebGpuRenderer } from '../packages/gl/src/index.ts'
import { installWGMock } from './mock-wg-228n.mjs'

const wgMock = installWGMock()

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? +process.argv[i + 1] : def
}

const FRAMES = arg('frames', 480)
const RUNS = arg('runs', 7)
const ksIdx = process.argv.indexOf('--ks')
const KS = ksIdx >= 0 && process.argv[ksIdx + 1] ? process.argv[ksIdx + 1].split(',').map(Number) : [1, 64, 256, 512]

function fakeCanvas() {
  return {
    clientWidth: 800, clientHeight: 600, width: 800, height: 600,
    getContext(kind) { return kind === 'webgpu' ? mockContext : null },
  }
}
// the canvas context (configure + getCurrentTexture — the present path)
const mockContext = {
  configure: () => {},
  getCurrentTexture: () => ({ createView: () => ({}) }),
  unconfigure: () => {},
}

// The same 16-field realistic command as kit-load-wg-228m, PLUS one
// texture (the demo binds a shadow map per draw — the texture flush is
// part of the real per-draw path).
const WGSL = /* wgsl */ `struct U {
  mvp: mat4x4<f32>, model: mat4x4<f32>, s0: mat4x4<f32>, s1: mat4x4<f32>,
  s2: mat4x4<f32>, s3: mat4x4<f32>, tint: vec4<f32>, cascA: vec4<f32>,
  cascB: vec4<f32>, info: vec4<f32>, taa: vec4<f32>, light: vec3<f32>,
  camPos: vec3<f32>, cascMix: vec3<f32>, fog: vec3<f32>,
  alpha: f32, radius: f32, mode: i32,
};
@group(0) @binding(0) var<uniform> u: U;
@group(1) @binding(0) var s: sampler;
@group(1) @binding(1) var t: texture_2d<f32>;
@vertex fn v(@location(0) a_pos: vec3<f32>) -> @builtin(position) vec4<f32> { return u.mvp * (u.model * vec4<f32>(a_pos, 1.0)); }
@fragment fn f() -> @location(0) vec4<f32> { return textureSample(t, s, vec2<f32>(0.5)); }`

function tri(n) {
  const a = new Float32Array(n * 9)
  for (let i = 0; i < n; i++) { const s = i * 9; a[s] = i; a[s + 1] = 1; a[s + 2] = 0; a[s + 3] = 0; a[s + 4] = 0; a[s + 5] = 1; a[s + 6] = 1; a[s + 7] = 1; a[s + 8] = 0 }
  return a
}
function idx(n) {
  const a = new Uint16Array(n * 3)
  for (let i = 0; i < n; i++) { const s = i * 3; const b = (i % 3); a[s] = b; a[s + 1] = (b + 1) % 3; a[s + 2] = (b + 2) % 3 }
  return a
}

const SPEC = {
  id: 'load-wg-real',
  shader: { wgsl: WGSL },
  attributes: { a_pos: { data: tri(512), size: 3 } },
  indices: { data: idx(512) },
  count: 512,
  textures: { t: null }, // wired at boot (the renderer texture handle)
  uniforms: {
    mvp: (p) => p.mvp,
    model: (p) => p.model,
    s0: (p) => p.s0,
    s1: (p) => p.s1,
    s2: (p) => p.s2,
    s3: (p) => p.s3,
    tint: (p) => p.tint,
    cascA: (p) => p.cascA,
    cascB: (p) => p.cascB,
    info: (p) => p.info,
    taa: (p) => p.taa,
    light: (p) => p.light,
    camPos: (p) => p.camPos,
    cascMix: (p) => p.cascMix,
    alpha: (p) => p.alpha,
    radius: (p) => p.radius,
    mode: 2,
  },
}

const mvp = new Float32Array(16); mvp[0] = mvp[5] = mvp[10] = mvp[15] = 1
const model = new Float32Array(16); model[0] = model[5] = model[10] = model[15] = 1
for (let i = 0; i < 16; i++) model[i] = 1 + i * 0.01
function mat(seed) { const a = new Float32Array(16); for (let i = 0; i < 16; i++) a[i] = seed + i * 0.01; return a }
const s0 = mat(2), s1 = mat(3), s2 = mat(4), s3 = mat(5)
const tint = new Float32Array([1, 0.5, 0.2, 1])
const cascA = new Float32Array([10, 20, 30, 40])
const cascB = new Float32Array([50, 60, 70, 80])
const info = new Float32Array([1, 2, 1024, 0])
const taa = new Float32Array([0.9, 1, 900, 1])
const light = new Float32Array([0.7, 0.6, 0.5])
const camPos = new Float32Array([0, 5, 40])
const cascMix = new Float32Array([0.1, 0.2, 0.3])
const PROPS = { mvp, model, s0, s1, s2, s3, tint, cascA, cascB, info, taa, light, camPos, cascMix, alpha: 0.8, radius: 0.5 }

function manualFrames() {
  let scheduled = null
  const requestFrame = (cb) => { scheduled = cb; return () => { if (scheduled === cb) scheduled = null } }
  return {
    requestFrame,
    tick(ts) { const c = scheduled; scheduled = null; c?.(ts) },
  }
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] }

async function boot(K) {
  const frames = manualFrames()
  let recordMs = 0
  const r = await createWebGpuRenderer({
    canvas: fakeCanvas(),
    createGPU: async (canvas, onError, onDeviceLost) => {
      const { createRealGPU } = await import('../packages/webgpu/src/realGPU.ts')
      return createRealGPU(canvas, onError, onDeviceLost)
    },
    observeResize: false,
    requestFrame: frames.requestFrame,
    now: () => 0,
    sliceArenaBytes: 1 << 21,
  })
  SPEC.textures.t = { textureId: r.gpu.createTexture(64, 64, 'rgba8unorm') }
  const cmds = []
  for (let i = 0; i < K; i++) cmds.push(r.command(SPEC))
  r.frame((_ctx, record) => {
    const t0 = performance.now()
    for (let i = 0; i < K; i++) record(cmds[i], PROPS)
    recordMs = performance.now() - t0
  })
  r.start()
  return {
    tick(ts) {
      mvp[0] = Math.sin(ts * 0.001) * 2
      const t0 = performance.now()
      frames.tick(ts)
      return performance.now() - t0
    },
    getRecordMs: () => recordMs,
    stop: () => r.stop(),
  }
}

async function runRow(K, framesN = FRAMES, runs = RUNS) {
  const full = [], recs = [], calls = []
  for (let run = 0; run < runs; run++) {
    const b = await boot(K)
    for (let i = 0; i < 20; i++) b.tick(i * 16) // warmup
    const times = [], rec = []
    let callSnap = null
    for (let i = 0; i < framesN; i++) {
      const dt = b.tick((20 + i) * 16)
      if (i >= 40) { times.push(dt); rec.push(b.getRecordMs()) }
      if (i === framesN - 1) callSnap = wgMock.takeFrame()
    }
    full.push(median(times))
    recs.push(median(rec))
    calls.push(callSnap)
    b.stop()
  }
  const f = median(full), rec = median(recs)
  const c = median(calls.map((x) => x.draw + x.drawIndexed + x.setPipeline + x.setBindGroup + x.setVertexBuffer + x.setIndexBuffer))
  return { K, full: f, record: rec, exec: f - rec, calls: c, snap: calls[calls.length - 1] }
}

console.log(`kit-load-wgreal-228n: the WG-leg load bench through the REAL createRealGPU facade (mock device, ${FRAMES} frames × ${RUNS} runs, medians)`)
const rows = []
for (const K of KS) rows.push(await runRow(K))
console.log('')
for (const r of rows) {
  console.log(`K=${String(r.K).padStart(4)}  frame ${r.full.toFixed(3)}ms  record ${r.record.toFixed(3)}ms  execute ${r.exec.toFixed(3)}ms  per-cmd ${(r.full / r.K * 1000).toFixed(1)}µs  facade-calls/frame ~${r.calls.toFixed(0)}`)
}
const s = rows[rows.length - 1].snap
console.log(`per-frame facade calls (K=${rows[rows.length - 1].K}): setPipeline=${s.setPipeline} setBindGroup=${s.setBindGroup} setVB=${s.setVertexBuffer} setIB=${s.setIndexBuffer} draw=${s.draw + s.drawIndexed} writeBuffer=${s.writeBuffer}(${s.bytes}B) passes=${s.beginRenderPass} createBindGroup=${s.createBindGroup}`)
