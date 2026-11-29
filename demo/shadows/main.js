// demo/shadows (Task 227) — sun shadows over the HalfFloat chain:
//   shadow pass — the depth encoder draws the scene into a 2048² rgba16float
//                 surface (the shadow map; the depth test keeps the nearest)
//                 with FRONT-FACE CULLING: only the casters' back faces fill
//                 the map, so a receiver compares against the caster's EXIT
//                 depth — the ground's self-shadow acne dies at the source
//                 and the constant bias shrinks. 2048 over 1024: the rotating
//                 sun sweeps the map's texel grid across the boxes — a
//                 ±1-texel shadow-length breathing is inherent; halving the
//                 texel halves the amplitude
//   mesh pass   — forward shading with a 3×3 PCF over that map into an HDR
//                 rgba16float surface
//   compose     — ACES tonemap → the canvas (one canvas pass per frame)
// The HalfFloat surface format (SurfaceOptions.format) is the HDR chain's
// own currency; the pixel-ladder sample counts clamp honestly (WG {1,4}).
import { createWebGpuRenderer, createWebGL2Renderer } from '../../dist/rune.esm.js?v=227'
import { createLightFrame, lightOrthoVP, createFrequencyArena, mat4LookAt, mat4Multiply, mat4Perspective } from '../../dist/rune-kit.esm.js?v=227'
import { cube } from '../../dist/rune.esm.js?v=227'
import { shadowDepthShadersGL, shadowDepthWGSL, meshShadersGL, meshShadersWG, composeFS_GLSL, composeWGSL } from './shaders.js?v=227'

const MODE_NAMES = { webgl2: 'WebGL2', webgpu: 'WebGPU' }
const PARAMS = new URLSearchParams(location.search)
const SHADOW_SIZE = 2048
const HDR_SIZE = 900
const EXPOSURE = 0.9
const BOX_COUNT = Math.max(1, Math.min(48, Number(PARAMS.get('boxes')) || 24))

const democtl = { pause() {}, resume() {} }
const shell = window.RuneDemoShell.mount({
  title: 'rune — shadows · HDR',
  desc: 'Sun shadows (PCF over a HalfFloat shadow map) + an ACES HDR chain, both backends.',
  hint: 'DRAG — orbit · wheel — zoom.',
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
let pitch = 0.5
let radius = 15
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
  shell.markReady()
}

// ── the geometry: prims cube() (the library's own windings) merged into one soup ──

function buildScene() {
  const c = cube(0.5) // 1×1×1, 36 verts, correct outward windings + normals
  const positions = []
  const normals = []
  const colors = []
  // the ground: a thin wide slab (the cube's shape scaled), top face +Y
  const emitScaled = (cx, cy, cz, sx, sy, sz, r, g, b) => {
    for (let i = 0; i < c.vertexCount; i++) {
      positions.push(c.positions[i * 3] * sx + cx, c.positions[i * 3 + 1] * sy + cy, c.positions[i * 3 + 2] * sz + cz)
      normals.push(c.normals[i * 3], c.normals[i * 3 + 1], c.normals[i * 3 + 2])
      colors.push(r, g, b)
    }
  }
  emitScaled(0, -0.05, 0, 40, 0.1, 40, 0.55, 0.52, 0.5)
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
    emitScaled(Math.cos(ang) * dist, h / 2, Math.sin(ang) * dist, 0.7 + rand() * 0.5, h, 0.7 + rand() * 0.5, warm, 0.42 + rand() * 0.25, 0.4 + rand() * 0.3)
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    vertexCount: positions.length / 3,
  }
}

async function bootWebGPU(canvas, seq) {
  const renderer = await createWebGpuRenderer({
    canvas,
    clear: { color: [0.06, 0.07, 0.1, 1], depth: 1 },
    observeResize: false,
    drawRing: 4,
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
    onGlError: (message) => { shell.log.error(`GL: ${message}`) },
  })
  return wire(renderer, canvas, seq)
}

function wire(renderer, canvas, seq) {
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
  shell.log.info(`surfaces: shadow rgba16float ${SHADOW_SIZE}² · HDR rgba16float ${HDR_SIZE}² → ACES → canvas`)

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
  // u_mode: x = the slope-bias factor (the dFdx-scaled bias for the
  // grazing surfaces), y = the shadow-map texel, z = the constant depth
  // bias, w = the PCF radius
  const modeVec = new Float32Array([1.5, 1 / SHADOW_SIZE, 0.002, 0.5])
  // u_mode2: x = the normal-offset scale — ~2 shadow-map texels in world
  // units, so the lift scales with the map's resolution (the Evergine rule:
  // the bias measured in shadow-map texels)
  const mode2Vec = new Float32Array([2.0 * (32 / SHADOW_SIZE), 0, 0, 0])

  const readVec = (slot, out) => {
    for (let i = 0; i < 4; i++) out[i] = freq.frame.readFloat(slot, i)
    return out
  }
  const readMat = (slot, out) => {
    for (let i = 0; i < 16; i++) out[i] = freq.frame.readFloat(slot, i)
    return out
  }

  // the shadow depth encoder — one command, one record per frame
  const shadowCmd = renderer.command({
    shader: isWG ? { wgsl: shadowDepthWGSL() } : { glsl: shadowDepthShadersGL() },
    attributes: { position: { data: scene.positions, size: 3 } },
    uniforms: { u_mvp: () => readMat(sun.shadowMat, lightMvpOut) },
    // FRONT-FACE CULLING (the classic self-shadow cure; the MS DX-techarts
    // caveat — the depth disparity at hard edges shrinks — is covered by the
    // normal-offset + the slope bias doing the fine work)
    pipeline: { raster: { cull: 'front' } },
    count: scene.vertexCount,
  })
  // the forward-shaded mesh — samples the shadow map, PCF inside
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
    },
    textures: { u_shadowMap: { textureId: shadowSurf.texture.textureId } },
    count: scene.vertexCount,
  })
  try {
    const sm = (meshCmd).samplers ?? (meshCmd).state?.samplers ?? null
    shell.log.info(`texids: shadow=${shadowSurf.texture.textureId} hdr=${hdrSurf.texture.textureId}`)
    shell.log.info(`mesh samplers=${JSON.stringify(sm?.map?.(s => ({ n: s.name, u: s.unit, t: s.textureId })) ?? sm)}`)
  } catch (e) {
    shell.log.info(`mesh samplers unreadable: ${e instanceof Error ? e.message : String(e)}`)
  }
  const shadowCapture = shadowSurf.capture(shadowCmd)
  const meshCapture = hdrSurf.capture(meshCmd)

  const toneVec = new Float32Array([EXPOSURE, 0, 0, 0])
  const composeCmd = renderer.pass(isWG ? composeWGSL() : composeFS_GLSL(), {
    clear: true,
    inputs: { u_hdr: { textureId: hdrSurf.texture.textureId } },
    uniforms: { u_tone: () => toneVec },
  })
  if (isWG) {
    // The WGSL conformance gate's input (scripts/scratch-227a.mjs compiles
    // these standalone — the container's WG device compiles shaders even
    // where present/readback dies).
    window.__runeShaderSources = { shadow: shadowDepthWGSL(), mesh: meshShadersWG(), compose: composeWGSL() }
    window.__runeDevice = renderer.gpu.device // the audit compiles on the demo's own device
  }

  const view = new Float32Array(16)
  const proj = new Float32Array(16)
  const vp = new Float32Array(16)
  let time = 0

  renderer.frame((ctx, record) => {
    time += ctx.dt
    // the sun arcs high enough for long readable shadows
    const la = time * 0.18
    const dx = Math.cos(la) * 0.8
    const dy = 0.85
    const dz = Math.sin(la) * 0.8
    sun.setDir(dx, dy, dz)
    lightOrthoVP(lightVP, -dx, -dy, -dz, 0, 1, 0, 16, 0.5, 45)
    sun.setShadowMat(lightVP)
    modeVec[1] = 1 / SHADOW_SIZE

    const cy = Math.cos(pitch)
    const sy = Math.sin(pitch)
    const eye = [Math.cos(yaw) * radius * cy, 1.8 + radius * sy, Math.sin(yaw) * radius * cy]
    mat4LookAt(view, eye[0], eye[1], eye[2], 0, 1.0, 0, 0, 1, 0)
    mat4Perspective(proj, Math.PI / 4, ctx.aspect, 0.1, 100)
    mat4Multiply(vp, proj, view)

    if (globalThis.__loggedMvp !== true) {
      globalThis.__loggedMvp = true
      shell.log.info('lightVP[0..7]=' + Array.from(lightVP.slice(0, 8)).map(v => v.toFixed(3)).join(','))
    }
    record(shadowCapture)
    record(meshCapture, { mvp: vp })
    record(composeCmd)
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
          shadowCenter: at(sh, 512, 512),
          shadowCorner: at(sh, 60, 60),
          hdrCenter: at(hd, 450, 450),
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
    shadowSurf.dispose()
    hdrSurf.dispose()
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
