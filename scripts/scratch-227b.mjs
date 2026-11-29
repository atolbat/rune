/** scripts/scratch-227b.mjs — reproduce the demo/shadows GL flow on the
 *  recording facade and print the call stream (draw counts, drawBuffers,
 *  the target sequence, the uniform slots). */
import { createRecordingGL } from '@rune/webgl2'
import { createWebGL2Renderer, surfaceFormatToGl } from '../packages/gl/src/index.ts'
import { meshShadersGL, composeFS_GLSL } from '../demo/shadows/shaders.js'

const recording = createRecordingGL()
const uniformLog = []
const raw = recording.gl.setUniformMatrix4.bind(recording.gl)
const raw4 = recording.gl.setUniform4fv.bind(recording.gl)
recording.gl.setUniformMatrix4 = (pid, name, values) => {
  if (name === 'u_mvp' || name === 'u_shadowMat') uniformLog.push(`${name}:[${Array.from(values).slice(0, 3).map(v => v.toFixed(2))}...]`)
  raw(pid, name, values)
}
recording.gl.setUniform4fv = (pid, name, values) => {
  if (name === 'u_mode') uniformLog.push(`${name}:[${Array.from(values).map(v => v.toFixed(3))}]`)
  raw4(pid, name, values)
}
const renderer = createWebGL2Renderer({
  canvas: { clientWidth: 800, clientHeight: 600, width: 800, height: 600 },
  createGL: () => recording.gl,
  observeResize: false,
  requestFrame: () => () => {},
  now: () => 0,
  drawRing: 4,
})

// the demo's geometry (same shape: merged soup, 6 verts per face)
const positions = []
const normals = []
const colors = []
const g = 20
for (const p of [[-g,0,-g],[-g,0,g],[g,0,g],[-g,0,-g],[g,0,g],[g,0,-g]]) {
  positions.push(...p); normals.push(0,1,0); colors.push(0.55,0.52,0.5)
}
const emitBox = (cx, cz, sx, sy, sz) => {
  const faces = [
    { n: [1,0,0], u: [0,0,-sz], v: [0,sy,0], o: [sx,0,0] },
    { n: [-1,0,0], u: [0,0,sz], v: [0,sy,0], o: [-sx,0,0] },
    { n: [0,1,0], u: [sx,0,0], v: [0,0,sz], o: [0,sy,0] },
    { n: [0,-1,0], u: [sx,0,0], v: [0,0,-sz], o: [0,0,0] },
    { n: [0,0,1], u: [sx,0,0], v: [0,sy,0], o: [0,0,sz] },
    { n: [0,0,-1], u: [-sx,0,0], v: [0,sy,0], o: [0,0,-sz] },
  ]
  for (const f of faces) {
    const o = [cx + f.o[0], 0 + f.o[1], cz + f.o[2]]
    const quad = [
      o,
      [o[0]+f.u[0], o[1]+f.u[1], o[2]+f.u[2]],
      [o[0]+f.u[0]+f.v[0], o[1]+f.u[1]+f.v[1], o[2]+f.u[2]+f.v[2]],
      o,
      [o[0]+f.u[0]+f.v[0], o[1]+f.u[1]+f.v[1], o[2]+f.u[2]+f.v[2]],
      [o[0]+f.v[0], o[1]+f.v[1], o[2]+f.v[2]],
    ]
    for (const p of quad) { positions.push(...p); normals.push(...f.n); colors.push(0.7,0.6,0.5) }
  }
}
emitBox(0, 0, 0.6, 1.4, 0.6)
const scene = {
  positions: new Float32Array(positions),
  normals: new Float32Array(normals),
  colors: new Float32Array(colors),
  vertexCount: positions.length / 3,
}
console.log('scene verts:', scene.vertexCount, 'arrays', scene.positions.length, scene.normals.length, scene.colors.length)

const shadowSurf = renderer.surface({ width: 1024, height: 1024, depth: true, format: 'rgba16float', color: [1,1,1,1] })
const hdrSurf = renderer.surface({ width: 900, height: 900, depth: true, format: 'rgba16float', colors: ['rgba16float','rgba16float'], color: [0,0,0,1] })
console.log('shadow target:', shadowSurf.targetId, 'hdr target:', hdrSurf.targetId, 'hdr textures:', JSON.stringify(hdrSurf.textures))

const lightVP = new Float32Array(16)
for (let i = 0; i < 16; i++) lightVP[i] = i * 0.01
const camVP = new Float32Array(16)
for (let i = 0; i < 16; i++) camVP[i] = 0.5
const modeVec = new Float32Array([0, 1/1024, 0.0022, 1])
const meshCmd = renderer.command({
  shader: { glsl: meshShadersGL() },
  attributes: { position: { data: scene.positions, size: 3 }, normal: { data: scene.normals, size: 3 }, acolor: { data: scene.colors, size: 3 } },
  uniforms: {
    u_mvp: p => p.mvp,
    u_shadowMat: () => lightVP,
    u_lightDir: () => new Float32Array([0.5, 0.9, 0.3, 0]),
    u_lightCol: () => new Float32Array([1, 0.9, 0.8, 0.35]),
    u_mode: () => modeVec,
  },
  count: scene.vertexCount,
})
const shadowCapture = shadowSurf.capture(meshCmd)
const hdrCapture = hdrSurf.capture(meshCmd)
const toneVec = new Float32Array([1.15,0,0,0])
const composeCmd = renderer.pass(composeFS_GLSL(), {
  inputs: {
    u_albedo: { textureId: hdrSurf.textures[0].textureId },
    u_sun: { textureId: hdrSurf.textures[1].textureId },
    u_world: { textureId: hdrSurf.textures[2].textureId },
    u_shadowMap: { textureId: shadowSurf.texture.textureId },
  },
  uniforms: { u_tone: () => toneVec, u_amb: () => new Float32Array([0.35,0,0,0]), u_sp: () => new Float32Array([1/1024,0.0022,1,1]), u_shadowMat: () => lightVP },
})

renderer.frame((ctx, record) => {
  modeVec[0] = 1
  record(shadowCapture, { mvp: lightVP })
  modeVec[0] = 0
  record(hdrCapture, { mvp: camVP })
  record(composeCmd)
})
renderer.step(16)

const calls = recording.calls
const interesting = calls.filter(c => !c.startsWith('setUniform') || c.includes('u_mvp') || c.includes('u_mode'))
console.log('--- call stream (tail 40, uniform noise filtered) ---')
for (const c of interesting.slice(-40)) console.log('  ', c)
const draws = calls.filter(c => c.startsWith('draw('))
console.log('draws:', draws.join(' '))
const buffers = calls.filter(c => c.startsWith('drawBuffers'))
console.log('drawBuffers:', buffers.join(' | ') || 'NONE')
console.log('uniform sequence:', uniformLog.join(' | '))
renderer.stop()
