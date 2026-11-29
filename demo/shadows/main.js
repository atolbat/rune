// demo/shadows (Task 227) — the shadow + HDR + MRT round in one scene:
//   shadow pass   — the mesh command records the DEPTH ENCODING into a
//                   rgba16float surface (the shadow map; the HalfFloat
//                   surface format is the HDR chain's own currency)
//   HDR MRT pass  — the SAME command records the shading into a 2-target
//                   surface: albedo → attachment 0, lit factor →
//                   attachment 1 (both rgba16float)
//   compose pass  — one fullscreen pass reads BOTH attachments + tonemaps
//                   to the canvas (the WG one-pass law rides: exactly one
//                   canvas pass per submit)
// The mesh command records TWICE per frame with DIFFERENT uniforms — the
// rolling cursor (per-draw uniform slots, the renderer's drawRing) keeps
// the two records' arena slots apart; before Task 227 the second record
// overwrote the first before the executor consumed it (the shadow pass
// would have drawn the camera's VP — the classic multi-record conflict).
import { createWebGpuRenderer, createWebGL2Renderer } from '../../dist/rune.esm.js?v=227'
import { createLightFrame, lightOrthoVP, createFrequencyArena, mat4LookAt, mat4Multiply, mat4Perspective } from '../../dist/rune-kit.esm.js?v=227'
import { meshShadersGL, meshShadersWG, composeFS_GLSL, composeWGSL } from './shaders.js?v=227'

const MODE_NAMES = { webgl2: 'WebGL2', webgpu: 'WebGPU' }
const PARAMS = new URLSearchParams(location.search)
const SHADOW_SIZE = 1024
const HDR_SIZE = 900
const EXPOSURE = 1.15
const BOX_COUNT = Math.max(1, Math.min(64, Number(PARAMS.get('boxes')) || 30))

const democtl = { pause() {}, resume() {} }
const shell = window.RuneDemoShell.mount({
  title: 'rune — shadows, HDR, MRT',
  desc: 'Sun shadows (PCF over a HalfFloat shadow map) + an HDR MRT chain + the rolling cursor.',
  hint: 'DRAG — orbit · wheel — zoom. The mesh command records twice per frame (shadow + HDR) — per-draw uniform slots keep the records apart.',
  defaults: { mode: PARAMS.get('mode') === 'webgl2' ? 'webgl2' : 'webgpu' },
  onPause() { democtl.pause() },
  onResume() { democtl.resume() },
  onMode(mode) {
    const next = mode === 'webgl2' ? 'webgl2' : 'webgpu'
    void boot(next)
  },
})

let active = null
let bootSeq = 0
let yaw = 0.7
let pitch = 0.55
let radius = 16
let dragging = false
let lastX = 0
let lastY = 0

shell.log.info(`WebGPU: ${typeof navigator !== 'undefined' && 'gpu' in navigator ? 'present' : 'missing'} · WebGL2: ${typeof WebGL2RenderingContext !== 'undefined' ? 'present' : 'missing'}`)
await boot(shell.mode)

async function boot(mode) {
  const seq = ++bootSeq
  if (active !== null) {
    try { active.stop() } catch { /* the context may have died with the canvas */ }
    active = null
  }
  shell.slot.replaceChildren()
  const canvas = document.createElement('canvas')
  canvas.id = 'canvas'
  shell.slot.append(canvas)
  shell.log.event(`Booting: ${MODE_NAMES[mode] ?? mode}`)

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
  if (seq !== bootSeq) { active.stop(); return }
  shell.setBadge(MODE_NAMES[mode] ?? mode, mode === 'webgpu' ? 'gpu' : 'gl')
  shell.log.info(`the pixel chain: ${SHADOW_SIZE}² rgba16float shadow map → ${HDR_SIZE}² rgba16float MRT (albedo + lit) → ACES compose → canvas`)
  shell.log.info('the mesh command records twice per frame — the rolling cursor (drawRing 4) owns one arena slot per record')
  shell.markReady()
}

// ── the geometry: one merged soup (ground + boxes) — one draw, one command ──

function buildScene() {
  const positions = []
  const normals = []
  const colors = []
  // the ground: two triangles at y=0
  const g = 20
  const ground = [
    [-g, 0, -g], [-g, 0, g], [g, 0, g],
    [-g, 0, -g], [g, 0, g], [g, 0, -g],
  ]
  for (const p of ground) {
    positions.push(...p)
    normals.push(0, 1, 0)
    colors.push(0.55, 0.52, 0.5)
  }
  // the boxes: rings of varying heights
  let seed = 42
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  const emitBox = (cx, cz, sx, sy, sz, r, gg, b) => {
    const faces = [
      // +x, -x, +y, -y, +z, -z — each a quad (two triangles), outward normals
      { n: [1, 0, 0], u: [0, 0, -sz], v: [0, sy, 0], o: [sx, 0, 0] },
      { n: [-1, 0, 0], u: [0, 0, sz], v: [0, sy, 0], o: [-sx, 0, 0] },
      { n: [0, 1, 0], u: [sx, 0, 0], v: [0, 0, sz], o: [0, sy, 0] },
      { n: [0, -1, 0], u: [sx, 0, 0], v: [0, 0, -sz], o: [0, 0, 0] },
      { n: [0, 0, 1], u: [sx, 0, 0], v: [0, sy, 0], o: [0, 0, sz] },
      { n: [0, 0, -1], u: [-sx, 0, 0], v: [0, sy, 0], o: [0, 0, -sz] },
    ]
    const base = [cx, 0, cz]
    for (const f of faces) {
      const o = [base[0] + f.o[0], base[1] + f.o[1], base[2] + f.o[2]]
      const quad = [
        o,
        [o[0] + f.u[0], o[1] + f.u[1], o[2] + f.u[2]],
        [o[0] + f.u[0] + f.v[0], o[1] + f.u[1] + f.v[1], o[2] + f.u[2] + f.v[2]],
        o,
        [o[0] + f.u[0] + f.v[0], o[1] + f.u[1] + f.v[1], o[2] + f.u[2] + f.v[2]],
        [o[0] + f.v[0], o[1] + f.v[1], o[2] + f.v[2]],
      ]
      for (const p of quad) {
        positions.push(...p)
        normals.push(...f.n)
        colors.push(r, gg, b)
      }
    }
  }
  for (let i = 0; i < BOX_COUNT; i++) {
    const ring = 1 + (i % 3)
    const ang = (i / BOX_COUNT) * Math.PI * 2 + rand() * 0.4
    const dist = 3 + ring * 3.2 + rand() * 1.5
    const cx = Math.cos(ang) * dist
    const cz = Math.sin(ang) * dist
    const h = 0.8 + rand() * 2.6
    const warm = 0.35 + rand() * 0.45
    emitBox(cx, cz, 0.55 + rand() * 0.5, h, 0.55 + rand() * 0.5, warm, 0.42 + rand() * 0.25, 0.4 + rand() * 0.3)
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    vertexCount: positions.length / 3,
  }
}

// ── the per-backend boots (one syntax, two renderers) ─────────────────────

async function bootWebGPU(canvas, seq) {
  const renderer = await createWebGpuRenderer({
    canvas,
    clear: { color: [0.06, 0.07, 0.1, 1], depth: 1 },
    observeResize: false,
    drawRing: 4,
  })
  return wire(renderer, canvas, seq)
}

function bootWebGL2(canvas, seq) {
  const renderer = createWebGL2Renderer({
    canvas,
    clear: { color: [0.06, 0.07, 0.1, 1], depth: 1 },
    observeResize: false,
    drawRing: 4,
  })
  return wire(renderer, canvas, seq)
}

function wire(renderer, canvas, seq) {
  const scene = buildScene()

  // Task 227 — the surfaces: the HalfFloat shadow map + the HalfFloat MRT
  // (albedo + lit). The shadow surface's clear = 1.0 (outside the light
  // frustum = fully lit); the depth attachment rides the shadow record's
  // own depth test (the NEAREST fragment to the light wins the encoding).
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
    colors: ['rgba16float', 'rgba16float'],
    color: [0, 0, 0, 1],
  })
  shell.log.info(`surfaces: shadow rgba16float ${SHADOW_SIZE}² (samples ${shadowSurf.samples ?? 1}) · HDR MRT rgba16float×3 ${HDR_SIZE}² (samples ${hdrSurf.samples ?? 1})`)

  // THE LIGHTFRAME ABI (the kit brick): the light's frame-zone slots over
  // a real FrequencyArena — the writers land in the arena, the uniform
  // resolvers read the SAME slots back (one upload per frame, no matter
  // how many draws read the light).
  const freq = createFrequencyArena()
  const sun = createLightFrame(freq, 'sun')
  sun.setColor(1.05, 0.95, 0.8, 0.35)
  sun.setParams(1 / SHADOW_SIZE, 0.0022, 1, 1)
  const lightDirOut = new Float32Array(4)
  const lightColOut = new Float32Array(4)
  const lightMvpOut = new Float32Array(16)
  const lightVP = new Float32Array(16)
  const modeVec = new Float32Array([0, 1 / SHADOW_SIZE, 0.0022, 1])

  const attrs = { position: { data: scene.positions, size: 3 }, normal: { data: scene.normals, size: 3 }, acolor: { data: scene.colors, size: 3 } }
  const isWG = renderer.gpu !== undefined && renderer.gpu !== null
  const meshCmd = isWG
    ? renderer.command({
        shader: { wgsl: meshShadersWG().code },
        attributes: attrs,
        uniforms: {
          u_mvp: p => p.mvp,
          u_shadowMat: () => readMat(freq.frame, sun.shadowMat, lightMvpOut),
          u_lightDir: () => readVec(freq.frame, sun.dir, lightDirOut),
          u_lightCol: () => readVec(freq.frame, sun.color, lightColOut),
          u_mode: () => modeVec,
        },
        count: scene.vertexCount,
      })
    : renderer.command({
        shader: { glsl: meshShadersGL() },
        attributes: attrs,
        uniforms: {
          u_mvp: p => p.mvp,
          u_shadowMat: () => readMat(freq.frame, sun.shadowMat, lightMvpOut),
          u_lightDir: () => readVec(freq.frame, sun.dir, lightDirOut),
          u_lightCol: () => readVec(freq.frame, sun.color, lightColOut),
          u_mode: () => modeVec,
        },
        count: scene.vertexCount,
      })

  // the capture wrappers — the same command recorded under two targets
  const shadowCapture = shadowSurf.capture(meshCmd)
  const hdrCapture = hdrSurf.capture(meshCmd)

  // the compose pass: ALL THREE MRT attachments + the shadow map in ONE
  // pass (the Task-227 multi-input lift) — the PCF lives here (the mesh
  // command declares no textures: no record samples a texture it renders
  // into, the feedback-loop law) — ACES → the canvas (one canvas pass).
  const albedoTex = { textureId: hdrSurf.textures[0].textureId }
  const sunTex = { textureId: hdrSurf.textures[1].textureId }
  const worldTex = { textureId: hdrSurf.textures[2].textureId }
  const shadowTex = { textureId: shadowSurf.texture.textureId }
  const toneVec = new Float32Array([EXPOSURE, 0, 0, 0])
  const ambVec = new Float32Array([0.35, 0, 0, 0])
  const spVec = new Float32Array([1 / SHADOW_SIZE, 0.0022, 1, 1])
  const composeCmd = renderer.pass(isWG ? composeWGSL() : composeFS_GLSL(), {
    inputs: { u_albedo: albedoTex, u_sun: sunTex, u_world: worldTex, u_shadowMap: shadowTex },
    uniforms: { u_tone: () => toneVec, u_amb: () => ambVec, u_sp: () => spVec, u_shadowMat: () => lightMvpOut },
  })

  // ── the camera ──
  const view = new Float32Array(16)
  const proj = new Float32Array(16)
  const vp = new Float32Array(16)
  let time = 0

  renderer.frame((ctx, record) => {
    time += ctx.dt
    // the sun slowly orbits; the shadow frustum follows it — the writes
    // ride the LightFrame ABI (arena slots + value-compare)
    const la = time * 0.22
    const dx = Math.cos(la) * 0.62
    const dy = 0.95
    const dz = Math.sin(la) * 0.62
    sun.setDir(dx, dy, dz)
    lightOrthoVP(lightVP, -dx, -dy, -dz, 0, 0.8, 0, 8, 0.5, 40)
    sun.setShadowMat(lightVP)

    // the camera orbit
    const cy = Math.cos(pitch)
    const sy = Math.sin(pitch)
    const eye = [Math.cos(yaw) * radius * cy, 2.2 + radius * sy, Math.sin(yaw) * radius * cy]
    mat4LookAt(view, eye[0], eye[1], eye[2], 0, 1.0, 0, 0, 1, 0)
    mat4Perspective(proj, Math.PI / 4, ctx.aspect, 0.1, 100)
    mat4Multiply(vp, proj, view)

    // THE THREE RECORDS — the mesh command's two records ride the rolling
    // cursor's ring slots (before Task 227 the second record's uniforms
    // overwrote the first's before the executor consumed them)
    modeVec[0] = 1
    record(shadowCapture, { mvp: lightVP })
    modeVec[0] = 0
    record(hdrCapture, { mvp: vp })
    record(composeCmd)
  })

  const handle = renderer.start()
  attachPointer(canvas)

  function stop() {
    handle.cancel()
    renderer.stop()
    shadowSurf.dispose()
    hdrSurf.dispose()
  }
  democtl.pause = () => { try { handle.cancel() } catch { /* already dead */ } }
  democtl.resume = () => { void renderer.start() }
  return { stop }
}

/** The ABI readers: the uniform resolvers read the light's arena slots
 *  (the byte-API readFloat — the same bytes the writers landed). */
function readVec(arena, slot, out) {
  out[0] = arena.readFloat(slot, 0)
  out[1] = arena.readFloat(slot, 1)
  out[2] = arena.readFloat(slot, 2)
  out[3] = arena.readFloat(slot, 3)
  return out
}
function readMat(arena, slot, out) {
  for (let i = 0; i < 16; i++) out[i] = arena.readFloat(slot, i)
  return out
}

// ── the pointer: drag orbits, wheel zooms ─────────────────────────────────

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
    pitch = Math.min(1.35, Math.max(0.08, pitch + (e.clientY - lastY) * 0.005))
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
