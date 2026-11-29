/** scripts/scratch-227c.mjs — verify the light VP math + the LightFrame
 *  arena roundtrip (the split leg rasterized NOTHING → the VP is the
 *  suspect; the shared leg ran the wrong mode on the GPU). */
import { createFrequencyArena } from '../packages/core/src/index.ts'
import { createLightFrame, lightOrthoVP } from '../packages/kit/src/index.ts'
import { mat4Perspective, mat4LookAt, mat4Multiply } from '../packages/math/src/index.ts'

const freq = createFrequencyArena()
const sun = createLightFrame(freq, 'sun')

const t = 1.0
const la = t * 0.22
const dx = Math.cos(la) * 0.62
const dy = 0.95
const dz = Math.sin(la) * 0.62
sun.setDir(dx, dy, dz)
const lightVP = new Float32Array(16)
lightOrthoVP(lightVP, -dx, -dy, -dz, 0, 0.8, 0, 8, 0.5, 40)
sun.setShadowMat(lightVP)

const read = new Float32Array(16)
for (let i = 0; i < 16; i++) read[i] = freq.frame.readFloat(sun.shadowMat, i)
console.log('lightVP written:', Array.from(lightVP).slice(0, 8).map(v => v.toFixed(3)).join(', '))
console.log('arena readback :', Array.from(read).slice(0, 8).map(v => v.toFixed(3)).join(', '))
let same = true
for (let i = 0; i < 16; i++) if (Math.abs(read[i] - lightVP[i]) > 1e-4) same = false
console.log('roundtrip equal:', same)

// project the scene corners through lightVP
const proj = (x, y, z) => {
  const out = []
  for (let r = 0; r < 4; r++) {
    out.push(lightVP[r] * x + lightVP[r + 4] * y + lightVP[r + 8] * z + lightVP[r + 12])
  }
  const w = out[3]
  return { ndcX: out[0] / w, ndcY: out[1] / w, ndcZ: out[2] / w, w }
}
for (const [name, x, y, z] of [['ground+X', 20, 0, 0], ['ground-X', -20, 0, 0], ['ground+Z', 0, 0, 20], ['groundC', 0, 0, 0], ['boxTop', 0, 3, 0]]) {
  const p = proj(x, y, z)
  const fragZ = (p.ndcZ + 1) / 2
  console.log(`${name}: ndc=(${p.ndcX.toFixed(2)},${p.ndcY.toFixed(2)},${p.ndcZ.toFixed(3)}) w=${p.w.toFixed(2)} fragZ=${fragZ.toFixed(3)}`)
}
// the camera VP for contrast
const view = new Float32Array(16)
const projM = new Float32Array(16)
const vp = new Float32Array(16)
mat4LookAt(view, 11, 10, 11, 0, 1, 0, 0, 1, 0)
mat4Perspective(projM, Math.PI / 4, 1, 0.1, 100)
mat4Multiply(vp, projM, view)
console.log('cameraVP row0:', Array.from(vp).slice(0, 4).map(v => v.toFixed(3)).join(', '))
