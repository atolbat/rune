/**
 * kit-load-228j.mjs — Task 228j: the LIBRARY load bench (the user's target:
 * «the library, on average −30% under high load» — not the demo).
 *
 * The demo barely loads the render core (6 draws/frame, dragCpu 0.2-0.6ms).
 * Under HIGH LOAD (K commands recorded+executed per frame) the library's own
 * CPU path is the cost: command.record → arena writes → tape emit → walker →
 * uniform memo/upload dispatch → noop-GL draw calls. This bench drives the
 * REAL createWebGL2Renderer (createGL injection — the idleSkip.test.ts boot
 * shape) against a QUIET GL: per-frame GL calls are counting no-ops so the
 * measurement is the library's CPU, not string-recording overhead (the
 * createRecordingGL calls[] array would measure string pushes).
 *
 * The uniform values mutate every frame (u_mvp[0] = sin(t)) — the record side
 * always writes (by design) and the executor's dirty memos always upload: the
 * sustained-load shape.
 *
 * Metrics per K: full-frame wall ms (median of runs), the record phase ms
 * (measured inside the frame callback), the marginal per-command µs
 * ((t(K2)-t(K1))/(K2-K1)) — the improvement target is the K=512 row's mean.
 *
 * Usage: bun scripts/kit-load-228j.mjs [--frames N] [--runs N]
 */
import { createWebGL2Renderer } from '../packages/gl/src/index.ts'
import { createRecordingGL } from '@rune/webgl2'

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? +process.argv[i + 1] : def
}
const FRAMES = arg("frames", 480)
const RUNS = arg("runs", 9)
const ksIdx = process.argv.indexOf('--ks')
const KS = ksIdx >= 0 && process.argv[ksIdx + 1] ? process.argv[ksIdx + 1].split(',').map(Number) : [1, 64, 256, 512]
const specIdx = process.argv.indexOf('--spec')
const SPECMODE = specIdx >= 0 && process.argv[specIdx + 1] ? process.argv[specIdx + 1] : 'full'

// ── the quiet GL: creation/query calls stay real (ids, locations), every
// per-frame call becomes a counting no-op ────────────────────────────────────
function quietGL() {
  const recording = createRecordingGL()
  const counts = new Map()
  const keep = /^(create|delete|get|is|query|check|make|compile)/
  const quiet = {}
  for (const key of Object.keys(recording.gl)) {
    const fn = recording.gl[key]
    if (typeof fn !== 'function' || keep.test(key)) { quiet[key] = fn; continue }
    quiet[key] = (..._a) => { counts.set(key, (counts.get(key) ?? 0) + 1) }
  }
  quiet.__counts = counts
  return quiet
}

function fakeCanvas() {
  return { clientWidth: 800, clientHeight: 600, width: 800, height: 600 }
}

// the loaded command shape: THE REALISTIC COMMAND — 16 uniform fields
// (4 mat4 + 5 vec4 + 4 vec3 + 2 float + 1 int, ~80 lanes — the demo's mesh
// carries ~20 fields incl. the 4 CSM matrices; the 5-field shape under
// weights the arena cost), 512 indexed vertices
const SPEC = {
  id: 'load',
  shader: {
    glsl: {
      vertex: `#version 300 es
in vec3 a_pos;
uniform mat4 u_mvp;
uniform mat4 u_model;
uniform mat4 u_s0;
uniform mat4 u_s1;
uniform mat4 u_s2;
uniform mat4 u_s3;
uniform vec4 u_tint;
uniform vec4 u_cascA;
uniform vec4 u_cascB;
uniform vec4 u_info;
uniform vec4 u_taa;
uniform vec3 u_light;
uniform vec3 u_camPos;
uniform vec3 u_cascMix;
uniform vec3 u_fog;
uniform float u_alpha;
uniform float u_radius;
uniform int u_mode;
void main(){ gl_Position = u_mvp * (u_model * vec4(a_pos, 1.0)); }`,
      fragment: `#version 300 es
precision highp float;
uniform vec4 u_tint;
uniform vec3 u_light;
uniform float u_alpha;
out vec4 o;
void main(){ o = vec4(u_tint.rgb * u_light, u_tint.a * u_alpha); }`,
    },
    wgsl: `@vertex fn v(@location(0) p:vec3<f32>)->@builtin(position) vec4<f32>{return vec4<f32>(p,1.)}@fragment fn f()->@location(0) vec4<f32>{return vec4<f32>(1.)}`,
  },
  attributes: { a_pos: { data: tri(512), size: 3 } },
  indices: { data: idx(512) },
  count: 512,
  uniforms: {
    u_mvp: (p) => p.mvp,
    u_model: (p) => p.model,
    u_s0: (p) => p.s0,
    u_s1: (p) => p.s1,
    u_s2: (p) => p.s2,
    u_s3: (p) => p.s3,
    u_tint: (p) => p.tint,
    u_cascA: (p) => p.cascA,
    u_cascB: (p) => p.cascB,
    u_info: (p) => p.info,
    u_taa: (p) => p.taa,
    u_light: (p) => p.light,
    u_camPos: (p) => p.camPos,
    u_cascMix: (p) => p.cascMix,
    u_alpha: (p) => p.alpha,
    u_radius: (p) => p.radius,
    u_mode: 2,
  },
}
function mat16(seed) {
  const a = new Float32Array(16)
  for (let i = 0; i < 16; i++) a[i] = seed + i * 0.01
  return a
}
const mvp = new Float32Array(16); mvp[0] = mvp[5] = mvp[10] = mvp[15] = 1
const model = mat16(1)
const s0 = mat16(2), s1 = mat16(3), s2 = mat16(4), s3 = mat16(5)
const tint = new Float32Array([1, 0.5, 0.2, 1])
const cascA = new Float32Array([10, 20, 30, 40])
const cascB = new Float32Array([50, 60, 70, 80])
const info = new Float32Array([1, 2, 1024, 0])
const taa = new Float32Array([0.9, 1, 900, 1])
const light = new Float32Array([0.7, 0.6, 0.5])
const camPos = new Float32Array([0, 5, 40])
const cascMix = new Float32Array([0.1, 0.2, 0.3])
const PROPS = { mvp, model, s0, s1, s2, s3, tint, cascA, cascB, info, taa, light, camPos, cascMix, alpha: 0.8, radius: 0.5 }

// the phase-split specs: 'full' (closures — the demo's shape), 'nouni'
// (no uniforms at all — record = the tape emit only), 'static' (the same
// values, but static arrays — no closure calls per field)
const UNI = SPEC.uniforms
if (SPECMODE === 'nouni') SPEC.uniforms = {}
else if (SPECMODE === 'static') {
  SPEC.uniforms = { u_mvp: mvp, u_model: model, u_s0: s0, u_s1: s1, u_s2: s2, u_s3: s3, u_tint: tint, u_cascA: cascA, u_cascB: cascB, u_info: info, u_taa: taa, u_light: light, u_camPos: camPos, u_cascMix: cascMix, u_alpha: 0.8, u_radius: 0.5, u_mode: 2 }
  void UNI
}

// Task 228l — the stable-ref contract mode: every bench field but u_mvp
// returns a fixed reference with never-mutating content (see the arrays
// below) — the contract's honest opt-in. u_mvp's content mutates every
// frame (the sustained-load shape above) — it keeps the real scan.
if (process.argv.includes('--stable')) {
  SPEC.stableUniforms = Object.keys(SPEC.uniforms).filter(n => n !== 'u_mvp')
}
if (process.argv.includes('--frozen')) {
  SPEC.frozenUniforms = Object.keys(SPEC.uniforms).filter(n => n !== 'u_mvp')
}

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

function manualFrames() {
  let scheduled = null
  const requestFrame = (c) => { scheduled = c; return () => { if (scheduled === c) scheduled = null } }
  return { requestFrame, tick(ts) { const c = scheduled; scheduled = null; c?.(ts) } }
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] }

/** Boot a renderer with K commands; return { tick, recordMs (last frame avg) }. */
function boot(K) {
  const gl = quietGL()
  const frames = manualFrames()
  let recordMs = 0
  const r = createWebGL2Renderer({
    canvas: fakeCanvas(),
    createGL: () => gl,
    observeResize: false,
    requestFrame: frames.requestFrame,
    now: () => 0,
    arenaFloats: 1 << (process.env.KIT_ARF ? +process.env.KIT_ARF : 19), // 512K floats — K=512 × 17 fields × the slot padding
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
    stop: () => r.stop(),
  }
}

function runRow(K, framesN = FRAMES, runs = RUNS) {
  let full = [], recs = []
  for (let run = 0; run < runs; run++) {
    const b = boot(K)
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

console.log(`kit-load-228j: the library CPU under high load (quiet GL, ${FRAMES} frames × ${RUNS} runs, medians)`)
const rows = []
for (const K of KS) rows.push(runRow(K))
const k512 = rows[rows.length - 1], k256 = rows[rows.length - 2]
console.log('')
for (const r of rows) {
  console.log(`K=${String(r.K).padStart(4)}  frame ${r.full.toFixed(3)}ms  record ${r.record.toFixed(3)}ms  execute ${r.exec.toFixed(3)}ms  per-cmd ${(r.full / r.K * 1000).toFixed(1)}µs`)
}
console.log(`\nMARGINAL per-command: ${(1000 * (k512.full - k256.full) / 256).toFixed(1)}µs (256→512 slope), ${(1000 * (k256.full - rows[1].full) / 192).toFixed(1)}µs (64→256 slope)`)
const SNAP_K = 256
console.log(`GL calls, boot+1 frame, K=${SNAP_K} (sorted): ` + JSON.stringify([...bootQuietSnapshot().entries()].sort((x, y) => y[1] - x[1])))

function bootQuietSnapshot() {
  const gl = quietGL()
  const frames = manualFrames()
  const r = createWebGL2Renderer({ canvas: fakeCanvas(), createGL: () => gl, observeResize: false, requestFrame: frames.requestFrame, now: () => 0, arenaFloats: 1 << (process.env.KIT_ARF ? +process.env.KIT_ARF : 18) })
  const cmds = []
  for (let i = 0; i < SNAP_K; i++) cmds.push(r.command(SPEC))
  r.frame((_ctx, record) => { for (const c of cmds) record(c, PROPS) })
  r.start()
  frames.tick(0)
  r.stop()
  return gl.__counts
}
