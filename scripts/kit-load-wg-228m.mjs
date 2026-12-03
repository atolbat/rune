// kit-load-wg-228m.mjs — Task 228m: the WG-leg load bench — the kit-load-228j
// driver (the same SPEC shape, the same mvp mutation, the same phase split)
// driving the WebGPU leg through createWebGpuRenderer's createGPU injection
// with createCountingGPU (the theory-E quiet facade: zero work, id allocation
// only — the measurement is the library's CPU, not recording strings).
//
// Usage: bun scripts/kit-load-wg-228m.mjs [--ks 64,256,512] [--frames N] [--runs N] [--stable] [--frozen]
import { createWebGpuRenderer } from '../packages/gl/src/index.ts'
import { createCountingGPU } from '../packages/webgpu/src/recordingGPU.ts'

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? +process.argv[i + 1] : def
}

const FRAMES = arg('frames', 480)
const RUNS = arg('runs', 9)
const ksIdx = process.argv.indexOf('--ks')
const KS = ksIdx >= 0 && process.argv[ksIdx + 1] ? process.argv[ksIdx + 1].split(',').map(Number) : [1, 64, 256, 512]

function fakeCanvas() {
  return { clientWidth: 800, clientHeight: 600, width: 800, height: 600 }
}

// The realistic command, WG-spelled: the struct members are the uniform
// names (the WGSL reflection keys them WITHOUT the u_ prefix) — the same
// 16-field shape as the GL bench (6 mat4 + 5 vec4 + 4 vec3 + 2 float + int).
const WGSL = /* wgsl */ `struct U {
  mvp: mat4x4<f32>, model: mat4x4<f32>, s0: mat4x4<f32>, s1: mat4x4<f32>,
  s2: mat4x4<f32>, s3: mat4x4<f32>, tint: vec4<f32>, cascA: vec4<f32>,
  cascB: vec4<f32>, info: vec4<f32>, taa: vec4<f32>, light: vec3<f32>,
  camPos: vec3<f32>, cascMix: vec3<f32>, fog: vec3<f32>,
  alpha: f32, radius: f32, mode: i32,
};
@group(0) @binding(0) var<uniform> u: U;
@vertex fn v(@location(0) a_pos: vec3<f32>) -> @builtin(position) vec4<f32> { return u.mvp * (u.model * vec4<f32>(a_pos, 1.0)); }
@fragment fn f() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }`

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
  id: 'load-wg',
  shader: { wgsl: WGSL },
  attributes: { a_pos: { data: tri(512), size: 3 } },
  indices: { data: idx(512) },
  count: 512,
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

// Task 228l — the settle-contract modes (u_mvp mutates every frame — it
// keeps the honest scan)
if (process.argv.includes('--stable')) SPEC.stableUniforms = Object.keys(SPEC.uniforms).filter(n => n !== 'mvp')
if (process.argv.includes('--frozen')) SPEC.frozenUniforms = Object.keys(SPEC.uniforms).filter(n => n !== 'mvp')

function manualFrames() {
  let scheduled = null
  const requestFrame = (cb) => { scheduled = cb; return () => { if (scheduled === cb) scheduled = null } }
  return {
    requestFrame,
    tick(ts) { const c = scheduled; scheduled = null; c?.(ts) },
  }
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] }

/** Boot a WG renderer with K commands; return the tick/record handles. */
async function boot(K) {
  const gpu = createCountingGPU()
  // the counting facade omits a few rarely-hit diagnostics methods — the
  // bench SPEC touches none of them per frame; patch the boot surface
  const quiet = Object.assign(gpu, {
    textureInfo: () => ({ width: 8, height: 8, format: 'rgba8unorm', layers: 0 }),
    setCanvasClearColor: () => {},
    installTimer: () => null,
  })
  const frames = manualFrames()
  let recordMs = 0
  const r = await createWebGpuRenderer({
    canvas: fakeCanvas(),
    createGPU: async () => quiet,
    sliceArenaBytes: 1 << 20,
    observeResize: false,
    requestFrame: frames.requestFrame,
    now: () => 0,
  })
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
      mvp[0] = Math.sin(ts * 0.001) * 2 // mutate → uploads every frame
      const t0 = performance.now()
      frames.tick(ts)
      return performance.now() - t0
    },
    getRecordMs: () => recordMs,
    getTotalCalls: () => quiet.totalCalls,
    stop: () => r.stop(),
  }
}

async function runRow(K, framesN = FRAMES, runs = RUNS) {
  const full = [], recs = []
  for (let run = 0; run < runs; run++) {
    const b = await boot(K)
    for (let i = 0; i < 20; i++) b.tick(i * 16) // warmup
    const times = [], rec = []
    for (let i = 0; i < framesN; i++) {
      const dt = b.tick((20 + i) * 16)
      if (i >= 40) { times.push(dt); rec.push(b.getRecordMs()) } // skip the settled head
    }
    full.push(median(times))
    recs.push(median(rec))
    b.stop()
  }
  const f = median(full), rec = median(recs)
  return { K, full: f, record: rec, exec: f - rec }
}

console.log(`kit-load-wg-228m: the WG-leg CPU under high load (counting GPU, ${FRAMES} frames × ${RUNS} runs, medians)`)
const rows = []
for (const K of KS) rows.push(await runRow(K))
console.log('')
for (const r of rows) {
  console.log(`K=${String(r.K).padStart(4)}  frame ${r.full.toFixed(3)}ms  record ${r.record.toFixed(3)}ms  execute ${r.exec.toFixed(3)}ms  per-cmd ${(r.full / r.K * 1000).toFixed(1)}µs`)
}
const k512 = rows[rows.length - 1], k256 = rows[rows.length - 2]
console.log(`\nMARGINAL per-command: ${(1000 * (k512.full - k256.full) / 256).toFixed(1)}µs (256→512 slope)`)
// the boot+1-frame call total (the quiet facade's counter)
const snapBoot = await boot(256)
snapBoot.tick(0)
const snap = snapBoot.getTotalCalls()
snapBoot.stop()
console.log(`facade calls, boot+1 frame, K=256: ${snap}`)
