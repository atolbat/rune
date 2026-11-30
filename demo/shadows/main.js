// demo/shadows (Task 227) — sun shadows over the HalfFloat chain with the
// technique ladder switchable live (?tech=pcf|pcss|vsm|csm, ?taa=1, ?debug=cascade):
//   shadow pass  — the depth encoder (front-face culled, the casters' EXIT
//                  depths) into a 2048² rgba16float surface. The CSM tech
//                  draws the scene ×3 into the atlas 2×2 quadrants: the
//                  per-cascade ortho fit around the camera frustum slices +
//                  the texel snapping (the MS DX-techarts formula).
//   blur pass    — the VSM tech only: the separable 9-tap Gaussian X/Y
//                  ping-pong over (mean, mean²) rgba16float surfaces.
//   mesh pass    — forward shading, the tech branches in the FS:
//                  pcf  — the 12-tap Vogel disk (L4) + the slope bias (L1)
//                         + the normal offset (L2);
//                  pcss — the blocker search → the similar-triangles
//                         penumbra → the variable-radius Vogel (L8);
//                  vsm  — the Chebyshev inequality on the blurred map (L7);
//                  csm  — the cascade pick by the linear view depth (L5)
//                         + the Vogel compare inside the atlas quadrant,
//                         with the red/green/blue debug tint (?debug=cascade).
//   resolve pass — the TAA overlay (?taa=1, L9): the ping-pong history +
//                  the previous-VP reprojection (the mesh writes the linear
//                  view depth into the HDR alpha) + the neighborhood clamp.
//   compose      — ACES tonemap → the canvas (one canvas pass per frame).
// The HalfFloat surface format (SurfaceOptions.format) is the HDR chain's
// own currency; the pixel-ladder sample counts clamp honestly (WG {1,4}).
import { createWebGpuRenderer, createWebGL2Renderer } from '../../dist/rune.esm.js?v=232'
import { createLightFrame, lightOrthoVP, createFrequencyArena, mat4LookAt, mat4Multiply, mat4Perspective } from '../../dist/rune-kit.esm.js?v=232'
import { cube } from '../../dist/rune.esm.js?v=232'
import {
  shadowDepthShadersGL, shadowDepthWGSL, shadowDepthCsmShadersGL, shadowDepthCsmWGSL,
  meshShadersGL, meshShadersWG, blurShadersGL, blurWGSL, resolveShadersGL, resolveWGSL,
  composeFS_GLSL, composeWGSL,
} from './shaders.js?v=232'

const MODE_NAMES = { webgl2: 'WebGL2', webgpu: 'WebGPU' }
const PARAMS = new URLSearchParams(location.search)
// SHADOW_SIZE / HDR_SIZE are mutable quality-tier vars (set in applyQuality())
const EXPOSURE = 0.9
const BOX_COUNT = Math.max(1, Math.min(48, Number(PARAMS.get('boxes')) || 24))
const TECH_LIST = ['pcf', 'pcss', 'vsm', 'csm']
// MUTABLE technique state — the buttons set these and re-boot (the field
// log: seven boots all tech=pcf while the URL had accumulated tech=csm —
// the old consts never let a click take effect without a full reload)
let TECH = TECH_LIST.includes(PARAMS.get('tech')) ? PARAMS.get('tech') : 'pcf'
let TAA = PARAMS.get('taa') === '1'
let DEBUG_CASCADE = PARAMS.get('debug') === 'cascade'
const TECH_ID = { pcf: 0, pcss: 1, vsm: 2, csm: 3 }
// THE QUALITY TIER: auto → low on the coarse-pointer / small screens (the
// field phone: 360×664 @ DPR 3 — the full 2048² shadow + 900² HDR + the
// full-DPR canvas was the reported "слишком медленно"). ?q=low|high|auto.
const QUALITY_PARAM = PARAMS.get('q')
let QUALITY = QUALITY_PARAM === 'low' || QUALITY_PARAM === 'high'
  ? QUALITY_PARAM
  : ((typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) || (typeof screen !== 'undefined' && Math.min(screen.width, screen.height) < 700) ? 'low' : 'high')
let SHADOW_SIZE = 2048
let HDR_SIZE = 900
let DPR_CAP = 2
function applyQuality() {
  if (QUALITY === 'low') { SHADOW_SIZE = TECH === 'vsm' ? 1024 : 2048; HDR_SIZE = 600; DPR_CAP = 1.5 }
  else { SHADOW_SIZE = 2048; HDR_SIZE = 900; DPR_CAP = 2 }
}
applyQuality()
// the demo's fixed cascade splits over the camera frustum [0.1..100]:
// the near slice owns the boxes, the far one owns the long shadow tails
const CASCADE_SPLITS = [0.1, 6, 18, 60]

const democtl = { pause() {}, resume() {} }
const shell = window.RuneDemoShell.mount({
  title: 'rune — shadows · HDR',
  desc: 'Sun shadows, the technique ladder: PCF / PCSS / VSM / CSM (+TAA) over a HalfFloat shadow map, both backends.',
  hint: 'DRAG — orbit · wheel — zoom · the buttons below switch the technique.',
  defaults: { mode: PARAMS.get('mode') === 'webgl2' ? 'webgl2' : 'webgpu' },
  onPause() { democtl.pause() },
  onResume() { democtl.resume() },
  onMode(mode) {
    // THE BOOT DEBOUNCE (227o): the field's rapid tech clicks re-booted the
    // renderer 12 times in 23 s — the mobile GL driver dropped the context
    // twice ("WebGL context lost"). Trailing 350 ms: the last click wins.
    const next = mode === 'webgl2' ? 'webgl2' : 'webgpu'
    if (this._bootTimer) clearTimeout(this._bootTimer)
    this._bootTimer = setTimeout(() => { bootChain = bootChain.then(() => boot(next)) }, 350)
  },
})

// ── the technique switcher (mounted once; a click re-boots with the new
//    URL state so the field can share the exact configuration) ──
function refreshTechBar() {
  for (const b of document.querySelectorAll('#tech-bar button')) {
    const t = b.dataset.tech
    if (t === 'q') { b.textContent = `Q·${QUALITY.toUpperCase()}`; continue }
    const on = t === TECH || (t === 'taa' && TAA) || (t === 'debug' && DEBUG_CASCADE)
    b.style.background = on ? '#2a6f9f' : '#1a2030'
    b.style.color = on ? '#fff' : '#9fc'
  }
}
{
  const bar = document.createElement('div')
  bar.id = 'tech-bar'
  bar.style.cssText = 'position:fixed;bottom:10px;left:50%;transform:translateX(-50%);display:flex;gap:6px;z-index:50;flex-wrap:wrap;justify-content:center;max-width:96vw'
  const mkBtn = (label, tech, title) => {
    const b = document.createElement('button')
    b.textContent = label
    b.dataset.tech = tech
    b.title = title
    b.style.cssText = 'padding:4px 10px;border-radius:6px;border:1px solid #456;background:#1a2030;color:#9fc;font:600 11px system-ui;cursor:pointer'
    b.onclick = () => {
      const u = new URL(location)
      if (tech === 'taa') { TAA = !TAA; u.searchParams.set('taa', TAA ? '1' : '0') }
      else if (tech === 'debug') { DEBUG_CASCADE = !DEBUG_CASCADE; u.searchParams.set('debug', DEBUG_CASCADE ? 'cascade' : 'none') }
      else if (tech === 'q') { QUALITY = QUALITY === 'low' ? 'high' : 'low'; applyQuality(); u.searchParams.set('q', QUALITY) }
      else { TECH = tech; u.searchParams.set('tech', tech) }
      history.replaceState(null, '', u)
      bootChain = bootChain.then(() => boot(shell.mode))
    }
    bar.append(b)
  }
  for (const t of TECH_LIST) mkBtn(t.toUpperCase(), t, `the ${t} technique`)
  mkBtn('TAA', 'taa', 'the temporal accumulation overlay (L9)')
  mkBtn('CASDEBUG', 'debug', 'tint the CSM cascades')
  mkBtn(`Q·${QUALITY.toUpperCase()}`, 'q', 'the quality tier: shadow/HDR size + DPR cap')
  document.body.append(bar)
}
refreshTechBar()

let active = null
let bootSeq = 0
// the boot mutex: the buttons fire-and-forget — overlapping async boots
// raced the recorder (the field's `null (reading 'record')` storms); chain
// them — a click during a boot just updates the module state, the queued
// boot reads the LATEST TECH/TAA/QUALITY
let bootChain = Promise.resolve()
let yaw = 0.7
let pitch = 0.5
let radius = 15
let dragging = false
let lastX = 0
let lastY = 0

shell.log.info(`WebGPU: ${typeof navigator !== 'undefined' && 'gpu' in navigator ? 'present' : 'missing'} · WebGL2: ${typeof WebGL2RenderingContext !== 'undefined' ? 'present' : 'missing'}`)
await boot(shell.mode)

async function boot(mode) {
  const seq = ++bootSeq
  applyQuality()
  refreshTechBar()
  if (active !== null) {
    try { active.stop() } catch { /* the context may have died with the canvas */ }
    active = null
  }
  shell.slot.replaceChildren()
  const canvas = document.createElement('canvas')
  canvas.id = 'canvas'
  shell.slot.append(canvas)
  shell.log.event(`Booting: ${MODE_NAMES[mode] ?? mode} · tech=${TECH}${TAA ? '+taa' : ''} · q=${QUALITY} (shadow ${SHADOW_SIZE}², hdr ${HDR_SIZE}², dpr≤${DPR_CAP})`)
  try {
    if (mode === 'webgpu') {
      if (typeof navigator === 'undefined' || !('gpu' in navigator)) throw new Error('WebGPU is not available in this browser — switch the toggle to WebGL2')
      active = await bootWebGPU(canvas, seq)
    } else {
      active = bootWebGL2(canvas, seq)
    }
  } catch (error) {
    if (seq !== bootSeq) return
    shell.setBadge('startup failed', 'err')
    shell.log.error(`boot failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
    return
  }
  if (seq !== bootSeq) { try { active.stop(); active.dispose() } catch { /* already gone */ } ; return }
  shell.setBadge(MODE_NAMES[mode] ?? mode, mode === 'webgpu' ? 'gpu' : 'gl')
  shell.markReady()
}

// ── the geometry: prims cube() (the library's own windings) merged into one soup ──

function buildScene() {
  const c = cube(0.5) // 1×1×1, 36 verts, correct outward windings + normals
  const positions = []
  const normals = []
  const colors = []
  // the ground: a thin wide slab (the cube's shape scaled), top face +Y
  const emitScaled = (cx, cy, cz, sx, sy, sz, r, g, b, skipBottom = false) => {
    for (let i = 0; i < c.vertexCount; i++) {
      // NO BOX BOTTOMS (227n): the -Y face is a back face for the
      // front-culled depth pass and writes ground-level depth into the
      // footprint interior — the base taps read it as lit: the base line.
      // Never visible (coplanar with the ground, the camera never dips
      // below y=0) — skipped for the boxes; the ground keeps its own.
      if (skipBottom && c.normals[i * 3 + 1] < -0.5) continue
      positions.push(c.positions[i * 3] * sx + cx, c.positions[i * 3 + 1] * sy + cy, c.positions[i * 3 + 2] * sz + cz)
      normals.push(c.normals[i * 3], c.normals[i * 3 + 1], c.normals[i * 3 + 2])
      colors.push(r, g, b)
    }
  }
  emitScaled(0, -0.05, 0, 40, 0.1, 40, 0.55, 0.52, 0.5, true)
  let seed = 42
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  for (let i = 0; i < BOX_COUNT; i++) {
    const ring = 1 + (i % 3)
    const ang = (i / BOX_COUNT) * Math.PI * 2 + rand() * 0.4
    const dist = 2.5 + ring * 2.8 + rand() * 1.4
    const h = 0.8 + rand() * 2.2
    const warm = 0.35 + rand() * 0.45
    emitScaled(Math.cos(ang) * dist, h / 2, Math.sin(ang) * dist, 0.7 + rand() * 0.5, h, 0.7 + rand() * 0.5, warm, 0.42 + rand() * 0.25, 0.4 + rand() * 0.3, true)
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    vertexCount: positions.length / 3,
  }
}

// the CSM encoder's geometry: the scene ×3, one section per cascade, with a
// per-vertex cascade index — ONE draw fills all three atlas quadrants (and
// ONE clear keeps them)
function buildSceneCsm(scene) {
  const positions = new Float32Array(scene.positions.length * 3)
  const cascades = new Float32Array(scene.vertexCount * 3)
  for (let k = 0; k < 3; k++) {
    positions.set(scene.positions, k * scene.positions.length)
    cascades.fill(k, k * scene.vertexCount, (k + 1) * scene.vertexCount)
  }
  return { positions, cascades, count: scene.vertexCount * 3 }
}

// ── the small mat4 kit the demo needs beyond rune-kit's exports ──

function mat4Ortho(out, l, r, b, t, n, f) {
  out.fill(0)
  out[0] = 2 / (r - l)
  out[5] = 2 / (t - b)
  out[10] = -2 / (f - n)
  out[12] = -(r + l) / (r - l)
  out[13] = -(t + b) / (t - b)
  out[14] = -(f + n) / (f - n)
  out[15] = 1
}

function mat4Identity(out) {
  out.fill(0)
  out[0] = out[5] = out[10] = out[15] = 1
}

function mat4Invert(out, m) {
  const a = m
  const i = new Float32Array(16)
  i[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10]
  i[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10]
  i[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9]
  i[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9]
  i[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10]
  i[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10]
  i[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9]
  i[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9]
  i[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6]
  i[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6]
  i[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5]
  i[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5]
  i[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6]
  i[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6]
  i[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5]
  i[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5]
  const det = a[0] * i[0] + a[1] * i[4] + a[2] * i[8] + a[3] * i[12]
  if (Math.abs(det) < 1e-10) { mat4Identity(out); return }
  for (let k = 0; k < 16; k++) out[k] = i[k] / det
}

const vecNormalize = v => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}
const vecCross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
function mat4Vec4(m, v) {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12] * v[3],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13] * v[3],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * v[3],
    m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * v[3],
  ]
}

// THE CASCADE BUILD (L5): the camera frustum slices → the light-space ortho
// bounds → THE TEXEL SNAPPING (the MS DX-techarts «Moving the Light in
// Texel-Sized Increments»: floor/ceil the XY bounds to the world-units-
// per-texel grid) → the quadrant remap composed into the final mat
function buildCascades(csmMats, dx, dy, dz, eye, aspect) {
  const target = [0, 1, 0]
  const up = [0, 1, 0]
  const fwd = vecNormalize([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]])
  const right = vecNormalize(vecCross(fwd, up))
  const upv = vecCross(right, fwd)
  const ln = vecNormalize([dx, dy, dz]) // the direction TO the light
  const viewV = new Float32Array(16)
  const projV = new Float32Array(16)
  const qm = new Float32Array(16)
  const mvp = new Float32Array(16)
  const tanHalf = Math.tan(Math.PI / 8)
  for (let k = 0; k < 3; k++) {
    const n0 = CASCADE_SPLITS[k]
    const f0 = CASCADE_SPLITS[k + 1]
    const corners = []
    for (const z of [n0, f0]) {
      const c = [eye[0] + fwd[0] * z, eye[1] + fwd[1] * z, eye[2] + fwd[2] * z]
      const h = tanHalf * z
      const w = h * aspect
      for (const sy of [-1, 1]) for (const sx of [-1, 1]) {
        corners.push([
          c[0] + right[0] * w * sx + upv[0] * h * sy,
          c[1] + right[1] * w * sx + upv[1] * h * sy,
          c[2] + right[2] * w * sx + upv[2] * h * sy,
        ])
      }
    }
    // the light camera looks from the sun side toward the slice center
    const center = [eye[0] + fwd[0] * (n0 + f0) / 2, eye[1] + fwd[1] * (n0 + f0) / 2, eye[2] + fwd[2] * (n0 + f0) / 2]
    const eyeL = [center[0] + ln[0] * 30, center[1] + ln[1] * 30, center[2] + ln[2] * 30]
    mat4LookAt(viewV, eyeL[0], eyeL[1], eyeL[2], center[0], center[1], center[2], 0, 1, 0)
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const p of corners) {
      const v = mat4Vec4(viewV, [p[0], p[1], p[2], 1])
      minX = Math.min(minX, v[0] / v[3]); maxX = Math.max(maxX, v[0] / v[3])
      minY = Math.min(minY, v[1] / v[3]); maxY = Math.max(maxY, v[1] / v[3])
      minZ = Math.min(minZ, v[2] / v[3]); maxZ = Math.max(maxZ, v[2] / v[3])
    }
    // THE CONSTANT EXTENT + THE CENTER SNAP (227m): the fit AABB's extent
    // changed with the camera every frame — each cascade's texel size
    // breathed and the shadow edges shimmered hard, the far cascade the
    // worst (the tiniest texels). The extent is now CONSTANT per split
    // (the slice's full world diagonal + the seam margin — camera-stable),
    // and only the CENTER snaps to the texel grid: same texel size every
    // frame, sub-texel center motion quantized away.
    const ext = (f0 - n0) * tanHalf * Math.SQRT2 * (1 + 2 * aspect * aspect) ** 0.5 + 3
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const wt = ext / (SHADOW_SIZE / 2)
    const sx = Math.round(cx / wt) * wt
    const sy = Math.round(cy / wt) * wt
    minX = sx - ext; maxX = sx + ext
    minY = sy - ext; maxY = sy + ext
    mat4Ortho(projV, minX, maxX, minY, maxY, -maxZ - 2, -minZ + 2)
    mat4Multiply(mvp, projV, viewV)
    // the atlas quadrant remap: the NDC [-1,1] → the quadrant's ndc
    const qx0 = (k % 2) * 0.5
    const qy0 = Math.floor(k / 2) * 0.5
    qm.fill(0)
    qm[0] = 0.5; qm[5] = 0.5; qm[10] = 1; qm[15] = 1
    qm[12] = 2 * qx0 - 0.5
    qm[13] = 2 * qy0 - 0.5
    mat4Multiply(csmMats[k], qm, mvp)
  }
}

async function bootWebGPU(canvas, seq) {
  const renderer = await createWebGpuRenderer({
    canvas,
    clear: { color: [0.06, 0.07, 0.1, 1], depth: 1 },
    observeResize: false,
    drawRing: 4,
    dpr: DPR_CAP, // the quality tier caps the canvas resolution (the compose/resolve fill)
    onGpuError: (message) => { shell.log.error(`GPU: ${message}`) },
  })
  return wire(renderer, canvas, seq)
}

function bootWebGL2(canvas, seq) {
  const renderer = createWebGL2Renderer({
    canvas,
    clear: { color: [0.06, 0.07, 0.1, 1], depth: 1 },
    observeResize: false,
    drawRing: 4,
    dpr: DPR_CAP,
    onGlError: (message) => { shell.log.error(`GL: ${message}`) },
  })
  return wire(renderer, canvas, seq)
}

function wire(renderer, canvas, seq) {
  // THE PER-BOOT SNAPSHOT (227m): closure-local — the OLD renderer's frame
  // callback keeps reading ITS OWN boot's tech until it dies, whatever the
  // module TECH becomes at click-time (a module-level snapshot was rewritten
  // by the next boot — the exact race it existed to kill; the CLICKS gate
  // caught it live).
  const wireTech = TECH
  const wireTaa = TAA
  const scene = buildScene()
  const isWG = renderer.gpu !== undefined && renderer.gpu !== null

  const shadowSurf = renderer.surface({
    width: SHADOW_SIZE,
    height: SHADOW_SIZE,
    depth: true,
    format: 'rgba16float',
    color: [1, 1, 1, 1],
  })
  const hdrSurf = renderer.surface({
    width: HDR_SIZE,
    height: HDR_SIZE,
    depth: true,
    format: 'rgba16float',
    color: [0, 0, 0, 1],
  })
  // the VSM tech: the blur ping-pong (mean, mean²) surfaces
  let blurA = null, blurB = null
  if (TECH === 'vsm') {
    blurA = renderer.surface({ width: SHADOW_SIZE, height: SHADOW_SIZE, format: 'rgba16float', color: [1, 1, 1, 1] })
    blurB = renderer.surface({ width: SHADOW_SIZE, height: SHADOW_SIZE, format: 'rgba16float', color: [1, 1, 1, 1] })
  }
  // the TAA overlay: the resolve ping-pong history
  let resA = null, resB = null
  if (TAA) {
    resA = renderer.surface({ width: HDR_SIZE, height: HDR_SIZE, format: 'rgba16float', color: [0, 0, 0, 1] })
    resB = renderer.surface({ width: HDR_SIZE, height: HDR_SIZE, format: 'rgba16float', color: [0, 0, 0, 1] })
  }
  shell.log.info(`surfaces: shadow rgba16float ${SHADOW_SIZE}²${TECH === 'vsm' ? ' · blur ×2' : ''} · HDR rgba16float ${HDR_SIZE}²${TAA ? ' · resolve ×2' : ''} → ACES → canvas`)

  // THE LIGHTFRAME ABI over the shared FrequencyArena — the writers land in
  // the frame zone, the uniform resolvers read the same slots back.
  const freq = createFrequencyArena()
  const sun = createLightFrame(freq, 'sun')
  sun.setColor(1.0, 0.92, 0.75, 0.3)
  sun.setParams(1 / SHADOW_SIZE, 0.0015, 1, 1.2)
  const lightDirOut = new Float32Array(4)
  const lightColOut = new Float32Array(4)
  const lightMvpOut = new Float32Array(16)
  const lightVP = new Float32Array(16)

  const attrs = { position: { data: scene.positions, size: 3 }, normal: { data: scene.normals, size: 3 }, acolor: { data: scene.colors, size: 3 } }
  const csmGeo = TECH === 'csm' ? buildSceneCsm(scene) : null
  // u_mode: x = the slope-bias factor (SMALL — the front-face cull owns
  // the acne; a fat slope term lifts the compare threshold at the silhouette
  // and lights the receiver's shadow edge: the base lit-line), y = the LIVE
  // filter texel (radii in texels → world-constant across tiers), z = the
  // constant depth bias, w = the pcf radius
  const modeVec = new Float32Array([0.3, 1 / SHADOW_SIZE, 0.0002, 0.5])
  // u_mode2: x = the normal-offset scale (HALF a shadow-map texel — the
  // Evergine texel rule; the lift must not slide the ground's lookup past
  // the silhouette at the box bases: the base lit-line's other half),
  // y = the cascade debug tint
  const mode2Vec = new Float32Array([1.4 * (32 / SHADOW_SIZE), DEBUG_CASCADE ? 1 : 0, 0, 0])
  // u_tech: x = the mode id, y = the light world diameter (the PCSS),
  // z = the VSM variance epsilon, w = the max penumbra texels
  const techVec = new Float32Array([TECH_ID[TECH], 0.28, 3e-5, 14])
  // u_csmInfo: x/y = the camera near/far (the linear view depth), z = the
  // light ortho extent (the PCSS uv scale), w = the WG y-flip flag
  const csmInfoVec = new Float32Array([0.1, 100, 32, isWG ? 1 : 0])
  const csmMats = [new Float32Array(16), new Float32Array(16), new Float32Array(16)]
  for (const m of csmMats) mat4Identity(m)
  // the TAA uniforms
  const taVec = new Float32Array([0, 0.1, 100, isWG ? 1 : 0])
  const invVP = new Float32Array(16)
  const prevVP = new Float32Array(16)
  mat4Identity(prevVP)
  let frameIdx = 0

  const readVec = (slot, out) => {
    for (let i = 0; i < 4; i++) out[i] = freq.frame.readFloat(slot, i)
    return out
  }
  const readMat = (slot, out) => {
    for (let i = 0; i < 16; i++) out[i] = freq.frame.readFloat(slot, i)
    return out
  }

  // the shadow depth encoder — one command, one record per frame
  const shadowCmd = TECH === 'csm'
    ? renderer.command({
        shader: isWG ? { wgsl: shadowDepthCsmWGSL() } : { glsl: shadowDepthCsmShadersGL() },
        attributes: { position: { data: csmGeo.positions, size: 3 }, cascade: { data: csmGeo.cascades, size: 1 } },
        uniforms: { u_csm0: () => csmMats[0], u_csm1: () => csmMats[1], u_csm2: () => csmMats[2] },
        pipeline: { raster: { cull: 'front' } },
        count: csmGeo.count,
      })
    : renderer.command({
        shader: isWG ? { wgsl: shadowDepthWGSL() } : { glsl: shadowDepthShadersGL() },
        attributes: { position: { data: scene.positions, size: 3 } },
        uniforms: { u_mvp: () => readMat(sun.shadowMat, lightMvpOut) },
        // FRONT-FACE CULLING (the classic self-shadow cure; the MS
        // DX-techarts caveat — the depth disparity at hard edges shrinks —
        // is covered by the normal-offset + the slope bias doing the fine
        // work)
        pipeline: { raster: { cull: 'front' } },
        count: scene.vertexCount,
      })
  // the forward-shaded mesh — the tech branches in the FS; the WG uniform
  // struct order MUST match the key order below
  const meshTexId = TECH === 'vsm' ? blurB.texture.textureId : shadowSurf.texture.textureId
  const meshCmd = renderer.command({
    shader: isWG ? { wgsl: meshShadersWG() } : { glsl: meshShadersGL() },
    attributes: attrs,
    uniforms: {
      u_mvp: p => p.mvp,
      u_shadowMat: () => readMat(sun.shadowMat, lightMvpOut),
      u_lightDir: () => readVec(sun.dir, lightDirOut),
      u_lightCol: () => readVec(sun.color, lightColOut),
      u_mode: () => modeVec,
      u_mode2: () => mode2Vec,
      u_tech: () => techVec,
      u_csmInfo: () => csmInfoVec,
      u_csm0: () => csmMats[0],
      u_csm1: () => csmMats[1],
      u_csm2: () => csmMats[2],
    },
    textures: { u_shadowMap: { textureId: meshTexId } },
    count: scene.vertexCount,
  })
  try {
    const sm = (meshCmd).samplers ?? (meshCmd).state?.samplers ?? null
    shell.log.info(`texids: shadow=${shadowSurf.texture.textureId} hdr=${hdrSurf.texture.textureId}${blurA ? ` blurA=${blurA.texture.textureId} blurB=${blurB.texture.textureId}` : ''}`)
    shell.log.info(`mesh samplers=${JSON.stringify(sm?.map?.(s => ({ n: s.name, u: s.unit, t: s.textureId })) ?? sm)}`)
  } catch (e) {
    shell.log.info(`mesh samplers unreadable: ${e instanceof Error ? e.message : String(e)}`)
  }
  const shadowCapture = shadowSurf.capture(shadowCmd)
  const meshCapture = hdrSurf.capture(meshCmd)

  // the VSM blur passes: X then Y, ping-pong shadow → blurA → blurB
  // the blur taps step 1.5 texels of the LIVE map (a ~13-texel kernel —
  // the 227l 2.5-step ≈20-texel kernel rounded every corner and washed the
  // shadows out); the Chebyshev exponent (shaders.js) restores the contrast
  const dirX = new Float32Array([1, 0, 0.6, 0])
  const dirY = new Float32Array([0, 1, 0.6, 0])
  let blurXCmd = null, blurYCmd = null
  if (TECH === 'vsm') {
    const blurShader = isWG ? blurWGSL() : blurShadersGL()
    // the kit's documented surface→surface chain: surface.pass() builds the
    // fullscreen pass ALREADY bound to that surface's target (renderer.pass
    // is canvas-bound — found live: the captures re-bound the canvas
    // mid-command and the untouched targets stayed zero → ambient-black)
    blurXCmd = blurA.pass(blurShader, {
      inputs: { u_src: { textureId: shadowSurf.texture.textureId } },
      uniforms: { u_dir: () => dirX },
    })
    blurYCmd = blurB.pass(blurShader, {
      inputs: { u_src: { textureId: blurA.texture.textureId } },
      uniforms: { u_dir: () => dirY },
    })
  }

  const toneVec = new Float32Array([EXPOSURE, 0, 0, 0])
  const composeShader = isWG ? composeWGSL() : composeFS_GLSL()
  // the TAA resolve passes (the ping-pong) + the two compose entries
  let resolveACmd = null, resolveBCmd = null, composeA = null, composeB = null, composeCmd = null
  if (TAA) {
    const resolveShader = isWG ? resolveWGSL() : resolveShadersGL()
    // surface.pass() — the resolve bound to its ping-pong target (see the VSM note)
    resolveACmd = resA.pass(resolveShader, {
      inputs: { u_hdr: { textureId: hdrSurf.texture.textureId }, u_hist: { textureId: resB.texture.textureId } },
      uniforms: { u_ta: () => taVec, u_invVP: () => invVP, u_prevVP: () => prevVP },
    })
    resolveBCmd = resB.pass(resolveShader, {
      inputs: { u_hdr: { textureId: hdrSurf.texture.textureId }, u_hist: { textureId: resA.texture.textureId } },
      uniforms: { u_ta: () => taVec, u_invVP: () => invVP, u_prevVP: () => prevVP },
    })
    composeA = renderer.pass(composeShader, {
      clear: true,
      inputs: { u_hdr: { textureId: resA.texture.textureId } },
      uniforms: { u_tone: () => toneVec },
    })
    composeB = renderer.pass(composeShader, {
      clear: true,
      inputs: { u_hdr: { textureId: resB.texture.textureId } },
      uniforms: { u_tone: () => toneVec },
    })
  } else {
    composeCmd = renderer.pass(composeShader, {
      clear: true,
      inputs: { u_hdr: { textureId: hdrSurf.texture.textureId } },
      uniforms: { u_tone: () => toneVec },
    })
  }
  if (isWG) {
    // The WGSL conformance gate's input (scripts/scratch-227a.mjs compiles
    // these standalone — the container's WG device compiles shaders even
    // where present/readback dies). All the ACTIVE tech's variants.
    const sources = { shadow: TECH === 'csm' ? shadowDepthCsmWGSL() : shadowDepthWGSL(), mesh: meshShadersWG(), compose: composeWGSL() }
    if (TECH === 'vsm') sources.blur = blurWGSL()
    if (TAA) sources.resolve = resolveWGSL()
    window.__runeShaderSources = sources
    window.__runeDevice = renderer.gpu.device // the audit compiles on the demo's own device
  }

  const view = new Float32Array(16)
  const proj = new Float32Array(16)
  const vp = new Float32Array(16)
  let time = 0
  let shadowTick = 0

  renderer.frame((ctx, record) => {
    time += ctx.dt
    // the sun arcs high enough for long readable shadows
    // THE SHADOW THROTTLE (227p): the light state (the sun arc, the light
    // VP, the cascades) and the shadow-map render are frozen 3 frames out
    // of 4 — the sun at 0.06 rad/s steps 0.004 rad per refresh (invisible),
    // the light-space grid re-rasterizes 4x less often: the crawl and the
    // phone's frame budget both drop. The camera part stays per-frame.
    const shadowFresh = shadowTick % 4 === 0
    if (shadowFresh) {
      // THE ARC IS QUANTIZED (227q): 0.004 rad steps in sync with the
      // 4-frame throttle — the grid is bit-identical between refreshes
      // (zero drift), the rate stays 0.06 rad/s.
      const la = Math.round(time * 15) * 0.004
      const dx = Math.cos(la) * 0.8
      const dy = 0.85
      const dz = Math.sin(la) * 0.8
      sun.setDir(dx, dy, dz)
      // the camera first: the CSM fit needs the eye + the aspect
    const cy = Math.cos(pitch)
    const sy = Math.sin(pitch)
    const eye = [Math.cos(yaw) * radius * cy, 1.8 + radius * sy, Math.sin(yaw) * radius * cy]
    mat4LookAt(view, eye[0], eye[1], eye[2], 0, 1.0, 0, 0, 1, 0)
    mat4Perspective(proj, Math.PI / 4, ctx.aspect, 0.1, 100)
    mat4Multiply(vp, proj, view)

      if (wireTech === 'csm') {
        buildCascades(csmMats, dx, dy, dz, eye, ctx.aspect)
      } else {
        lightOrthoVP(lightVP, -dx, -dy, -dz, 0, 1, 0, 16, 0.5, 45)
        sun.setShadowMat(lightVP)
      }
    }
    // THE FILTER TEXEL IS PER-TECHNIQUE (227n): the plain maps span the
    // whole atlas — texel 1/SHADOW_SIZE; the CSM suv spans ONE QUADRANT —
    // texel 2/SHADOW_SIZE. The 227m single live texel left the CSM kernel
    // sub-texel (0.75 quadrant texels): the far cascade's crawl/blur.
    modeVec[1] = (wireTech === 'csm' ? 2 : 1) / SHADOW_SIZE

    if (globalThis.__loggedMvp !== true) {
      globalThis.__loggedMvp = true
      shell.log.info('lightVP[0..7]=' + Array.from(lightVP.slice(0, 8)).map(v => v.toFixed(3)).join(','))
    }

    if (wireTaa) {
      // THE VSM+TAA BLUR (227m): the TAA branch never recorded the blur
      // passes — the mesh sampled a never-written blurB (WG zero-black) and
      // the Chebyshev test shadowed the whole map footprint: the field's
      // "один здоровый темный квад, вращается". The blur feeds the resolve
      // history too, so it must run every frame regardless of the branch.
      taVec[0] = Math.min(0.9, frameIdx * 0.06)
      mat4Invert(invVP, vp)
      const even = frameIdx % 2 === 0
      if (shadowFresh) {
        record(shadowCapture)
        if (wireTech === 'vsm') {
          record(blurXCmd)
          record(blurYCmd)
        }
      }
      record(meshCapture, { mvp: vp })
      record(even ? resolveACmd : resolveBCmd)
      record(even ? composeA : composeB)
      // the next frame's resolve reprojects against THIS frame's camera
      prevVP.set(vp)
      frameIdx++
    } else if (wireTech === 'vsm') {
      if (shadowFresh) {
        record(shadowCapture)
        record(blurXCmd)
        record(blurYCmd)
      }
      record(meshCapture, { mvp: vp })
      record(composeCmd)
    } else {
      if (shadowFresh) {
        record(shadowCapture)
      }
      record(meshCapture, { mvp: vp })
      record(composeCmd)
    }
    shadowTick++
  })

  const handle = renderer.start()
  attachPointer(canvas)

  // the pixel probe (diagnostics): what landed where after a real frame
  setTimeout(() => {
    void (async () => {
      try {
        const sh = await shadowSurf.read()
        const hd = await hdrSurf.read()
        const at = (d, x, y) => {
          const i = (y * d.width + x) * 4
          return [d.data[i], d.data[i + 1], d.data[i + 2]]
        }
        const p = {
          shadowCenter: at(sh, sh.width >> 1, sh.height >> 1),
          shadowCorner: at(sh, Math.max(1, sh.width >> 4), Math.max(1, sh.height >> 4)),
          hdrCenter: at(hd, hd.width >> 1, hd.height >> 1),
        }
        window.__runeProbe = p
        shell.log.info(`probe ${JSON.stringify(p)}`)
        // the encoder's ground truth: 128² grayscale downsample of the map
        const N = 128
        const step = sh.width / N
        const dump = new Uint8Array(N * N)
        for (let y = 0; y < N; y++) {
          const sy = Math.min(sh.height - 1, Math.round((y + 0.5) * step))
          for (let x = 0; x < N; x++) {
            const sx = Math.min(sh.width - 1, Math.round((x + 0.5) * step))
            const i = (sy * sh.width + sx) * 4
            dump[y * N + x] = sh.data[i] ?? 0
          }
        }
        window.__runeShadowDump = { w: N, h: N, data: dump }
        const dump2 = new Uint8Array(N * N)
        for (let y = 0; y < N; y++) {
          const sy = Math.min(hd.height - 1, Math.round((y + 0.5) * step))
          for (let x = 0; x < N; x++) {
            const sx = Math.min(hd.width - 1, Math.round((x + 0.5) * step))
            const i = (sy * hd.width + sx) * 4
            dump2[y * N + x] = hd.data[i] ?? 0
          }
        }
        window.__runeHdrDump = { w: N, h: N, data: dump2 }
        shell.log.info(`shadow dump ready ${N}²`)
      } catch (e) {
        shell.log.error(`probe failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    })()
  }, 1400)

  function stop() {
    handle.cancel()
    renderer.stop()
    renderer.dispose() // the device + the pipelines die here — the boot-per-click leak fed the field's GPU storms
    canvas.remove() // stormproof: a late rAF of the disposed renderer finds no live DOM canvas
    shadowSurf.dispose()
    hdrSurf.dispose()
    if (blurA) blurA.dispose()
    if (blurB) blurB.dispose()
    if (resA) resA.dispose()
    if (resB) resB.dispose()
  }
  democtl.pause = () => { try { handle.cancel() } catch { /* already dead */ } }
  democtl.resume = () => { void renderer.start() }
  return { stop }
}

function attachPointer(canvas) {
  canvas.style.touchAction = 'none'
  const down = e => {
    dragging = true
    lastX = e.clientX
    lastY = e.clientY
    canvas.setPointerCapture?.(e.pointerId)
  }
  const move = e => {
    if (!dragging) return
    yaw -= (e.clientX - lastX) * 0.006
    pitch = Math.min(1.35, Math.max(0.1, pitch + (e.clientY - lastY) * 0.005))
    lastX = e.clientX
    lastY = e.clientY
  }
  const up = e => {
    dragging = false
    canvas.releasePointerCapture?.(e.pointerId)
  }
  const wheel = e => {
    e.preventDefault()
    radius = Math.min(34, Math.max(6, radius + e.deltaY * 0.02))
  }
  canvas.addEventListener('pointerdown', down)
  canvas.addEventListener('pointermove', move)
  canvas.addEventListener('pointerup', up)
  canvas.addEventListener('pointercancel', up)
  canvas.addEventListener('wheel', wheel, { passive: false })
}
