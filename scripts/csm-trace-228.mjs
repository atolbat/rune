// scripts/csm-trace-228.mjs — the CPU trace of the demo's CSM chain (the
// same math as demo/shadows/main.js) to find where the light-space fit
// diverges. Prints the intermediate values.
const vecNormalize = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}
const vecCross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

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
function mat4Vec4(m, v) {
  const x = m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12] * (v[3] ?? 1)
  const y = m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13] * (v[3] ?? 1)
  const z = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * (v[3] ?? 1)
  const w = m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * (v[3] ?? 1)
  return w !== 0 ? [x / w, y / w, z / w] : [x, y, z]
}
function mat4Multiply(out, a, b) {
  const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3]
  const a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7]
  const a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11]
  const a12 = a[12], a13 = a[13], a14 = a[14], a15 = a[15]
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3]
    out[col * 4] = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3
    out[col * 4 + 1] = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3
    out[col * 4 + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3
    out[col * 4 + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3
  }
  return out
}
function mat4LookAt(out, ex, ey, ez, cx, cy, cz, ux, uy, uz) {
  let zx = ex - cx, zy = ey - cy, zz = ez - cz
  let len = Math.sqrt(zx * zx + zy * zy + zz * zz) || 1
  zx /= len; zy /= len; zz /= len
  let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx
  len = Math.sqrt(xx * xx + xy * xy + xz * xz)
  if (len) { xx /= len; xy /= len; xz /= len }
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx
  out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0
  out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0
  out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0
  out[12] = -(xx * ex + xy * ey + xz * ez)
  out[13] = -(yx * ex + yy * ey + yz * ez)
  out[14] = -(zx * ex + zy * ey + zz * ez)
  out[15] = 1
  return out
}
function mat4Perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2)
  out.fill(0)
  out[0] = f / aspect
  out[5] = f
  out[10] = (far + near) / (near - far)
  out[11] = -1
  out[14] = (2 * far * near) / (near - far)
  return out
}
function orientLookAt(out, eye, target, up) {
  const z = vecNormalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]])
  let x = vecCross(up, z)
  const xl = Math.hypot(x[0], x[1], x[2]) || 1
  x = [x[0] / xl, x[1] / xl, x[2] / xl]
  const y = vecCross(z, x)
  out.set([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, eye[0], eye[1], eye[2], 1])
}

// ── the demo constants ──
const CAM_FOV = 70 * Math.PI / 180
const CAM_NEAR = 0.1
const CAM_FAR = 5000
const TARGET = [-100, 10, 0]
const LIGHT_DIR = [-1 / Math.sqrt(3), -1 / Math.sqrt(3), -1 / Math.sqrt(3)]
const SHADOW_SIZE = 1024
const MARGIN = 200
const ASPECT = 1024 / 640

// the boot camera (the example's)
const EYE = [60, 60, 0]
const view = new Float32Array(16)
mat4LookAt(view, EYE[0], EYE[1], EYE[2], TARGET[0], TARGET[1], TARGET[2], 0, 1, 0)
const proj = new Float32Array(16)
mat4Perspective(proj, CAM_FOV, ASPECT, CAM_NEAR, CAM_FAR)

// the main frustum + split (the demo's port)
const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]]
const inv = new Float32Array(16)
mat4Invert(inv, proj)
const mainNear = [], mainFar = []
for (let j = 0; j < 4; j++) {
  mainNear.push(mat4Vec4(inv, [corners[j][0], corners[j][1], -1]))
  const f = mat4Vec4(inv, [corners[j][0], corners[j][1], 1])
  const s = Math.min(1000 / Math.abs(f[2]), 1)
  mainFar.push([f[0] * s, f[1] * s, f[2] * s])
}
console.log('main near[0] =', mainNear[0].map((v) => +v.toFixed(2)), ' far[0] =', mainFar[0].map((v) => +v.toFixed(2)))
const breaks = [0.1255, 0.255, 0.425, 1]
const cascades = []
const near = mainNear[0][2]
const far = mainFar[0][2]
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
for (let i = 0; i < 4; i++) {
  const c = { near: [], far: [] }
  if (i === 0) for (let j = 0; j < 4; j++) c.near[j] = [...mainNear[j]]
  else {
    const alpha = (breaks[i - 1] * far - near) / (far - near)
    for (let j = 0; j < 4; j++) c.near[j] = lerp3(mainNear[j], mainFar[j], alpha)
  }
  if (i === 3) for (let j = 0; j < 4; j++) c.far[j] = [...mainFar[j]]
  else {
    const alpha = (breaks[i] * far - near) / (far - near)
    for (let j = 0; j < 4; j++) c.far[j] = lerp3(mainNear[j], mainFar[j], alpha)
  }
  cascades.push(c)
}
// the bounds (the slice diagonal)
const ortho = []
for (let i = 0; i < 4; i++) {
  const p1 = cascades[i].far[0]
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const p2 = d(p1, cascades[i].far[2]) > d(p1, cascades[i].near[2]) ? cascades[i].far[2] : cascades[i].near[2]
  const w = d(p1, p2)
  ortho.push([-w / 2, w / 2, w / 2, -w / 2])
}
console.log('ortho0 =', ortho[0].map((v) => +v.toFixed(1)))

// the update chain for cascade 0
const orientation = new Float32Array(16)
const orientationInv = new Float32Array(16)
orientLookAt(orientation, [0, 0, 0], LIGHT_DIR, [0, 1, 0])
mat4Invert(orientationInv, orientation)
const cameraWorld = new Float32Array(16)
mat4Invert(cameraWorld, view)
const camToLight = new Float32Array(16)
mat4Multiply(camToLight, orientationInv, cameraWorld)
const slice = cascades[0]
const lsn = slice.near.map((v) => mat4Vec4(camToLight, v))
const lsf = slice.far.map((v) => mat4Vec4(camToLight, v))
console.log('slice0 light-space near verts:', lsn.map((v) => v.map((x) => +x.toFixed(1))))
console.log('slice0 light-space far verts:', lsf.map((v) => v.map((x) => +x.toFixed(1))))
let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity
for (const v of [...lsn, ...lsf]) {
  minX = Math.min(minX, v[0]); maxX = Math.max(maxX, v[0])
  minY = Math.min(minY, v[1]); maxY = Math.max(maxY, v[1])
  minZ = Math.min(minZ, v[2]); maxZ = Math.max(maxZ, v[2])
}
console.log('bbox', { minX: +minX.toFixed(1), maxX: +maxX.toFixed(1), minY: +minY.toFixed(1), maxY: +maxY.toFixed(1), minZ: +minZ.toFixed(1), maxZ: +maxZ.toFixed(1) })
const texelW = (ortho[0][1] - ortho[0][0]) / SHADOW_SIZE
const sx = Math.floor((minX + maxX) / 2 / texelW) * texelW
const sy = Math.floor((minY + maxY) / 2 / texelW) * texelW
const cz = maxZ + MARGIN
console.log('center light-space', { sx: +sx.toFixed(2), sy: +sy.toFixed(2), cz: +cz.toFixed(1) })
const centerWorld = mat4Vec4(orientation, [sx, sy, cz])
console.log('center world', centerWorld.map((v) => +v.toFixed(1)))
const lv = new Float32Array(16)
mat4LookAt(lv, centerWorld[0], centerWorld[1], centerWorld[2], centerWorld[0] + LIGHT_DIR[0], centerWorld[1] + LIGHT_DIR[1], centerWorld[2] + LIGHT_DIR[2], 0, 1, 0)
const lp = new Float32Array(16)
mat4Ortho(lp, ortho[0][0], ortho[0][1], ortho[0][3], ortho[0][2], 1, 2000)
const m = new Float32Array(16)
mat4Multiply(m, lp, lv)
const projPt = (mm, x, y, z) => {
  const w = mm[3] * x + mm[7] * y + mm[11] * z + mm[15]
  return [(mm[0] * x + mm[4] * y + mm[8] * z + mm[12]) / w, (mm[1] * x + mm[5] * y + mm[9] * z + mm[13]) / w, (mm[2] * x + mm[6] * y + mm[10] * z + mm[14]) / w]
}
console.log('box top (0,45,30) ndc:', projPt(m, 0, 45, 30).map((v) => +v.toFixed(3)))
console.log('floor (-100,0,0) ndc:', projPt(m, -100, 0, 0).map((v) => +v.toFixed(3)))
console.log('slice center ndc:', projPt(m, ...centerWorld.slice(0, 3)).map((v) => +v.toFixed(3)))
