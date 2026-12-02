// demo/shadows (Task 228) — THE THREE.JS PORT. The old rune shadow ladder
// is deleted; everything here mirrors the three.js r187 behavior (the
// sources this library is measured against), and the scene is the exact
// scene of the reference example webgl_shadowmap_csm:
//   scene bg #454e61 · camera 70° fov (near 0.1 far 5000) at (60,60,0)
//   orbiting (-100,10,0) with maxPolarAngle π/2 · AmbientLight 1.5 white ·
//   a fill DirectionalLight #000020·1.5 from (200,200,200) · 80 boxes
//   (10³, alternating #08d9d6/#ff2e63, y 20, z ±30, x −i·25, scale.y
//   random·2+6) on a 10000² Phong floor #252a34 (8×8 segments).
// The shadow core (the port of WebGLShadowMap + the CSM addon):
//   the shadow map is an rgba32float surface holding the NDC depth (the
//   native depth-texture precision the old rgba16float could not give —
//   the 10-bit mantissa made the 1e-6 reference bias impossible);
//   CSM      — the CSM addon's exact math: 4 cascades, practical splits
//              (λ 0.5) over [0.1, min(far, maxFar=1000)], the per-cascade
//              ortho fit (the slice diagonal), the per-frame light fit
//              (the light-space bbox, the center floored onto the texel
//              grid, the margin 200, near 1 far 2000), the cascade pick by
//              the linear view depth, the last cascade lit past its break;
//   PCF      — the 5-tap Vogel disk (radius 1 texel, the IGN rotation),
//              each tap the linear-filtered compare reproduced by hand
//              (4 texel compares bilerped — the hardware's own math);
//   BASIC    — the single nearest compare;
//   VSM      — the two-pass moment blur (8 samples, ±1 pixel span) +
//              the Chebyshev bound with the light-bleed remap;
//   bias     — 1e-6 on the NDC z, nothing else (the reference values;
//              the old slope/normal-offset stack is gone);
//   lighting — Phong: ambient → albedo·irradiance/π, direct = dotNL·color
//              (the shadow factor multiplies the light color BEFORE the
//              irradiance, exactly three.js's directLight.color *= shadow);
//   compose  — NoToneMapping: plain linear→sRGB, no ACES, no exposure.
import { createWebGpuRenderer, createWebGL2Renderer } from '../../dist/rune.esm.js?v=238'
import { createFrequencyArena, mat4LookAt, mat4Multiply, mat4Perspective } from '../../dist/rune-kit.esm.js?v=238'
import { cube } from '../../dist/rune.esm.js?v=238'
import {
  shadowDepthShadersGL, shadowDepthWGSL,
  meshShadersGL, meshShadersWG,
  blurShadersGL, blurWGSL,
  resolveShadersGL, resolveWGSL,
  composeFS_GLSL, composeWGSL,
} from './shaders.js?v=238'

const MODE_NAMES = { webgl2: 'WebGL2', webgpu: 'WebGPU' }
const PARAMS = new URLSearchParams(location.search)
const TECH_LIST = ['csm', 'pcf', 'vsm', 'basic']
// THE REFERENCE DEFAULT: the linked example renders CSM over PCFShadowMap —
// the demo boots there too (?tech=csm|pcf|vsm|basic)
let TECH = TECH_LIST.includes(PARAMS.get('tech')) ? PARAMS.get('tech') : 'csm'
let TAA = PARAMS.get('taa') === '1'
let DEBUG_CASCADE = PARAMS.get('debug') === 'cascade'
const TECH_ID = { basic: 0, pcf: 1, vsm: 2, csm: 3 }
// THE QUALITY TIER: the shadow maps stay at the example's 1024²; low
// shrinks the HDR chain and the canvas DPR (the field phone).
const QUALITY_PARAM = PARAMS.get('q')
let QUALITY = QUALITY_PARAM === 'low' || QUALITY_PARAM === 'high'
  ? QUALITY_PARAM
  : ((typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) || (typeof screen !== 'undefined' && Math.min(screen.width, screen.height) < 700) ? 'low' : 'high')
const SHADOW_SIZE = 1024 // the example's shadowMapSize
let HDR_SIZE = 900
let DPR_CAP = 2
function applyQuality() {
  if (QUALITY === 'low') { HDR_SIZE = 600; DPR_CAP = 1.5 }
  else { HDR_SIZE = 900; DPR_CAP = 2 }
}
applyQuality()

// ── THE CSM CONSTANTS — the reference example's constructor values ──
// (the GUI shows defaults it never applies until touched: the addon's own
// lightFar 2000 / lightMargin 200 are the boot values)
const CSM_CASCADES = 4
const CSM_MAX_FAR = 1000
const CSM_LAMBDA = 0.5
const CSM_LIGHT_NEAR = 1
const CSM_LIGHT_FAR = 2000
const CSM_LIGHT_MARGIN = 200
const SHADOW_BIAS = 0.000001 // the addon's shadowBias default
const SHADOW_RADIUS = 1     // the light shadow radius default
// THE CAMERA — the example's PerspectiveCamera(70, aspect, 0.1, 5000)
const CAM_FOV = 70 * Math.PI / 180
const CAM_NEAR = 0.1
const CAM_FAR = 5000
// THE TARGET + THE LIGHT DIRECTION — the example's values
const TARGET = [-100, 10, 0]
// THE UP AXIS — the three.js default up (the boot path's plain light fit
// reads it, so it must exist before `await boot`)
const _up = [0, 1, 0]
const _origin = [0, 0, 0]
const LIGHT_DIR = (() => {
  const l = Math.hypot(-1, -1, -1)
  return [-1 / l, -1 / l, -1 / l] // the ray direction (from the light toward the scene)
})()
const TO_LIGHT = [-LIGHT_DIR[0], -LIGHT_DIR[1], -LIGHT_DIR[2]]

// ── THE COLORS — three.js color management: the sRGB hexes the example
//    passes become LINEAR material colors ──
const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
const hexToLinearRGB = (hex) => [
  srgbToLinear(parseInt(hex.slice(1, 3), 16) / 255),
  srgbToLinear(parseInt(hex.slice(3, 5), 16) / 255),
  srgbToLinear(parseInt(hex.slice(5, 7), 16) / 255),
]
const BG = hexToLinearRGB('#454e61')
const FLOOR_ALBEDO = hexToLinearRGB('#252a34')
const CUBE_A = hexToLinearRGB('#08d9d6')
const CUBE_B = hexToLinearRGB('#ff2e63')
const FILL_COLOR = hexToLinearRGB('#000020').map((c) => c * 1.5) // DirectionalLight #000020 · 1.5
const SPECULAR = hexToLinearRGB('#111111') // the MeshPhongMaterial default
const AMBIENT = 1.5 // AmbientLight 0xffffff · 1.5
const SUN_INTENSITY = 3 // the CSM light intensity default
const SHININESS = 30 // the Phong default

const democtl = { pause() {}, resume() {} }
const shell = window.RuneDemoShell.mount({
  title: 'rune — shadows · the three.js port',
  desc: 'The shadow stack rebuilt on the three.js r187 logic: the CSM addon math (4 practical cascades, the texel-snapped light fit), the Vogel PCF with the filtered compare, the moment VSM, the 1e-6 bias over an f32 depth map. The scene is the reference example webgl_shadowmap_csm.',
  hint: 'DRAG — orbit · wheel — zoom · the buttons below switch the shadow type.',
  defaults: { mode: PARAMS.get('mode') === 'webgl2' ? 'webgl2' : 'webgpu' },
  onPause() { democtl.pause() },
  onResume() { democtl.resume() },
  onMode(mode) {
    // THE BOOT DEBOUNCE: rapid tech clicks re-booted the renderer 12× in
    // 23 s once and dropped the mobile GL context — trailing 350 ms, the
    // last click wins.
    const next = mode === 'webgl2' ? 'webgl2' : 'webgpu'
    if (this._bootTimer) clearTimeout(this._bootTimer)
    this._bootTimer = setTimeout(() => { bootChain = bootChain.then(() => boot(next)) }, 350)
  },
})

// ── the shadow-type switcher (a click re-boots with the new URL state) ──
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
  for (const t of TECH_LIST) mkBtn(t.toUpperCase(), t, `the three.js ${t} shadow type`)
  mkBtn('TAA', 'taa', 'the temporal accumulation overlay')
  mkBtn('CASDEBUG', 'debug', 'tint the CSM cascades')
  mkBtn(`Q·${QUALITY.toUpperCase()}`, 'q', 'the quality tier: HDR size + DPR cap')
  document.body.append(bar)
}
refreshTechBar()

let active = null
let bootSeq = 0
let bootChain = Promise.resolve()

// ── THE ORBIT — the example's OrbitControls around (-100,10,0), the boot
//    position (60,60,0), maxPolarAngle π/2 ──
const polarOf = (eye) => {
  const dx = eye[0] - TARGET[0]
  const dy = eye[1] - TARGET[1]
  const dz = eye[2] - TARGET[2]
  const r = Math.hypot(dx, dy, dz)
  return { yaw: Math.atan2(dz, dx), pitch: Math.acos(Math.min(1, Math.max(-1, dy / r))), dist: r }
}
const INIT_EYE = [60, 60, 0]
const INIT = polarOf(INIT_EYE)
let yaw = INIT.yaw
let pitch = INIT.pitch
let dist = INIT.dist
let dragging = false
let lastX = 0
let lastY = 0
// Task 228g — the eye lands in a preallocated scratch (a fresh 3-array per
// frame fed the GC for nothing; the caller copies the scalars out at once)
const _eye = [0, 0, 0]
function orbitEye() {
  const s = Math.sin(pitch)
  const c = Math.cos(pitch)
  _eye[0] = TARGET[0] + dist * s * Math.cos(yaw)
  _eye[1] = TARGET[1] + dist * c
  _eye[2] = TARGET[2] + dist * s * Math.sin(yaw)
  return _eye
}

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
  shell.log.event(`Booting: ${MODE_NAMES[mode] ?? mode} · tech=${TECH}${TAA ? '+taa' : ''} · q=${QUALITY} (shadow 1024² f32 ×${TECH === 'csm' ? 4 : 1}, hdr ${HDR_SIZE}², dpr≤${DPR_CAP})`)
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

// ── THE SCENE — the exact webgl_shadowmap_csm content. The example seeds
//    its box heights with Math.random(); this port uses a deterministic
//    LCG over the same [6, 8] scale range so both backends render the same
//    city. ──
function buildScene() {
  const c = cube(5) // the example's BoxGeometry(10,10,10): 10³ centered
  const positions = []
  const normals = []
  const colors = []
  const emitBox = (cx, cy, cz, sy, r, g, b) => {
    for (let i = 0; i < c.vertexCount; i++) {
      positions.push(c.positions[i * 3] + cx, c.positions[i * 3 + 1] * sy + cy, c.positions[i * 3 + 2] + cz)
      normals.push(c.normals[i * 3], c.normals[i * 3 + 1], c.normals[i * 3 + 2])
      colors.push(r, g, b)
    }
  }
  // the floor: PlaneGeometry(10000, 10000, 8, 8) rotated -π/2 — 8×8 quads,
  // +Y up, Phong #252a34, castShadow + receiveShadow
  const N = 8
  const HALF = 5000
  const step = (2 * HALF) / N
  const fr = FLOOR_ALBEDO
  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      const x0 = -HALF + ix * step
      const x1 = x0 + step
      const z0 = -HALF + iz * step
      const z1 = z0 + step
      // two triangles per quad, the +Y normal, the CCW seen from above
      positions.push(x0, 0, z0, x0, 0, z1, x1, 0, z1, x0, 0, z0, x1, 0, z1, x1, 0, z0)
      for (let k = 0; k < 6; k++) { normals.push(0, 1, 0); colors.push(fr[0], fr[1], fr[2]) }
    }
  }
  // the 40×2 boxes: cube1 at (−i·25, 20, 30), cube2 at (−i·25, 20, −30),
  // scale.y = random·2+6, the colors alternate by the example's parity
  let seed = 42
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  for (let i = 0; i < 40; i++) {
    const s1 = rand() * 2 + 6
    const s2 = rand() * 2 + 6
    const c1 = i % 2 === 0 ? CUBE_A : CUBE_B
    const c2 = i % 2 === 0 ? CUBE_B : CUBE_A
    emitBox(-i * 25, 20, 30, s1, c1[0], c1[1], c1[2])
    emitBox(-i * 25, 20, -30, s2, c2[0], c2[1], c2[2])
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    vertexCount: positions.length / 3,
  }
}

// ── the mat4 kit (GL column-major, the three.js conventions) ──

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
  // THE LIBRARY'S OWN INVERSE (packages/math mat4Ext.ts, the gl-matrix
  // algorithm verbatim — the demo's old hand-rolled cofactor expansion had
  // a transposed term and broke the light-space transform chain)
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3]
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7]
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11]
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15]

  const b00 = a00 * a11 - a01 * a10
  const b01 = a00 * a12 - a02 * a10
  const b02 = a00 * a13 - a03 * a10
  const b03 = a01 * a12 - a02 * a11
  const b04 = a01 * a13 - a03 * a11
  const b05 = a02 * a13 - a03 * a12
  const b06 = a20 * a31 - a21 * a30
  const b07 = a20 * a32 - a22 * a30
  const b08 = a20 * a33 - a23 * a30
  const b09 = a21 * a32 - a22 * a31
  const b10 = a21 * a33 - a23 * a31
  const b11 = a22 * a33 - a23 * a32

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06
  if (!det) { mat4Identity(out); return }
  det = 1 / det

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det
  return out
}

function vecNormalize(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}
function vecCross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function mat4Vec4(m, v) {
  const x = m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12] * (v[3] ?? 1)
  const y = m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13] * (v[3] ?? 1)
  const z = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * (v[3] ?? 1)
  const w = m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * (v[3] ?? 1)
  return w !== 0 ? [x / w, y / w, z / w] : [x, y, z]
}

// Task 228g — the writing twin (the same math, the output lands in the
// caller's array): the CSM fit ran on every camera-move frame and its point
// transforms allocated fresh arrays per cascade — the hoisted scratch shape
// of the rest of the fit (the orientation, _cameraToLight) was undermined by
// 60+ allocations per drag frame. No math changes.
function mat4Vec4Into(out, m, v) {
  const x = m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12] * (v[3] ?? 1)
  const y = m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13] * (v[3] ?? 1)
  const z = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * (v[3] ?? 1)
  const w = m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * (v[3] ?? 1)
  if (w !== 0) { out[0] = x / w; out[1] = y / w; out[2] = z / w } else { out[0] = x; out[1] = y; out[2] = z }
  return out
}

// the three.js Matrix4.lookAt: the light-orientation basis (an ORIENTATION
// matrix, not a view): z = eye − target, x = up×z, y = z×x, translation eye
function orientLookAt(out, eye, target, up) {
  const z = vecNormalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]])
  let x = vecCross(up, z)
  const xl = Math.hypot(x[0], x[1], x[2]) || 1
  x = [x[0] / xl, x[1] / xl, x[2] / xl]
  const y = vecCross(z, x)
  out.set([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, eye[0], eye[1], eye[2], 1])
}

// ── THE CSMFrustum PORT (examples/jsm/csm/CSMFrustum.js, r187 exact) ──

class CSMFrustum {
  constructor() {
    // the WebGL clip z ∈ [−1, 1] (webGL: true — the rune matrices are the
    // GL convention on both backends)
    this.zNear = -1
    this.zFar = 1
    this.near = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]
    this.far = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]
  }

  setFromProjectionMatrix(proj, maxFar) {
    // 3 --- 0  vertices.near/far order
    // |     |
    // 2 --- 1
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]]
    const inv = new Float32Array(16)
    mat4Invert(inv, proj)
    for (let j = 0; j < 4; j++) {
      const n = mat4Vec4(inv, [corners[j][0], corners[j][1], this.zNear])
      this.near[j] = n
      const f = mat4Vec4(inv, [corners[j][0], corners[j][1], this.zFar])
      const absZ = Math.abs(f[2])
      const s = Math.min(maxFar / absZ, 1.0)
      this.far[j] = [f[0] * s, f[1] * s, f[2] * s]
    }
  }

  split(breaks, target) {
    while (breaks.length > target.length) target.push(new CSMFrustum())
    target.length = breaks.length
    const near = this.near[0][2]
    const far = this.far[0][2]
    const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    for (let i = 0; i < breaks.length; i++) {
      const cascade = target[i]
      if (i === 0) {
        for (let j = 0; j < 4; j++) cascade.near[j] = [...this.near[j]]
      } else {
        const alpha = (breaks[i - 1] * far - near) / (far - near)
        for (let j = 0; j < 4; j++) cascade.near[j] = lerp3(this.near[j], this.far[j], alpha)
      }
      if (i === breaks.length - 1) {
        for (let j = 0; j < 4; j++) cascade.far[j] = [...this.far[j]]
      } else {
        const alpha = (breaks[i] * far - near) / (far - near)
        for (let j = 0; j < 4; j++) cascade.far[j] = lerp3(this.near[j], this.far[j], alpha)
      }
    }
  }

  toSpace(cameraMatrix, target) {
    // Task 228g — the target's points are the constructor's PREALLOCATED
    // arrays: the fit writes INTO them. The hoisted _lightSpace frustum
    // was re-filling its slots with 8 fresh arrays per call (4 cascades →
    // 32 per drag frame of pure GC churn).
    for (let i = 0; i < 4; i++) {
      mat4Vec4Into(target.near[i], cameraMatrix, this.near[i])
      mat4Vec4Into(target.far[i], cameraMatrix, this.far[i])
    }
  }
}

// ── THE CSM ADDON PORT (examples/jsm/csm/CSM.js, r187 exact) ──
// The breaks/frustums/ortho bounds are computed at boot and on the aspect
// change (the example's updateFrustums — its animate loop does NOT refit
// them per frame); the per-frame update() only re-positions the light (the
// texel-snapped center).

function practicalSplit(amount, near, far, lambda, target) {
  const uniformArray = []
  const logArray = []
  // logarithmicSplit
  for (let i = 1; i < amount; i++) logArray.push((near * (far / near) ** (i / amount)) / far)
  logArray.push(1)
  // uniformSplit
  for (let i = 1; i < amount; i++) uniformArray.push((near + (far - near) * i / amount) / far)
  uniformArray.push(1)
  for (let i = 1; i < amount; i++) {
    target.push(uniformArray[i - 1] + (logArray[i - 1] - uniformArray[i - 1]) * lambda)
  }
  target.push(1)
}

function makeCSM() {
  const csm = {
    cascades: CSM_CASCADES,
    maxFar: CSM_MAX_FAR,
    shadowMapSize: SHADOW_SIZE,
    lightMargin: CSM_LIGHT_MARGIN,
    breaks: [],
    frustums: [],
    ortho: [], // the FIXED per-cascade [left, right, top, bottom]
    breakVecs: [new Float32Array([0, 0, 0, 0]), new Float32Array([0, 0, 0, 0])],
  }
  // _getBreaks (practical, λ 0.5, over [cameraNear, min(far, maxFar)])
  practicalSplit(CSM_CASCADES, CAM_NEAR, Math.min(CAM_FAR, CSM_MAX_FAR), CSM_LAMBDA, csm.breaks)
  // the extended breaks (CSM._getExtendedBreaks): [prev, break] per cascade
  for (let i = 0; i < CSM_CASCADES; i++) {
    const a = csm.breaks[i]
    const prev = csm.breaks[i - 1] || 0
    if (i < 2) { csm.breakVecs[0][i * 2] = prev; csm.breakVecs[0][i * 2 + 1] = a }
    else { csm.breakVecs[1][(i - 2) * 2] = prev; csm.breakVecs[1][(i - 2) * 2 + 1] = a }
  }
  return csm
}

// _initCascades + _updateShadowBounds — the boot-time fit (the example's
// camera placement at construction)
function csmUpdateFrustums(csm, proj) {
  csm.mainFrustum = new CSMFrustum()
  csm.mainFrustum.setFromProjectionMatrix(proj, csm.maxFar)
  csm.frustums = []
  csm.mainFrustum.split(csm.breaks, csm.frustums)
  // _updateShadowBounds: the slice diagonal over the fixed light extents
  csm.ortho = []
  for (let i = 0; i < csm.frustums.length; i++) {
    const frustum = csm.frustums[i]
    const point1 = frustum.far[0]
    const point2 = point1Distance(point1, frustum.far[2]) > point1Distance(point1, frustum.near[2])
      ? frustum.far[2]
      : frustum.near[2]
    const squaredBBWidth = point1Distance(point1, point2)
    csm.ortho.push([-squaredBBWidth / 2, squaredBBWidth / 2, squaredBBWidth / 2, -squaredBBWidth / 2])
  }
}
const point1Distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

// CSM.update(): the light fit — the camera slice transformed into the light
// orientation, the bbox, the center floored onto the texel grid, the light
// placed at center looking along the light direction. THE STATIC PART IS
// HOISTED: the orientation matrix depends only on the static light
// direction (computed once at module scope), the camera→light transform is
// one multiply per call (identical for every cascade).
const _orientation = new Float32Array(16)
const _orientationInv = new Float32Array(16)
orientLookAt(_orientation, _origin, LIGHT_DIR, _up)
mat4Invert(_orientationInv, _orientation)
const _cameraToLight = new Float32Array(16)
const _cameraWorld = new Float32Array(16)
const _lightSpace = new CSMFrustum()
// Task 228g — the fit's point scratch (the center/unproject/lightTarget
// triples allocated 3 arrays per cascade per call before)
const _centerIn = [0, 0, 0]
const _center = [0, 0, 0]
const _lightTarget = [0, 0, 0]
function csmUpdate(csm, view) {
  mat4Invert(_cameraWorld, view)
  mat4Multiply(_cameraToLight, _orientationInv, _cameraWorld)
  for (let i = 0; i < csm.frustums.length; i++) {
    const texelWidth = (csm.ortho[i][1] - csm.ortho[i][0]) / csm.shadowMapSize
    const texelHeight = (csm.ortho[i][2] - csm.ortho[i][3]) / csm.shadowMapSize
    csm.frustums[i].toSpace(_cameraToLight, _lightSpace)
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity
    // Task 228g — the direct-indexed min/max: the old form built a fresh
    // two-element array per corner (`for (const v of [near[j], far[j]])`)
    // — 16 allocations per call on top of the point transforms.
    for (let j = 0; j < 4; j++) {
      let v = _lightSpace.near[j]
      minX = Math.min(minX, v[0]); maxX = Math.max(maxX, v[0])
      minY = Math.min(minY, v[1]); maxY = Math.max(maxY, v[1])
      minZ = Math.min(minZ, v[2]); maxZ = Math.max(maxZ, v[2])
      v = _lightSpace.far[j]
      minX = Math.min(minX, v[0]); maxX = Math.max(maxX, v[0])
      minY = Math.min(minY, v[1]); maxY = Math.max(maxY, v[1])
      minZ = Math.min(minZ, v[2]); maxZ = Math.max(maxZ, v[2])
    }
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const cz = maxZ + csm.lightMargin
    // the texel snap: floor onto the light-space texel grid (r187 exact)
    const sx = Math.floor(cx / texelWidth) * texelWidth
    const sy = Math.floor(cy / texelHeight) * texelHeight
    // back to the world space through the orientation matrix
    _centerIn[0] = sx; _centerIn[1] = sy; _centerIn[2] = cz
    mat4Vec4Into(_center, _orientation, _centerIn)
    _lightTarget[0] = _center[0] + LIGHT_DIR[0]
    _lightTarget[1] = _center[1] + LIGHT_DIR[1]
    _lightTarget[2] = _center[2] + LIGHT_DIR[2]
    mat4LookAt(csm.lightViews[i], _center[0], _center[1], _center[2], _lightTarget[0], _lightTarget[1], _lightTarget[2], 0, 1, 0)
    mat4Ortho(csm.lightProjs[i], csm.ortho[i][0], csm.ortho[i][1], csm.ortho[i][3], csm.ortho[i][2], CSM_LIGHT_NEAR, CSM_LIGHT_FAR)
    mat4Multiply(csm.matrices[i], csm.lightProjs[i], csm.lightViews[i])
  }
}

function makeCSMState() {
  const csm = makeCSM()
  csm.lightViews = []
  csm.lightProjs = []
  csm.matrices = []
  for (let i = 0; i < CSM_CASCADES; i++) {
    csm.lightViews.push(new Float32Array(16))
    csm.lightProjs.push(new Float32Array(16))
    csm.matrices.push(new Float32Array(16))
    mat4Identity(csm.matrices[i])
  }
  return csm
}

// ── THE PLAIN LIGHT (basic/pcf/vsm) — one shadow camera over the visible
//    band, fitted once and snapped onto its own texel grid (what a three.js
//    user sets on DirectionalLight.shadow.camera for this scene) ──
function plainLightVP() {
  const center = TARGET
  const lightPos = [center[0] - LIGHT_DIR[0] * 600, center[1] - LIGHT_DIR[1] * 600, center[2] - LIGHT_DIR[2] * 600]
  const viewV = new Float32Array(16)
  mat4LookAt(viewV, lightPos[0], lightPos[1], lightPos[2], center[0], center[1], center[2], 0, 1, 0)
  // the light-space fit over the visible band (the boxes' region + their
  // shadow tails toward −x)
  const f = vecNormalize([center[0] - lightPos[0], center[1] - lightPos[1], center[2] - lightPos[2]])
  const right = vecNormalize(vecCross(f, _up))
  const upv = vecCross(right, f)
  const boxMin = [-350, 0, -45]
  const boxMax = [150, 70, 45]
  const corners = []
  for (const x of [boxMin[0], boxMax[0]]) for (const y of [boxMin[1], boxMax[1]]) for (const z of [boxMin[2], boxMax[2]]) corners.push([x, y, z])
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of corners) {
    const pr = p[0] * right[0] + p[1] * right[1] + p[2] * right[2]
    const pu = p[0] * upv[0] + p[1] * upv[1] + p[2] * upv[2]
    minX = Math.min(minX, pr); maxX = Math.max(maxX, pr)
    minY = Math.min(minY, pu); maxY = Math.max(maxY, pu)
  }
  const spanX = (maxX - minX) * 1.05
  const spanY = (maxY - minY) * 1.05
  const texel = Math.max(spanX, spanY) / SHADOW_SIZE
  const cx = Math.floor((minX + maxX) / 2 / texel) * texel
  const cy = Math.floor((minY + maxY) / 2 / texel) * texel
  const projV = new Float32Array(16)
  mat4Ortho(projV, cx - spanX / 2, cx + spanX / 2, cy - spanY / 2, cy + spanY / 2, CSM_LIGHT_NEAR, CSM_LIGHT_FAR)
  const vp = new Float32Array(16)
  mat4Multiply(vp, projV, viewV)
  return vp
}

// ── the boots ──

async function bootWebGPU(canvas, seq) {
  const renderer = await createWebGpuRenderer({
    canvas,
    clear: { color: [...BG, 1], depth: 1 },
    observeResize: false,
    drawRing: 4,
    dpr: DPR_CAP,
    onGpuError: (message) => { shell.log.error(`GPU: ${message}`) },
  })
  return wire(renderer, canvas, seq)
}

function bootWebGL2(canvas, seq) {
  const renderer = createWebGL2Renderer({
    canvas,
    clear: { color: [...BG, 1], depth: 1 },
    observeResize: false,
    drawRing: 4,
    dpr: DPR_CAP,
    onGlError: (message) => { shell.log.error(`GL: ${message}`) },
  })
  return wire(renderer, canvas, seq)
}

function wire(renderer, canvas, seq) {
  // THE PER-BOOT SNAPSHOT: the closure-local tech (the old renderer's frame
  // callback reads ITS OWN boot's tech until it dies)
  const wireTech = TECH
  const wireTaa = TAA
  const wireDebug = DEBUG_CASCADE
  const isWG = renderer.gpu !== undefined && renderer.gpu !== null
  const scene = buildScene()
  const nShadowMaps = wireTech === 'csm' ? 4 : 1
  const csm = wireTech === 'csm' ? makeCSMState() : null
  const plainVP = wireTech === 'csm' ? null : plainLightVP()

  // THE SHADOW MAPS — rgba32float (the native depth-texture precision), the
  // clear depth 1 (r187: depth clear 1, the compare step(z, depth)).
  // Task 228c — THE TEXTURE ARRAY: ONE nShadowMaps-layer rgba32float
  // texture; each cascade's surface attaches its layer, the mesh binds the
  // array ONCE and picks the layer in-shader (the plain techs ride layer
  // 0). The surfaces own their FBOs + depth, NOT the array texture.
  const shadowArrHandle = isWG
    ? null
    : renderer.texture(SHADOW_SIZE, SHADOW_SIZE, { format: 'rgba32f', layers: nShadowMaps })
  const shadowArrTex = isWG
    ? renderer.gpu.createTexture(SHADOW_SIZE, SHADOW_SIZE, 'rgba32float', { layers: nShadowMaps })
    : shadowArrHandle.textureId
  const shadowSurfs = []
  for (let i = 0; i < nShadowMaps; i++) {
    shadowSurfs.push(renderer.surface({
      width: SHADOW_SIZE,
      height: SHADOW_SIZE,
      depth: true,
      format: 'rgba32float',
      color: [1, 1, 1, 1],
      layerTexture: shadowArrTex,
      layer: i,
    }))
  }
  const hdrSurf = renderer.surface({
    width: HDR_SIZE,
    height: HDR_SIZE,
    depth: true,
    format: 'rgba16float',
    // the scene background (the example's scene.background) — the clear
    // color IS the sky: the compose encodes it straight to #454e61
    color: [BG[0], BG[1], BG[2], 1],
  })
  // the VSM moment chain (vsm.glsl): depth → mapPass (vertical) → blurred
  // (horizontal); the mesh samples blurred .rg = (mean, std)
  let mapPass = null, blurredSurf = null
  // Task 228c — the blur chain rides 1-LAYER ARRAYS too (the blur reads
  // sampler2DArray) — each on its OWN texture (pass 2 samples mapPass
  // while writing blurredSurf: one shared texture would be a feedback
  // loop).
  let mapArrHandle = null, blurArrHandle = null, mapArrId = 0, blurArrId = 0
  if (wireTech === 'vsm') {
    mapArrHandle = isWG ? null : renderer.texture(SHADOW_SIZE, SHADOW_SIZE, { format: 'rgba32f', layers: 1 })
    blurArrHandle = isWG ? null : renderer.texture(SHADOW_SIZE, SHADOW_SIZE, { format: 'rgba32f', layers: 1 })
    mapArrId = isWG ? renderer.gpu.createTexture(SHADOW_SIZE, SHADOW_SIZE, 'rgba32float', { layers: 1 }) : mapArrHandle.textureId
    blurArrId = isWG ? renderer.gpu.createTexture(SHADOW_SIZE, SHADOW_SIZE, 'rgba32float', { layers: 1 }) : blurArrHandle.textureId
    mapPass = renderer.surface({ width: SHADOW_SIZE, height: SHADOW_SIZE, format: 'rgba32float', color: [1, 1, 1, 1], layerTexture: mapArrId, layer: 0 })
    blurredSurf = renderer.surface({ width: SHADOW_SIZE, height: SHADOW_SIZE, format: 'rgba32float', color: [1, 1, 1, 1], layerTexture: blurArrId, layer: 0 })
  }
  // the TAA overlay: the resolve ping-pong history
  let resA = null, resB = null
  if (wireTaa) {
    resA = renderer.surface({ width: HDR_SIZE, height: HDR_SIZE, format: 'rgba16float', color: [0, 0, 0, 1] })
    resB = renderer.surface({ width: HDR_SIZE, height: HDR_SIZE, format: 'rgba16float', color: [0, 0, 0, 1] })
  }
  shell.log.info(`surfaces: shadow rgba32float ${SHADOW_SIZE}² array ×${nShadowMaps} layers${wireTech === 'vsm' ? ' · vsm blur ×2' : ''} · HDR rgba16float ${HDR_SIZE}²${wireTaa ? ' · resolve ×2' : ''} → sRGB → canvas`)

  const freq = createFrequencyArena()
  const attrs = { position: { data: scene.positions, size: 3 }, normal: { data: scene.normals, size: 3 }, acolor: { data: scene.colors, size: 3 } }

  // THE SHADOW ENCODERS — one per map; the cull is the r187 shadowSide
  // rule: FrontSide materials render BACK faces (cull front) for
  // Basic/PCF/CSM, the material side (cull back) for VSM
  const encoderCull = wireTech === 'vsm' ? 'back' : 'front'
  const encoderShaders = isWG ? { wgsl: shadowDepthWGSL() } : { glsl: shadowDepthShadersGL() }
  const encoders = []
  const encoderCaptures = []
  for (let i = 0; i < nShadowMaps; i++) {
    const cmd = renderer.command({
      shader: encoderShaders,
      attributes: { position: { data: scene.positions, size: 3 } },
      uniforms: { u_mvp: () => (wireTech === 'csm' ? csm.matrices[i] : plainVP) },
      pipeline: { raster: { cull: encoderCull } },
      count: scene.vertexCount,
    })
    encoders.push(cmd)
    encoderCaptures.push(shadowSurfs[i].capture(cmd))
  }

  // THE LIGHT UNIFORMS — the example's lights, the linear colors
  const lightDirVec = new Float32Array([TO_LIGHT[0], TO_LIGHT[1], TO_LIGHT[2], 0])
  const sunColVec = new Float32Array([SUN_INTENSITY, SUN_INTENSITY, SUN_INTENSITY, SHADOW_BIAS])
  const fillColVec = new Float32Array([FILL_COLOR[0], FILL_COLOR[1], FILL_COLOR[2], 0])
  const fillDirVec = new Float32Array([TO_LIGHT[0], TO_LIGHT[1], TO_LIGHT[2], 0])
  const ambientVec = new Float32Array([AMBIENT, AMBIENT, AMBIENT, Math.min(CAM_FAR, CSM_MAX_FAR) - CAM_NEAR])
  const infoVec = new Float32Array([TECH_ID[wireTech], SHADOW_RADIUS, SHADOW_SIZE, wireDebug ? 1 : 0])
  const specVec = new Float32Array([SPECULAR[0], SPECULAR[1], SPECULAR[2], 0])
  const camPosVec = new Float32Array([INIT_EYE[0], INIT_EYE[1], INIT_EYE[2], SHININESS])
  const cascAVec = wireTech === 'csm' ? csm.breakVecs[0] : new Float32Array([0, 0, 0, 0])
  const cascBVec = wireTech === 'csm' ? csm.breakVecs[1] : new Float32Array([0, 0, 0, 0])

  const view = new Float32Array(16)
  const proj = new Float32Array(16)
  const vp = new Float32Array(16)
  // Task 228g — the mesh record's props object is hoisted: vp's identity is
  // stable (mat4Multiply writes into it), the props are read synchronously
  // at record time — a fresh `{ mvp: vp }` per mesh record was a per-frame
  // allocation with an identical byte outcome.
  const meshProps = { mvp: vp }
  // THE MESH COMMAND — the WG struct order MUST match the key order below
  // Task 228c — the mesh binds the ARRAY once (t_s0); the VSM branch
  // additionally samples the blurred 2D moment chain (t_vsm). The t_vsm
  // declaration lives in EVERY boot's source (the branch is runtime-dead
  // elsewhere) — an unfed sampler is an incomplete texture unit and kills
  // the whole draw (the black canvas), so the non-VSM boots feed a 1×1
  // stand-in.
  // the dummy is a 1-LAYER array (t_vsm is a sampler2DArray in the mesh)
  const vsmDummyHandle = isWG ? null : renderer.texture(1, 1, { format: 'rgba32f', layers: 1 })
  const vsmDummyId = isWG ? renderer.gpu.createTexture(1, 1, 'rgba32float', { layers: 1 }) : vsmDummyHandle.textureId
  const meshTex = {
    t_s0: { textureId: shadowArrTex },
    t_vsm: { textureId: wireTech === 'vsm' ? blurredSurf.texture.textureId : vsmDummyId },
  }
  const meshCmd = renderer.command({
    shader: isWG ? { wgsl: meshShadersWG() } : { glsl: meshShadersGL() },
    attributes: attrs,
    uniforms: {
      u_mvp: (p) => p.mvp,
      u_view: () => view,
      u_s0: () => (wireTech === 'csm' ? csm.matrices[0] : plainVP),
      u_s1: () => (wireTech === 'csm' ? csm.matrices[1] : plainVP),
      u_s2: () => (wireTech === 'csm' ? csm.matrices[2] : plainVP),
      u_s3: () => (wireTech === 'csm' ? csm.matrices[3] : plainVP),
      u_lightDir: () => lightDirVec,
      u_sunCol: () => sunColVec,
      u_fillCol: () => fillColVec,
      u_fillDir: () => fillDirVec,
      u_ambient: () => ambientVec,
      u_cascA: () => cascAVec,
      u_cascB: () => cascBVec,
      u_info: () => infoVec,
      u_specular: () => specVec,
      u_camPos: () => camPosVec,
    },
    textures: meshTex,
    count: scene.vertexCount,
  })
  const meshCapture = hdrSurf.capture(meshCmd)

  // THE VSM BLUR PASSES (vsm.glsl): vertical depth→mapPass, horizontal
  // mapPass→blurred; the radius = shadowRadius = 1 pixel, 8 samples
  let blurVCmd = null, blurHCmd = null
  if (wireTech === 'vsm') {
    const blurRes = new Float32Array([SHADOW_SIZE, SHADOW_SIZE, SHADOW_RADIUS, 0])
    const mkBlur = isWG
      ? (h) => blurWGSL()(h)
      : (h) => blurShadersGL()(h)
    blurVCmd = mapPass.pass(mkBlur(false), {
      inputs: { u_src: { textureId: shadowSurfs[0].texture.textureId } },
      uniforms: { u_dir: () => blurRes },
    })
    blurHCmd = blurredSurf.pass(mkBlur(true), {
      inputs: { u_src: { textureId: mapPass.texture.textureId } },
      uniforms: { u_dir: () => blurRes },
    })
  }

  // THE TAA UNIFORMS
  const taVec = new Float32Array([0, CAM_NEAR, CAM_FAR, isWG ? 1 : 0])
  const invVP = new Float32Array(16)
  const prevVP = new Float32Array(16)
  mat4Identity(prevVP)
  let frameIdx = 0
  let statFrame = 0 // the every-frame diagnostics counter (TAA or not)

  const composeShader = isWG ? composeWGSL() : composeFS_GLSL()
  let resolveACmd = null, resolveBCmd = null, composeA = null, composeB = null, composeCmd = null
  if (wireTaa) {
    const resolveShader = isWG ? resolveWGSL() : resolveShadersGL()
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
    })
    composeB = renderer.pass(composeShader, {
      clear: true,
      inputs: { u_hdr: { textureId: resB.texture.textureId } },
    })
  } else {
    composeCmd = renderer.pass(composeShader, {
      clear: true,
      inputs: { u_hdr: { textureId: hdrSurf.texture.textureId } },
    })
  }
  if (isWG) {
    // THE WGSL CONFORMANCE GATE'S INPUT (scripts/scratch-*.mjs compiles
    // these standalone on the demo's own device)
    const sources = { shadow: shadowDepthWGSL(), mesh: meshShadersWG(), compose: composeWGSL() }
    if (wireTech === 'vsm') { sources.blurV = blurWGSL()(false); sources.blurH = blurWGSL()(true) }
    if (wireTaa) sources.resolve = resolveWGSL()
    window.__runeShaderSources = sources
    window.__runeDevice = renderer.gpu.device
  }

  // THE BOOT-TIME CSM FIT (the example constructs CSM after controls.update()
  // — the frustums are the initial camera's; refit on the aspect change)
  let fitAspect = -1
  function ensureFit(aspect) {
    if (Math.abs(aspect - fitAspect) < 1e-6) return
    fitAspect = aspect
    if (wireTech !== 'csm') return
    mat4Perspective(proj, CAM_FOV, aspect, CAM_NEAR, CAM_FAR)
    csmUpdateFrustums(csm, proj)
  }

  // THE SHADOW AUTOUPDATE (the three.js renderer.shadowMap.autoUpdate /
  // needsUpdate mechanism): the maps re-render ONLY when the state that
  // feeds them changes. For the plain techs the fit is static and the scene
  // is static — ONE raster ever, every later frame's map would be
  // bit-identical. For CSM the light fit tracks the camera — the raster
  // rides the camera's movement, an idle camera skips it too. The meshes
  // keep reading the persisted maps: zero quality change, the skipped work
  // was producing identical pixels.
  let shadowsDirty = true // the first frame rasterizes the maps
  // THE MESH RENDER IS PURE too (a static camera + a static scene + the
  // IGN/Vogel terms that depend only on gl_FragCoord → bit-identical
  // output): an idle frame skips the mesh raster as well. Task 228e — and
  // the COMPOSE rides sceneDirty too: with nothing recorded the renderer
  // performs the IDLE TOTAL SKIP (no clear, no present) and the canvas
  // keeps its last composited image — the skipped compose would have been
  // bit-identical (a pure function of the untouched HDR). A resize resets
  // the canvas buffer — it arrives as ctx.resized and forces the redraw.
  let sceneDirty = true
  let lastEyeX = NaN
  let lastEyeY = NaN
  let lastEyeZ = NaN
  let lastAspect = NaN
  renderer.frame((ctx, record) => {
    // Task 228e — a resize/DPR change resets the canvas buffer: force the
    // redraw even when the camera did not move (a browser zoom that keeps
    // the CSS layout does not change the aspect).
    if (ctx.resized) sceneDirty = true
    const eye = orbitEye()
    camPosVec[0] = eye[0]; camPosVec[1] = eye[1]; camPosVec[2] = eye[2]
    mat4LookAt(view, eye[0], eye[1], eye[2], TARGET[0], TARGET[1], TARGET[2], 0, 1, 0)
    ensureFit(ctx.aspect)
    mat4Perspective(proj, CAM_FOV, ctx.aspect, CAM_NEAR, CAM_FAR)
    mat4Multiply(vp, proj, view)
    // THE PER-FRAME LIGHT FIT (CSM.update) — only when the camera moved
    // (the fit is a pure function of the camera state + the static split)
    const cameraMoved = eye[0] !== lastEyeX || eye[1] !== lastEyeY || eye[2] !== lastEyeZ || ctx.aspect !== lastAspect
    if (cameraMoved) {
      lastEyeX = eye[0]; lastEyeY = eye[1]; lastEyeZ = eye[2]; lastAspect = ctx.aspect
      // Task 228f — THE PLAIN MAPS DO NOT RIDE THE CAMERA. Only the CSM fit
      // is a function of the camera state (csmUpdate) — the plain techs'
      // maps are a pure function of the LIGHT and the SCENE, both static,
      // so a camera-only change re-rasters them BIT-IDENTICAL (the 228b
      // autoUpdate law, extended from idle frames to the drag): the shadow
      // chain (map + the VSM blur pair) records only when its feeding state
      // changes — here, never after the boot raster. The mesh keeps reading
      // the persisted maps: zero quality change.
      if (wireTech === 'csm') {
        csmUpdate(csm, view)
        shadowsDirty = true
      }
      sceneDirty = true
    }
    if (shadowsDirty) {
      for (const cap of encoderCaptures) record(cap)
      if (wireTech === 'vsm') { record(blurVCmd); record(blurHCmd) }
      shadowsDirty = false
    }
    if (wireTaa) {
      // the blend ramps over the first frames (the demo's own overlay)
      taVec[0] = Math.min(0.9, frameIdx * 0.06)
      mat4Invert(invVP, vp)
      const even = frameIdx % 2 === 0
      if (sceneDirty) record(meshCapture, meshProps)
      record(even ? resolveACmd : resolveBCmd)
      record(even ? composeA : composeB)
      prevVP.set(vp)
      frameIdx++
    } else {
      // Task 228e — the compose rides sceneDirty: an idle frame records
      // NOTHING and the facade's idle total skip presents nothing.
      if (sceneDirty) {
        record(meshCapture, meshProps)
        record(composeCmd)
      }
    }
    sceneDirty = false
    // Task 228c — THE RENDERER.INFO diagnostics (the three.js renderer.info
    // parity): the skip's visibility — an idle frame records 0 (the total
    // skip), a moving frame records the full pipeline (7 with CSM). The
    // counter ticks EVERY frame (frameIdx only moves under TAA).
    statFrame++
    if ((statFrame & 63) === 1) {
      const st = renderer.info
      shell.log.info(`info: frame ${st.frameCount}, records ${st.drawCalls}, cpu ${st.cpuMs.toFixed(1)}ms, gpu ${st.gpuMs === null ? 'n/a' : st.gpuMs.toFixed(1) + 'ms'}`)
    }
  })
  // Task 228f — the live stats hook (the same class as __runeDevice: the
  // verification harness reads the per-frame cpu/gpu/draw counters directly).
  // info is a GETTER (a fresh snapshot per call) — expose the call, not a copy.
  window.__runeInfo = () => renderer.info

  const handle = renderer.start()
  attachPointer(canvas)

  // the pixel probe (diagnostics): what landed where after a real frame
  setTimeout(() => {
    void (async () => {
      try {
        const hd = await hdrSurf.read()
        const at = (d, x, y) => {
          const i = (y * d.width + x) * 4
          return [d.data[i], d.data[i + 1], d.data[i + 2]]
        }
        const p = { hdrCenter: at(hd, hd.width >> 1, hd.height >> 1) }
        try {
          const sh = await shadowSurfs[0].read()
          p.shadowCenter = at(sh, sh.width >> 1, sh.height >> 1)
        } catch { /* the f32 readback is not portable — the screenshots gate */ }
        if (wireTech === 'csm') {
          // THE CSM DIAGNOSIS: the cascade-0 matrix + the CPU projection of
          // a box corner and the target-region floor point through it
          const proj = (m, x, y, z) => {
            const w = m[3] * x + m[7] * y + m[11] * z + m[15]
            return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w, (m[2] * x + m[6] * y + m[10] * z + m[14]) / w]
          }
          p.csm = {
            breaks: csm.breaks.map((v) => +v.toFixed(4)),
            ortho0: csm.ortho[0]?.map((v) => +v.toFixed(1)),
            mat0: Array.from(csm.matrices[0]).map((v) => +v.toFixed(3)),
            boxTopNdc: proj(csm.matrices[0], 0, 45, 30).map((v) => +v.toFixed(3)),
            floorNdc: proj(csm.matrices[0], -100, 0, 0).map((v) => +v.toFixed(3)),
          }
        }
        window.__runeProbe = p
        shell.log.info(`probe ${JSON.stringify(p)}`)
      } catch (e) {
        shell.log.error(`probe failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    })()
  }, 1400)

  function stop() {
    handle.cancel()
    renderer.stop()
    renderer.dispose()
    canvas.remove()
    for (const s of shadowSurfs) s.dispose()
    // Task 228c — the layer surfaces do NOT own the array texture: the
    // owner releases it exactly once (after the surfaces are gone).
    if (isWG) renderer.gpu.deleteTexture(shadowArrTex)
    else shadowArrHandle.dispose()
    if (isWG) renderer.gpu.deleteTexture(vsmDummyId)
    else vsmDummyHandle.dispose()
    if (mapPass) {
      mapPass.dispose(); blurredSurf.dispose()
      if (isWG) { renderer.gpu.deleteTexture(mapArrId); renderer.gpu.deleteTexture(blurArrId) }
      else { mapArrHandle.dispose(); blurArrHandle.dispose() }
    }
    hdrSurf.dispose()
    if (mapPass) mapPass.dispose()
    if (blurredSurf) blurredSurf.dispose()
    if (resA) resA.dispose()
    if (resB) resB.dispose()
  }
  democtl.pause = () => { try { handle.cancel() } catch { /* already dead */ } }
  democtl.resume = () => { void renderer.start() }
  return { stop }
}

function attachPointer(canvas) {
  canvas.style.touchAction = 'none'
  const down = (e) => {
    dragging = true
    lastX = e.clientX
    lastY = e.clientY
    canvas.setPointerCapture?.(e.pointerId)
  }
  const move = (e) => {
    if (!dragging) return
    yaw -= (e.clientX - lastX) * 0.006
    pitch = Math.min(Math.PI / 2 - 0.02, Math.max(0.02, pitch + (e.clientY - lastY) * 0.005))
    lastX = e.clientX
    lastY = e.clientY
  }
  const up = (e) => {
    dragging = false
    canvas.releasePointerCapture?.(e.pointerId)
  }
  const wheel = (e) => {
    e.preventDefault()
    dist = Math.min(1500, Math.max(10, dist * (e.deltaY > 0 ? 1.05 : 0.95)))
  }
  canvas.addEventListener('pointerdown', down)
  canvas.addEventListener('pointermove', move)
  canvas.addEventListener('pointerup', up)
  canvas.addEventListener('pointercancel', up)
  canvas.addEventListener('wheel', wheel, { passive: false })
}
