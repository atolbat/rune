/**
 * Shadows (Task 227) — the light ABI + the depth-pass recipe + the PCF
 * sampling vocabulary, the kit's own answer to the "critical gaps" audit:
 * light existed in rune only as shader math, shadow maps did not exist at
 * all. Everything here composes the EXISTING bricks (the uniform arenas,
 * the surfaces' depthTexture harvest, the fullscreen passes) into one
 * named vocabulary — no new backend machinery:
 *
 *   createLightFrame(arena)   — the LightFrame ABI: the frame-zone slots
 *                               (sun direction/color, the shadow matrix,
 *                               the shadow params) + the writers. One
 *                               light of the frame's light budget; N
 *                               lights = N LightFrames over the same
 *                               arena (the arena's own value-compare
 *                               keeps unchanged lights upload-free).
 *   lightOrthoVP()            — the directional light's ortho camera: the
 *                               shadow frustum follows the light, not the
 *                               scene axes (a stable basis from the light
 *                               direction — no swimming across frames).
 *   PCF_GLSL / PCF_WGSL       — the 3×3 percentage-closer-filter sampling
 *                               snippets (the depth32float harvest texture
 *                               is sampleable on BOTH backends — Task 215
 *                               gave the pass's own depth its read path).
 *
 * The demo recipe (demo/shadows) is the integration contract: a mesh
 * command recorded TWICE per frame — into the shadow depth surface (the
 * light's ortho VP) and into the HDR MRT color surface (the camera VP) —
 * rides the ROLLING CURSOR (per-draw uniform slices, the renderer's
 * drawRing), which is exactly the arena-slot conflict the cursor exists
 * to kill.
 */

import {
  mat4LookAt,
  mat4Multiply,
  mat4Ortho,
} from '@rune/math'
import type { FrequencyArena, UniformSlotBytes } from '@rune/core'

/** The LightFrame ABI: one directional light's frame-zone home + writers.
 *  The slots live in the FrequencyArena's FRAME zone (one upload per frame
 *  no matter how many draws read them). */
export interface LightFrame {
  /** The light direction (xyz, world space, normalized by the writer). */
  readonly dir: UniformSlotBytes
  /** The light color × intensity (rgb) + the ambient share (a). */
  readonly color: UniformSlotBytes
  /** The light camera's view-projection (the shadow matrix). */
  readonly shadowMat: UniformSlotBytes
  /** Shadow params: x = texel size (1/size), y = depth bias, z = strength
   *  (0 = shadows off), w = the PCF radius in texels. */
  readonly params: UniformSlotBytes
  /** Write the light direction (normalized on write; unchanged bytes stay
   *  upload-free through the arena's own value-compare). */
  setDir(x: number, y: number, z: number): void
  /** Write the light color (rgb) + the ambient share (a). */
  setColor(r: number, g: number, b: number, ambient: number): void
  /** Write the shadow matrix (column-major mat4, 16 floats). */
  setShadowMat(m: ArrayLike<number>): void
  /** Write the shadow params (texel, bias, strength, radius). */
  setParams(texel: number, bias: number, strength: number, radius: number): void
}

/** Creates one light's frame-zone ABI over the shared arena. */
export function createLightFrame(arena: FrequencyArena, _name = 'light'): LightFrame {
  const dir = arena.alloc('vec4', 'frame')
  const color = arena.alloc('vec4', 'frame')
  const shadowMat = arena.alloc('mat4', 'frame')
  const params = arena.alloc('vec4', 'frame')
  return {
    dir,
    color,
    shadowMat,
    params,
    setDir(x: number, y: number, z: number): void {
      const len = Math.sqrt(x * x + y * y + z * z) || 1
      arena.frame.writeVec4(dir, x / len, y / len, z / len, 0)
    },
    setColor(r: number, g: number, b: number, ambient: number): void {
      arena.frame.writeVec4(color, r, g, b, ambient)
    },
    setShadowMat(m: ArrayLike<number>): void {
      for (let i = 0; i < 16; i++) {
        arena.frame.writeFloat({ offset: shadowMat.offset + i * 4, size: 4 }, m[i] ?? 0)
      }
    },
    setParams(texel: number, bias: number, strength: number, radius: number): void {
      arena.frame.writeVec4(params, texel, bias, strength, radius)
    },
  }
}

/** The directional light's ortho camera: the shadow frustum centered on
 *  `center` with the half-extent `extent`, near/far along the light axis,
 *  an UP basis derived from the light direction (the stable pick: the
 *  world axis least aligned with the light — the frustum does not swim
 *  across frames as the light angle changes).
 *  Writes view·proj (column-major) into `out` (16 floats) and returns it. */
export function lightOrthoVP(
  out: Float32Array,
  dirX: number, dirY: number, dirZ: number,
  centerX: number, centerY: number, centerZ: number,
  extent: number,
  near: number,
  far: number,
): Float32Array {
  const len = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ) || 1
  const dx = dirX / len
  const dy = dirY / len
  const dz = dirZ / len
  // the eye sits opposite the light direction, outside the frustum
  const eyeX = centerX - dx * (near + far) * 0.5
  const eyeY = centerY - dy * (near + far) * 0.5
  const eyeZ = centerZ - dz * (near + far) * 0.5
  // the stable up: the world axis LEAST parallel with the light — the
  // cross product never degenerates and the basis does not flip frame to
  // frame (a fixed [0,1,0] up would spin the frustum as the sun passes
  // the zenith).
  const adx = Math.abs(dx)
  const ady = Math.abs(dy)
  const adz = Math.abs(dz)
  // pick the world axis LEAST aligned with the light, assign once
  let upX: number
  let upY: number
  let upZ: number
  if (ady > adx && ady > adz) {
    upX = 1
    upY = 0
    upZ = 0
  } else if (adz >= adx && adz > ady) {
    upX = 0
    upY = 1
    upZ = 0
  } else {
    upX = 0
    upY = 0
    upZ = 1
  }
  const view = new Float32Array(16)
  mat4LookAt(view, eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ)
  const proj = new Float32Array(16)
  mat4Ortho(proj, -extent, extent, -extent, extent, near, far)
  mat4Multiply(out, proj, view)
  return out
}

/** GLSL (ES 3.00) — the 3×3 PCF sample against the shadow depth texture.
 *  Expects: `uniform sampler2D u_shadowMap; uniform vec4 u_shadowParams;`
 *  (texel, bias, strength, radius) + `uniform mat4 u_shadowMat;` + the
 *  fragment's world position in `v_world`. Returns the light share 0..1. */
export const PCF_GLSL = `
float runeShadowSample(vec3 world) {
  if (u_shadowParams.z < 0.001) return 1.0;
  vec4 sc = u_shadowMat * vec4(world, 1.0);
  vec3 s = sc.xyz / sc.w;
  if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0) return 1.0;
  float lit = 0.0;
  float r = u_shadowParams.w;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 off = vec2(float(dx), float(dy)) * u_shadowParams.x * r;
      float d = texture(u_shadowMap, s.xy + off).r;
      lit += (s.z - u_shadowParams.y > d) ? 0.0 : 1.0;
    }
  }
  lit /= 9.0;
  return mix(1.0, lit, u_shadowParams.z);
}`

/** WGSL — the 3×3 PCF sample against the shadow depth texture. Expects the
 *  bindings `u_shadowMap: texture_depth_2d` (non-filtering sampler
 *  `u_shadowSamp`), `u_shadowParams: vec4<f32>`, `u_shadowMat: mat4x4<f32>`
 *  and the world position `world` in scope. Returns the light share 0..1.
 *  NOTE: `textureSample` on a depth texture requires the non-filtering
 *  sampler and the pipeline's texture binding sampleType 'depth' — the
 *  facade's per-format bind path already carries it. */
export const PCF_WGSL = `
fn runeShadowSample(world: vec3<f32>) -> f32 {
  if (u_shadowParams.z < 0.001) { return 1.0; }
  let sc = u_shadowMat * vec4<f32>(world, 1.0);
  let s = sc.xyz / sc.w;
  if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0) { return 1.0; }
  var lit = 0.0;
  let r = u_shadowParams.w;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let off = vec2<f32>(f32(dx), f32(dy)) * u_shadowParams.x * r;
      let d = textureSample(u_shadowMap, u_shadowSamp, s.xy + off);
      lit = lit + select(1.0, 0.0, s.z - u_shadowParams.y > d);
    }
  }
  lit = lit / 9.0;
  return mix(1.0, lit, u_shadowParams.z);
}`
